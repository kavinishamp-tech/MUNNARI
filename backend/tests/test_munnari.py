"""Comprehensive unit and end-to-end tests for MUNNARI backend & intelligence engine."""
from __future__ import annotations

import math
import os
import sys
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

# Point tests at an isolated temporary SQLite database BEFORE importing app
_TMP_DIR = tempfile.mkdtemp(prefix="munnari_test_")
os.environ["MUNNARI_DB_PATH"] = str(Path(_TMP_DIR) / "test_munnari.db")

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import DEFAULT_INTELLIGENCE_CONFIG
from app.database import init_db
from app.intelligence import (
    angle_diff_deg,
    bearing_deg,
    compute_confidence_score,
    compute_warning_distance_m,
    evaluate_movement_anomaly,
    find_duplicate_hazard,
    haversine_distance_m,
    match_hazards_for_driver,
)
from app.main import app


def _offset_point(lat: float, lng: float, dist_m: float, bearing_d: float) -> tuple[float, float]:
    R = 6_371_000.0
    ang = dist_m / R
    br = math.radians(bearing_d)
    p1 = math.radians(lat)
    l1 = math.radians(lng)
    p2 = math.asin(math.sin(p1) * math.cos(ang) + math.cos(p1) * math.sin(ang) * math.cos(br))
    l2 = l1 + math.atan2(math.sin(br) * math.sin(ang) * math.cos(p1), math.cos(ang) - math.sin(p1) * math.sin(p2))
    return math.degrees(p2), math.degrees(l2)


# ===================== UNIT TESTS: INTELLIGENCE =====================

def test_haversine_and_bearing_accuracy():
    lat1, lng1 = 12.9675, 79.9419
    lat2, lng2 = _offset_point(lat1, lng1, 500.0, 90.0)
    dist = haversine_distance_m(lat1, lng1, lat2, lng2)
    brng = bearing_deg(lat1, lng1, lat2, lng2)
    assert abs(dist - 500.0) < 2.0
    assert angle_diff_deg(brng, 90.0) < 1.0


def test_warning_distance_scales_with_speed_and_assumptions():
    cfg = DEFAULT_INTELLIGENCE_CONFIG
    low_speed = compute_warning_distance_m(30, "medium", cfg)
    high_speed = compute_warning_distance_m(100, "medium", cfg)
    critical = compute_warning_distance_m(100, "critical", cfg)
    wet_road = compute_warning_distance_m(100, "medium", cfg, braking_decel_ms2=3.0)

    assert high_speed["warning_distance_m"] > low_speed["warning_distance_m"]
    assert critical["warning_distance_m"] > high_speed["warning_distance_m"]
    assert wet_road["braking_distance_m"] > high_speed["braking_distance_m"]


def test_direction_aware_matching_filters_behind_and_opposite():
    cfg = DEFAULT_INTELLIGENCE_CONFIG
    h_lat, h_lng = 12.9675, 79.9419
    hazard = {
        "id": 1,
        "lat": h_lat,
        "lng": h_lng,
        "heading_deg": 90.0,  # Eastbound carriageway
        "road_name": "NH-48",
        "hazard_type": "stopped_vehicle",
        "severity": "high",
        "source": "manual_driver",
        "is_simulation": False,
        "status": "active",
        "confidence": 0.78,
        "corroborations": 2,
    }

    # Driver approaching Eastbound (240m West of hazard) -> ADVISORY (within 1.5x lookahead)
    adv_lat, adv_lng = _offset_point(h_lat, h_lng, 240.0, 270.0)
    m_adv = match_hazards_for_driver(adv_lat, adv_lng, 80.0, 90.0, [hazard], cfg)
    assert len(m_adv) == 1
    assert m_adv[0]["alert_level"] == "ADVISORY"
    assert m_adv[0]["direction_match"] == "SAME_DIRECTION"

    # Driver approaching Eastbound (140m West of hazard, inside ~166m warning zone) -> MUST WARN
    d_lat, d_lng = _offset_point(h_lat, h_lng, 140.0, 270.0)
    m_ahead = match_hazards_for_driver(d_lat, d_lng, 80.0, 90.0, [hazard], cfg)
    assert len(m_ahead) == 1
    assert m_ahead[0]["is_urgent"] is True
    assert m_ahead[0]["direction_match"] == "SAME_DIRECTION"

    # Driver already passed hazard (200m East heading East) -> NO WARN
    p_lat, p_lng = _offset_point(h_lat, h_lng, 200.0, 90.0)
    m_behind = match_hazards_for_driver(p_lat, p_lng, 80.0, 90.0, [hazard], cfg)
    assert len(m_behind) == 0

    # Driver on opposite carriageway (heading West toward it) -> FILTERED for stopped_vehicle
    o_lat, o_lng = _offset_point(h_lat, h_lng, 250.0, 90.0)
    m_opp = match_hazards_for_driver(o_lat, o_lng, 80.0, 270.0, [hazard], cfg)
    assert len(m_opp) == 0

    # Critical accident on opposite lane -> STILL WARNS as OPPOSITE_CRITICAL
    acc = dict(hazard, hazard_type="accident", severity="critical")
    m_opp_acc = match_hazards_for_driver(o_lat, o_lng, 80.0, 270.0, [acc], cfg)
    assert len(m_opp_acc) == 1
    assert m_opp_acc[0]["direction_match"] == "OPPOSITE_CRITICAL"


def test_duplicate_detection_respects_mode_and_heading():
    cfg = DEFAULT_INTELLIGENCE_CONFIG
    existing = [
        {
            "id": 10,
            "lat": 12.9675,
            "lng": 79.9419,
            "heading_deg": 90.0,
            "hazard_type": "stopped_vehicle",
            "is_simulation": False,
            "status": "active",
        }
    ]
    near_lat, near_lng = _offset_point(12.9675, 79.9419, 45.0, 90.0)
    dup, dist = find_duplicate_hazard(near_lat, near_lng, 95.0, "breakdown", False, existing, cfg)
    assert dup is not None and dist < 60.0

    # Simulation event must NEVER merge with real hazard
    no_dup_sim, _ = find_duplicate_hazard(near_lat, near_lng, 95.0, "stopped_vehicle", True, existing, cfg)
    assert no_dup_sim is None

    # Opposite heading must NOT merge
    no_dup_opp, _ = find_duplicate_hazard(near_lat, near_lng, 270.0, "stopped_vehicle", False, existing, cfg)
    assert no_dup_opp is None


def test_anomaly_detection_identifies_hard_braking_stop():
    cfg = DEFAULT_INTELLIGENCE_CONFIG
    samples = [
        {"timestamp_s": 0, "speed_kmh": 74, "accel_mag_ms2": 1.2},
        {"timestamp_s": 2, "speed_kmh": 42, "accel_mag_ms2": 6.8},
        {"timestamp_s": 4, "speed_kmh": 0.5, "accel_mag_ms2": 8.2},
        {"timestamp_s": 12, "speed_kmh": 0.0, "accel_mag_ms2": 0.3},
        {"timestamp_s": 32, "speed_kmh": 0.0, "accel_mag_ms2": 0.2},
    ]
    res = evaluate_movement_anomaly(samples, cfg)
    assert res["is_anomaly"] is True
    assert res["anomaly_score"] >= 0.6
    assert "hard_braking_detected" in res["reasons"]
    assert "prolonged_unplanned_stop_after_moving" in res["reasons"]


def test_confidence_scoring_increases_and_decreases():
    base = compute_confidence_score(
        "manual_driver", 1, 0, None, "2026-12-20T09:00:00Z", "2026-12-20T10:00:00Z"
    )
    corr = compute_confidence_score(
        "manual_driver", 3, 0, 0.85, "2026-12-20T09:00:00Z", "2026-12-20T10:00:00Z"
    )
    cleared = compute_confidence_score(
        "manual_driver", 1, 2, None, "2026-12-20T09:00:00Z", "2026-12-20T10:00:00Z"
    )
    assert corr["score"] > base["score"]
    assert cleared["score"] < base["score"]


# ===================== E2E API TESTS =====================

@pytest.fixture(scope="module")
def client():
    init_db()
    with TestClient(app) as c:
        yield c


def test_end_to_end_platform_workflows(client: TestClient):
    # 1. Health & no fake real-world hazards on fresh DB
    assert client.get("/api/health").status_code == 200
    initial_real = client.get("/api/hazards?status=active&mode=real").json()
    assert initial_real["count"] == 0

    # 2. Registration enforces privacy consent
    bad_reg = client.post(
        "/api/auth/register",
        json={
            "email": "no@consent.in",
            "password": "password123",
            "full_name": "No Consent",
            "privacy_consent": False,
        },
    )
    assert bad_reg.status_code == 400

    # 3. Register Driver A & Driver B
    reg_a = client.post(
        "/api/auth/register",
        json={
            "email": "driver.a@munnari.test",
            "password": "Password@123",
            "full_name": "Driver Alpha",
            "privacy_consent": True,
        },
    )
    assert reg_a.status_code == 201
    token_a = reg_a.json()["access_token"]
    headers_a = {"Authorization": f"Bearer {token_a}"}

    # 4. Driver A reports a real hazard & duplicate report merges cleanly
    h_lat, h_lng = 13.0827, 80.2707
    rep1 = client.post(
        "/api/hazards",
        headers=headers_a,
        json={
            "lat": h_lat,
            "lng": h_lng,
            "heading_deg": 90.0,
            "road_name": "Anna Salai Test Segment",
            "hazard_type": "stopped_vehicle",
            "severity": "high",
            "source": "manual_driver",
            "is_simulation": False,
            "description": "Unlit stalled van",
        },
    )
    assert rep1.status_code == 201
    h1 = rep1.json()["hazard"]
    assert h1["is_simulation"] is False
    # Privacy check: never expose identity
    assert "reporter_id" not in h1
    assert "driver.a@munnari.test" not in str(h1)
    assert "Driver Alpha" not in str(h1)

    dup_lat, dup_lng = _offset_point(h_lat, h_lng, 35.0, 90.0)
    rep2 = client.post(
        "/api/hazards",
        headers=headers_a,
        json={
            "lat": dup_lat,
            "lng": dup_lng,
            "heading_deg": 92.0,
            "road_name": "Anna Salai Test Segment",
            "hazard_type": "breakdown",
            "severity": "high",
            "source": "manual_driver",
            "is_simulation": False,
        },
    )
    assert rep2.status_code == 201
    assert rep2.json()["action"] == "corroborated_duplicate"
    assert rep2.json()["hazard"]["id"] == h1["id"]
    assert rep2.json()["hazard"]["confidence"] > h1["confidence"]

    # 5. Ephemeral driver ping returns warning & location_stored=False (135m < ~155m warn zone at 75 km/h)
    b_lat, b_lng = _offset_point(h_lat, h_lng, 135.0, 270.0)
    ping_res = client.post(
        "/api/driver/ping",
        json={
            "lat": b_lat,
            "lng": b_lng,
            "speed_kmh": 75.0,
            "heading_deg": 90.0,
            "include_simulation": False,
        },
    )
    assert ping_res.status_code == 200
    assert ping_res.json()["location_stored"] is False
    assert ping_res.json()["warnings_count"] == 1
    assert ping_res.json()["matches"][0]["hazard_id"] == h1["id"]

    # 6. Driver history contains user's own events
    hist = client.get("/api/hazards/my-history", headers=headers_a)
    assert hist.status_code == 200
    assert hist.json()["count"] >= 2

    # 7. Two-driver simulation workflow (strictly isolated from real data)
    sim_spawn = client.post(
        "/api/simulation/stopped-vehicle",
        json={
            "lat": 12.9675,
            "lng": 79.9419,
            "heading_deg": 265.0,
            "road_name": "NH-48 Simulated",
            "hazard_type": "stopped_vehicle",
            "severity": "high",
            "driver_label": "SIM-DRIVER-A",
        },
    )
    assert sim_spawn.status_code == 201
    sim_h = sim_spawn.json()["hazard"]
    assert sim_h["is_simulation"] is True

    # Driver B approaches 150m behind at 85 km/h (warning zone ~180m) -> urgent warning
    sim_b_lat, sim_b_lng = _offset_point(12.9675, 79.9419, 150.0, 85.0)
    sim_app = client.post(
        "/api/simulation/approach",
        json={
            "lat": sim_b_lat,
            "lng": sim_b_lng,
            "speed_kmh": 85.0,
            "heading_deg": 265.0,
            "driver_label": "SIM-DRIVER-B",
        },
    )
    assert sim_app.status_code == 200
    assert sim_app.json()["warnings_count"] == 1

    # Confirm raises confidence, clear removes hazard
    sim_conf = client.post(f"/api/simulation/hazards/{sim_h['id']}/confirm")
    assert sim_conf.json()["hazard"]["confidence"] > sim_h["confidence"]

    sim_clear = client.post(f"/api/simulation/hazards/{sim_h['id']}/clear?force=true")
    assert sim_clear.json()["cleared"] is True

    # Reset simulation MUST NOT delete the real hazard
    client.delete("/api/simulation/reset")
    real_after = client.get("/api/hazards?status=active&mode=real").json()
    assert real_after["count"] == 1

    # 8. Admin overview, analytics, system health, config update, resolve
    admin_login = client.post(
        "/api/auth/login",
        json={"email": "admin@munnari.in", "password": "MunnariAdmin@2027"},
    )
    assert admin_login.status_code == 200
    admin_headers = {"Authorization": f"Bearer {admin_login.json()['access_token']}"}

    ov = client.get("/api/admin/overview?mode=all", headers=admin_headers)
    assert ov.status_code == 200
    assert ov.json()["counts"]["active"] == 1

    an = client.get("/api/admin/analytics?mode=real", headers=admin_headers)
    assert an.status_code == 200
    assert len(an.json()["by_type"]) >= 1

    sy = client.get("/api/admin/system", headers=admin_headers)
    assert sy.status_code == 200
    assert sy.json()["database"]["integrity"] == "ok"
    assert sy.json()["privacy_model"]["journey_histories_stored"] is False

    res_h = client.post(f"/api/hazards/{h1['id']}/resolve", headers=admin_headers, json={"note": "Cleared"})
    assert res_h.status_code == 200
    assert res_h.json()["hazard"]["status"] == "resolved"

    # 9. Privacy toggle revocation pauses location sharing & right-to-erasure works
    priv = client.patch("/api/auth/privacy", headers=headers_a, json={"privacy_consent": False})
    assert priv.status_code == 200
    assert priv.json()["location_sharing_enabled"] is False
    assert priv.json()["auto_detect_enabled"] is False

    blocked_rep = client.post(
        "/api/hazards",
        headers=headers_a,
        json={"lat": 13.0, "lng": 80.2, "is_simulation": False},
    )
    assert blocked_rep.status_code == 403

    del_res = client.delete("/api/auth/account", headers=headers_a)
    assert del_res.status_code == 200
    assert client.get("/api/auth/me", headers=headers_a).status_code == 401
