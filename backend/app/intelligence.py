"""MUNNARI Hazard Intelligence Engine.

Implements:
- Haversine distance & initial bearing calculations
- Angular difference & direction-aware carriageway matching
- Dynamic speed-based warning distance calculation (reaction + braking + margin)
- Duplicate hazard spatial + directional detection
- Multi-factor explainable confidence scoring with temporal decay
- Movement-based stationary vehicle & anomaly detection evaluation
- Hazard expiry calculation
"""
from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any

from app.config import SEVERITY_BASE_TTL_MINUTES, SEVERITY_MULTIPLIERS, SOURCE_BASE_CONFIDENCE

EARTH_RADIUS_M = 6_371_000.0


def haversine_distance_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in meters between two WGS84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlam = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlam / 2.0) ** 2
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return EARTH_RADIUS_M * c


def bearing_deg(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Initial compass bearing [0, 360) from point 1 to point 2."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dlam = math.radians(lng2 - lng1)
    y = math.sin(dlam) * math.cos(phi2)
    x = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(dlam)
    brng = math.degrees(math.atan2(y, x))
    return (brng + 360.0) % 360.0


def angle_diff_deg(a: float, b: float) -> float:
    """Smallest angular difference in [0, 180] degrees."""
    diff = abs((a - b) % 360.0)
    return min(diff, 360.0 - diff)


def compute_warning_distance_m(
    speed_kmh: float,
    severity: str,
    cfg: dict[str, Any],
    reaction_time_s: float | None = None,
    braking_decel_ms2: float | None = None,
) -> dict[str, float]:
    """Calculate dynamic stopping & warning distance using kinematics.

    d_reaction = v * t_r
    d_braking  = v^2 / (2 * a_b)
    d_warning  = clamp((d_reaction + d_braking + safety_margin) * severity_mult, min_d, max_d)
    """
    t_r = float(reaction_time_s if reaction_time_s is not None else cfg.get("reaction_time_s", 2.0))
    a_b = float(braking_decel_ms2 if braking_decel_ms2 is not None else cfg.get("braking_decel_ms2", 4.5))
    margin = float(cfg.get("safety_margin_m", 45.0))
    min_d = float(cfg.get("min_warning_distance_m", 150.0))
    max_d = float(cfg.get("max_warning_distance_m", 1200.0))
    sev_mult = float(SEVERITY_MULTIPLIERS.get(severity, 1.0))

    v_ms = max(0.0, speed_kmh) / 3.6
    reaction_m = v_ms * t_r
    braking_m = (v_ms * v_ms) / max(0.5, 2.0 * a_b)
    stopping_m = reaction_m + braking_m
    raw_warning_m = (stopping_m + margin) * sev_mult
    warning_m = max(min_d, min(max_d, raw_warning_m))

    return {
        "speed_ms": round(v_ms, 2),
        "reaction_distance_m": round(reaction_m, 1),
        "braking_distance_m": round(braking_m, 1),
        "stopping_distance_m": round(stopping_m, 1),
        "safety_margin_m": round(margin, 1),
        "severity_multiplier": sev_mult,
        "warning_distance_m": round(warning_m, 1),
    }


def _parse_iso(ts: str | None) -> datetime:
    if not ts:
        return datetime.now(timezone.utc)
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except Exception:
        return datetime.now(timezone.utc)


def compute_confidence_score(
    source: str,
    corroborations: int,
    clearance_votes: int,
    anomaly_score: float | None,
    last_confirmed_at: str,
    expires_at: str,
    severity: str = "high",
) -> dict[str, Any]:
    """Compute explainable confidence score in [0.05, 0.99]."""
    base = float(SOURCE_BASE_CONFIDENCE.get(source, 0.65))
    # Diminishing returns for independent corroborations
    extra_corr = max(0, corroborations - 1)
    corr_boost = min(0.28, 0.14 * math.log2(extra_corr + 1))

    # Sensor anomaly boost (only when present)
    anomaly_boost = 0.0
    if anomaly_score is not None:
        anomaly_boost = max(-0.05, min(0.14, (float(anomaly_score) - 0.5) * 0.25))

    # Clearance penalty
    clear_penalty = clearance_votes * 0.22

    # Temporal decay since last confirmation
    now = datetime.now(timezone.utc)
    confirmed_dt = _parse_iso(last_confirmed_at)
    expires_dt = _parse_iso(expires_at)
    age_min = max(0.0, (now - confirmed_dt).total_seconds() / 60.0)
    total_ttl_min = max(5.0, (expires_dt - confirmed_dt).total_seconds() / 60.0)
    # Gentle decay over lifetime up to -0.25
    age_ratio = min(1.0, age_min / total_ttl_min)
    decay_penalty = round(0.22 * (age_ratio ** 1.4), 3)

    # Slight severity reliability prior for accidents
    sev_adj = 0.04 if severity == "critical" else 0.0

    raw = base + corr_boost + anomaly_boost + sev_adj - clear_penalty - decay_penalty
    score = round(max(0.05, min(0.99, raw)), 3)

    label = "HIGH" if score >= 0.75 else ("MEDIUM" if score >= 0.50 else "LOW")
    return {
        "score": score,
        "label": label,
        "breakdown": {
            "source_base": round(base, 3),
            "corroboration_boost": round(corr_boost, 3),
            "anomaly_boost": round(anomaly_boost, 3),
            "severity_adj": round(sev_adj, 3),
            "clearance_penalty": round(-clear_penalty, 3),
            "age_decay": round(-decay_penalty, 3),
            "age_minutes": round(age_min, 1),
        },
    }


def compute_expiry_iso(severity: str, ttl_minutes: int | None, cfg: dict[str, Any]) -> str:
    default_ttl = int(SEVERITY_BASE_TTL_MINUTES.get(severity, cfg.get("base_expiry_minutes", 45)))
    minutes = int(ttl_minutes) if ttl_minutes is not None else default_ttl
    return (
        (datetime.now(timezone.utc) + timedelta(minutes=minutes))
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def find_duplicate_hazard(
    lat: float,
    lng: float,
    heading_deg: float | None,
    hazard_type: str,
    is_simulation: bool,
    active_hazards: list[dict[str, Any]],
    cfg: dict[str, Any],
) -> tuple[dict[str, Any] | None, float | None]:
    """Identify an existing active hazard within spatial and directional tolerances."""
    dup_radius_m = float(cfg.get("duplicate_radius_m", 120.0))
    dup_heading_deg = float(cfg.get("duplicate_heading_deg", 55.0))

    best_match: dict[str, Any] | None = None
    best_dist: float | None = None

    for h in active_hazards:
        # Never merge simulated hazards with real-world reports!
        if bool(h.get("is_simulation")) != bool(is_simulation):
            continue
        if h.get("status") != "active":
            continue

        dist = haversine_distance_m(lat, lng, float(h["lat"]), float(h["lng"]))
        if dist > dup_radius_m:
            continue

        # Check heading compatibility when both headings are known
        h_heading = h.get("heading_deg")
        if heading_deg is not None and h_heading is not None:
            if angle_diff_deg(float(heading_deg), float(h_heading)) > dup_heading_deg:
                continue

        # Allow merging identical types or stopped_vehicle/breakdown equivalents
        compat = {h.get("hazard_type"), hazard_type}
        if len(compat) == 2 and not compat.issubset({"stopped_vehicle", "breakdown"}):
            # Still merge if extremely close (< 35m)
            if dist > 35.0:
                continue

        if best_dist is None or dist < best_dist:
            best_dist = dist
            best_match = h

    return best_match, best_dist


def match_hazards_for_driver(
    driver_lat: float,
    driver_lng: float,
    driver_speed_kmh: float,
    driver_heading_deg: float | None,
    hazards: list[dict[str, Any]],
    cfg: dict[str, Any],
    reaction_time_s: float | None = None,
    braking_decel_ms2: float | None = None,
) -> list[dict[str, Any]]:
    """Direction-aware hazard matcher returning sorted approaching hazard warnings."""
    forward_cone = float(cfg.get("forward_cone_deg", 65.0))
    same_dir_tol = float(cfg.get("same_direction_deg", 65.0))
    min_conf = float(cfg.get("min_display_confidence", 0.25))

    matches: list[dict[str, Any]] = []

    for h in hazards:
        if h.get("status") != "active":
            continue

        conf_val = float(h.get("confidence", 0.5))
        if conf_val < min_conf:
            continue

        dist_m = haversine_distance_m(driver_lat, driver_lng, float(h["lat"]), float(h["lng"]))
        kin = compute_warning_distance_m(
            driver_speed_kmh,
            h.get("severity", "high"),
            cfg,
            reaction_time_s=reaction_time_s,
            braking_decel_ms2=braking_decel_ms2,
        )
        warn_dist_m = kin["warning_distance_m"]

        # Quick outer bound filter (keep hazards within 1.5x warn distance for awareness)
        awareness_radius_m = max(warn_dist_m * 1.5, 250.0)
        if dist_m > awareness_radius_m:
            continue

        brng_to_hazard = bearing_deg(driver_lat, driver_lng, float(h["lat"]), float(h["lng"]))
        bearing_diff: float | None = None
        heading_diff: float | None = None
        direction_match = "OMNI_NEARBY"

        if driver_heading_deg is not None and driver_speed_kmh >= 5.0:
            bearing_diff = round(angle_diff_deg(driver_heading_deg, brng_to_hazard), 1)
            # Suppress hazards behind the driver
            if bearing_diff > forward_cone and dist_m > 35.0:
                continue

            h_heading = h.get("heading_deg")
            if h_heading is not None:
                heading_diff = round(angle_diff_deg(driver_heading_deg, float(h_heading)), 1)
                if heading_diff <= same_dir_tol:
                    direction_match = "SAME_DIRECTION"
                elif heading_diff >= (180.0 - same_dir_tol):
                    # Opposite carriageway: suppress non-critical alerts to avoid false alarms
                    if h.get("hazard_type") not in ("accident", "obstacle") and h.get("severity") != "critical":
                        continue
                    direction_match = "OPPOSITE_CRITICAL"
                else:
                    direction_match = "CROSS_PATH"
            else:
                direction_match = "AHEAD_UNORIENTED"
        elif dist_m <= warn_dist_m:
            direction_match = "OMNI_NEARBY"

        is_urgent = dist_m <= warn_dist_m
        ttc_s = round(dist_m / max(0.5, kin["speed_ms"]), 1) if kin["speed_ms"] > 0.5 else None

        if dist_m <= max(80.0, kin["stopping_distance_m"] * 1.15):
            alert_level = "CRITICAL"
        elif is_urgent:
            alert_level = "WARNING"
        else:
            alert_level = "ADVISORY"

        # Construct concise spoken warning text
        h_label = h.get("hazard_type", "stopped_vehicle").replace("_", " ")
        dist_spoken = f"{int(round(dist_m / 10.0) * 10)} meters" if dist_m >= 50 else f"{int(dist_m)} meters"
        road_part = f" on {h['road_name']}" if h.get("road_name") else ""
        sim_prefix = "Simulation alert: " if h.get("is_simulation") else ""
        voice_message = (
            f"{sim_prefix}{'Danger! ' if alert_level == 'CRITICAL' else 'Caution. '}"
            f"{h_label.capitalize()} ahead{road_part} in {dist_spoken}. Slow down."
        )

        matches.append(
            {
                "hazard_id": h["id"],
                "lat": h["lat"],
                "lng": h["lng"],
                "heading_deg": h.get("heading_deg"),
                "road_name": h.get("road_name", ""),
                "hazard_type": h["hazard_type"],
                "severity": h["severity"],
                "source": h["source"],
                "is_simulation": bool(h.get("is_simulation")),
                "confidence": conf_val,
                "corroborations": h.get("corroborations", 1),
                "distance_m": round(dist_m, 1),
                "bearing_to_hazard_deg": round(brng_to_hazard, 1),
                "bearing_diff_deg": bearing_diff,
                "heading_diff_deg": heading_diff,
                "direction_match": direction_match,
                "warning_distance_m": warn_dist_m,
                "stopping_distance_m": kin["stopping_distance_m"],
                "ttc_s": ttc_s,
                "alert_level": alert_level,
                "is_urgent": is_urgent,
                "voice_message": voice_message,
                "kinematics": kin,
            }
        )

    level_rank = {"CRITICAL": 0, "WARNING": 1, "ADVISORY": 2}
    matches.sort(key=lambda x: (level_rank.get(x["alert_level"], 3), x["distance_m"]))
    return matches


def evaluate_movement_anomaly(
    samples: list[dict[str, Any]],
    cfg: dict[str, Any],
    stationary_duration_override_s: float | None = None,
) -> dict[str, Any]:
    """Evaluate a rolling window of speed/acceleration samples for stopped-vehicle anomalies."""
    if len(samples) < 2:
        return {
            "is_anomaly": False,
            "anomaly_score": 0.0,
            "reason": "insufficient_samples",
            "signals": {},
        }

    ordered = sorted(samples, key=lambda s: float(s["timestamp_s"]))
    stat_speed = float(cfg.get("stationary_speed_kmh", 3.0))
    stat_dur_req = float(
        stationary_duration_override_s
        if stationary_duration_override_s is not None
        else cfg.get("stationary_duration_s", 25.0)
    )
    hard_drop = float(cfg.get("hard_braking_drop_kmh", 18.0))

    max_speed = max(float(s["speed_kmh"]) for s in ordered)
    latest_speed = float(ordered[-1]["speed_kmh"])

    # Compute continuous stationary tail duration
    stationary_start = None
    for s in reversed(ordered):
        if float(s["speed_kmh"]) <= stat_speed:
            stationary_start = float(s["timestamp_s"])
        else:
            break
    stationary_duration_s = (
        max(0.0, float(ordered[-1]["timestamp_s"]) - stationary_start) if stationary_start is not None else 0.0
    )

    # Compute steepest speed drop over a <=4s rolling window
    max_speed_drop_kmh = 0.0
    for i in range(len(ordered)):
        t_i = float(ordered[i]["timestamp_s"])
        v_i = float(ordered[i]["speed_kmh"])
        for j in range(i + 1, len(ordered)):
            dt = float(ordered[j]["timestamp_s"]) - t_i
            if dt > 4.5:
                break
            drop = v_i - float(ordered[j]["speed_kmh"])
            if drop > max_speed_drop_kmh:
                max_speed_drop_kmh = drop

    accel_vals = [float(s["accel_mag_ms2"]) for s in ordered if s.get("accel_mag_ms2") is not None]
    peak_accel_ms2 = max(accel_vals) if accel_vals else 0.0

    # Score signals
    was_moving = max_speed >= 18.0
    is_now_stationary = latest_speed <= stat_speed
    hard_braking = max_speed_drop_kmh >= hard_drop
    impact_jolt = peak_accel_ms2 >= 16.0

    score = 0.0
    reasons: list[str] = []

    if was_moving and is_now_stationary:
        stop_ratio = min(1.0, stationary_duration_s / max(1.0, stat_dur_req))
        score += 0.42 * stop_ratio
        if stop_ratio >= 1.0:
            reasons.append("prolonged_unplanned_stop_after_moving")
        elif stop_ratio >= 0.4:
            reasons.append("vehicle_stopped_after_moving")

    if hard_braking:
        score += min(0.35, 0.22 + 0.008 * (max_speed_drop_kmh - hard_drop))
        reasons.append("hard_braking_detected")

    if impact_jolt:
        score += min(0.30, 0.20 + 0.015 * (peak_accel_ms2 - 16.0))
        reasons.append("severe_acceleration_jolt")

    score = round(min(0.99, max(0.0, score)), 3)
    is_anomaly = (was_moving and is_now_stationary and stationary_duration_s >= stat_dur_req) or (
        hard_braking and is_now_stationary and score >= 0.55
    ) or (impact_jolt and is_now_stationary)

    return {
        "is_anomaly": bool(is_anomaly),
        "anomaly_score": score,
        "recommended_severity": "critical" if impact_jolt else ("high" if hard_braking else "medium"),
        "recommended_type": "accident" if impact_jolt else "stopped_vehicle",
        "reasons": reasons or ["normal_driving_pattern"],
        "signals": {
            "max_speed_kmh": round(max_speed, 1),
            "latest_speed_kmh": round(latest_speed, 1),
            "stationary_duration_s": round(stationary_duration_s, 1),
            "required_stationary_s": round(stat_dur_req, 1),
            "max_speed_drop_kmh": round(max_speed_drop_kmh, 1),
            "peak_accel_ms2": round(peak_accel_ms2, 2),
            "hard_braking": hard_braking,
            "impact_jolt": impact_jolt,
        },
    }
