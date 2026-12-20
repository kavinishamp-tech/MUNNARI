"""Driver ephemeral location matching & movement anomaly evaluation routes.

PRIVACY GUARANTEE:
POST /api/driver/ping NEVER persists driver GPS coordinates or journey histories.
Only anonymized warning delivery records (without driver lat/lng) are logged when
an urgent hazard warning is actually triggered.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.database import get_db, get_intelligence_config, utc_now_iso
from app.intelligence import evaluate_movement_anomaly, match_hazards_for_driver
from app.schemas import AnomalyEvalRequest, DriverPingRequest
from app.security import anonymize_tag, get_optional_user
from app.service import RUNTIME_STATS, serialize_public_hazard
from app.ws_manager import ws_manager

router = APIRouter(prefix="/api/driver", tags=["driver"])


@router.post("/ping")
async def driver_ephemeral_ping(payload: DriverPingRequest, user: dict | None = Depends(get_optional_user)):
    """Match driver's current vector against active hazards WITHOUT storing trajectory."""
    RUNTIME_STATS["pings_processed"] += 1
    cfg = get_intelligence_config()

    mode_clause = "" if payload.include_simulation else "AND is_simulation = 0"
    with get_db() as conn:
        rows = [
            dict(r)
            for r in conn.execute(f"SELECT * FROM hazards WHERE status = 'active' {mode_clause}").fetchall()
        ]
    hazards = [serialize_public_hazard(r, include_breakdown=False) for r in rows]

    t_r = payload.reaction_time_s
    a_b = payload.braking_decel_ms2
    if user:
        if t_r is None:
            t_r = float(user.get("reaction_time_s", cfg["reaction_time_s"]))
        if a_b is None:
            a_b = float(user.get("braking_decel_ms2", cfg["braking_decel_ms2"]))

    matches = match_hazards_for_driver(
        driver_lat=payload.lat,
        driver_lng=payload.lng,
        driver_speed_kmh=payload.speed_kmh,
        driver_heading_deg=payload.heading_deg,
        hazards=hazards,
        cfg=cfg,
        reaction_time_s=t_r,
        braking_decel_ms2=a_b,
    )

    urgent = [m for m in matches if m["is_urgent"]]
    if urgent and payload.log_warning_events:
        now = utc_now_iso()
        recipient_tag = anonymize_tag(user["id"]) if user else "ANON"
        with get_db() as conn:
            for m in urgent[:3]:
                conn.execute(
                    """
                    INSERT INTO warning_events (
                        hazard_id, recipient_tag, distance_m, warning_distance_m,
                        speed_kmh, bearing_diff_deg, direction_match, is_simulation, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        m["hazard_id"],
                        recipient_tag,
                        m["distance_m"],
                        m["warning_distance_m"],
                        payload.speed_kmh,
                        m["bearing_diff_deg"],
                        m["direction_match"],
                        1 if m["is_simulation"] else 0,
                        now,
                    ),
                )
        RUNTIME_STATS["warnings_issued"] += len(urgent[:3])
        await ws_manager.broadcast(
            "warning_delivered",
            {
                "hazard_id": urgent[0]["hazard_id"],
                "alert_level": urgent[0]["alert_level"],
                "distance_m": urgent[0]["distance_m"],
                "speed_kmh": payload.speed_kmh,
                "is_simulation": urgent[0]["is_simulation"],
                "direction_match": urgent[0]["direction_match"],
                "timestamp": now,
            },
        )

    return {
        "evaluated_at": utc_now_iso(),
        "location_stored": False,  # Explicit transparency guarantee
        "active_hazards_checked": len(hazards),
        "warnings_count": len(urgent),
        "matches": matches,
    }


@router.post("/anomaly-eval")
def evaluate_anomaly(payload: AnomalyEvalRequest):
    """Stateless movement-anomaly evaluation (mirrors local edge detector)."""
    RUNTIME_STATS["anomalies_evaluated"] += 1
    cfg = get_intelligence_config()
    samples = [s.model_dump() for s in payload.samples]
    return evaluate_movement_anomaly(
        samples=samples,
        cfg=cfg,
        stationary_duration_override_s=payload.stationary_duration_override_s,
    )
