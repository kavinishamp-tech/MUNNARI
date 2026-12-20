"""Simulation mode routes — strictly tagged is_simulation=1 and source='simulation'."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, status

from app.database import get_db, get_intelligence_config, utc_now_iso
from app.intelligence import compute_confidence_score, match_hazards_for_driver
from app.schemas import SimApproachRequest, SimStoppedVehicleRequest
from app.service import RUNTIME_STATS, create_or_merge_hazard, serialize_public_hazard
from app.ws_manager import ws_manager

router = APIRouter(prefix="/api/simulation", tags=["simulation"])


@router.post("/stopped-vehicle", status_code=status.HTTP_201_CREATED)
async def sim_spawn_stopped_vehicle(payload: SimStoppedVehicleRequest):
    """Simulate Driver A experiencing/reporting a stopped vehicle hazard."""
    result = await create_or_merge_hazard(
        lat=payload.lat,
        lng=payload.lng,
        heading_deg=payload.heading_deg,
        road_name=payload.road_name,
        hazard_type=payload.hazard_type,
        severity=payload.severity,
        source="simulation",
        is_simulation=True,
        anomaly_score=payload.anomaly_score,
        description=f"[SIMULATION] {payload.description}",
        ttl_minutes=payload.ttl_minutes,
        user=None,
        actor_tag_override=payload.driver_label,
    )
    return result


@router.post("/approach")
async def sim_approaching_vehicle(payload: SimApproachRequest):
    """Simulate Driver B approaching a hazard vector and evaluate warning delivery."""
    RUNTIME_STATS["pings_processed"] += 1
    cfg = get_intelligence_config()
    with get_db() as conn:
        rows = [
            dict(r)
            for r in conn.execute("SELECT * FROM hazards WHERE status = 'active' AND is_simulation = 1").fetchall()
        ]
    hazards = [serialize_public_hazard(r, include_breakdown=False) for r in rows]

    matches = match_hazards_for_driver(
        driver_lat=payload.lat,
        driver_lng=payload.lng,
        driver_speed_kmh=payload.speed_kmh,
        driver_heading_deg=payload.heading_deg,
        hazards=hazards,
        cfg=cfg,
        reaction_time_s=payload.reaction_time_s,
        braking_decel_ms2=payload.braking_decel_ms2,
    )

    urgent = [m for m in matches if m["is_urgent"]]
    if urgent:
        now = utc_now_iso()
        with get_db() as conn:
            for m in urgent[:3]:
                conn.execute(
                    """
                    INSERT INTO warning_events (
                        hazard_id, recipient_tag, distance_m, warning_distance_m,
                        speed_kmh, bearing_diff_deg, direction_match, is_simulation, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
                    """,
                    (
                        m["hazard_id"],
                        payload.driver_label,
                        m["distance_m"],
                        m["warning_distance_m"],
                        payload.speed_kmh,
                        m["bearing_diff_deg"],
                        m["direction_match"],
                        now,
                    ),
                )
        RUNTIME_STATS["warnings_issued"] += len(urgent[:3])
        await ws_manager.broadcast(
            "sim_warning_delivered",
            {
                "driver_label": payload.driver_label,
                "hazard_id": urgent[0]["hazard_id"],
                "alert_level": urgent[0]["alert_level"],
                "distance_m": urgent[0]["distance_m"],
                "warning_distance_m": urgent[0]["warning_distance_m"],
                "speed_kmh": payload.speed_kmh,
                "ttc_s": urgent[0]["ttc_s"],
                "direction_match": urgent[0]["direction_match"],
                "voice_message": urgent[0]["voice_message"],
                "timestamp": now,
            },
        )

    return {
        "simulation": True,
        "driver_label": payload.driver_label,
        "speed_kmh": payload.speed_kmh,
        "heading_deg": payload.heading_deg,
        "warnings_count": len(urgent),
        "matches": matches,
    }


@router.post("/hazards/{hazard_id}/confirm")
async def sim_confirm_hazard(hazard_id: int, driver_label: str = "SIM-DRIVER-C"):
    cfg = get_intelligence_config()
    now = utc_now_iso()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM hazards WHERE id = ? AND is_simulation = 1", (hazard_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Simulation hazard not found")
        h = dict(row)
        if h["status"] != "active":
            raise HTTPException(status_code=400, detail=f"Simulation hazard is '{h['status']}'")
        new_corr = int(h["corroborations"]) + 1
        conf_info = compute_confidence_score(
            source="simulation",
            corroborations=new_corr,
            clearance_votes=int(h["clearance_votes"]),
            anomaly_score=h.get("anomaly_score"),
            last_confirmed_at=now,
            expires_at=h["expires_at"],
            severity=h["severity"],
        )
        conn.execute(
            "UPDATE hazards SET corroborations = ?, confidence = ?, last_confirmed_at = ?, updated_at = ? WHERE id = ?",
            (new_corr, conf_info["score"], now, now, hazard_id),
        )
        conn.execute(
            """
            INSERT INTO hazard_reports (
                hazard_id, user_id, actor_tag, action, source, is_simulation,
                confidence_after, note, created_at
            ) VALUES (?, NULL, ?, 'corroborate', 'simulation', 1, ?, 'Simulated witness corroborated hazard', ?)
            """,
            (hazard_id, driver_label, conf_info["score"], now),
        )
        updated = serialize_public_hazard(dict(conn.execute("SELECT * FROM hazards WHERE id = ?", (hazard_id,)).fetchone()))

    await ws_manager.broadcast("hazard_updated", {"hazard": updated, "action": "sim_confirmed"})
    return {"hazard": updated}


@router.post("/hazards/{hazard_id}/clear")
async def sim_clear_hazard(hazard_id: int, driver_label: str = "SIM-DRIVER-D", force: bool = False):
    cfg = get_intelligence_config()
    now = utc_now_iso()
    votes_needed = int(cfg.get("clearance_votes_to_resolve", 2))
    with get_db() as conn:
        row = conn.execute("SELECT * FROM hazards WHERE id = ? AND is_simulation = 1", (hazard_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Simulation hazard not found")
        h = dict(row)
        new_clear = int(h["clearance_votes"]) + (votes_needed if force else 1)
        should_clear = force or new_clear >= votes_needed
        conf_info = compute_confidence_score(
            source="simulation",
            corroborations=int(h["corroborations"]),
            clearance_votes=new_clear,
            anomaly_score=h.get("anomaly_score"),
            last_confirmed_at=h["last_confirmed_at"],
            expires_at=h["expires_at"],
            severity=h["severity"],
        )
        if should_clear:
            conn.execute(
                """
                UPDATE hazards
                SET clearance_votes = ?, confidence = ?, status = 'cleared',
                    updated_at = ?, resolved_at = ?, resolved_reason = 'Cleared in simulation'
                WHERE id = ?
                """,
                (new_clear, conf_info["score"], now, now, hazard_id),
            )
        else:
            conn.execute(
                "UPDATE hazards SET clearance_votes = ?, confidence = ?, updated_at = ? WHERE id = ?",
                (new_clear, conf_info["score"], now, hazard_id),
            )
        conn.execute(
            """
            INSERT INTO hazard_reports (
                hazard_id, user_id, actor_tag, action, source, is_simulation,
                confidence_after, note, created_at
            ) VALUES (?, NULL, ?, 'clear', 'simulation', 1, ?, ?, ?)
            """,
            (
                hazard_id,
                driver_label,
                conf_info["score"],
                f"Simulated clearance report ({'forced' if force else f'{new_clear}/{votes_needed}'})",
                now,
            ),
        )
        updated = serialize_public_hazard(dict(conn.execute("SELECT * FROM hazards WHERE id = ?", (hazard_id,)).fetchone()))

    await ws_manager.broadcast(
        "hazard_cleared" if should_clear else "hazard_updated",
        {"hazard": updated, "action": "sim_cleared" if should_clear else "sim_clearance_vote"},
    )
    return {"cleared": should_clear, "hazard": updated}


@router.get("/warning-log")
def sim_warning_log(limit: int = 30):
    with get_db() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT w.id, w.hazard_id, w.recipient_tag, w.distance_m,
                       w.warning_distance_m, w.speed_kmh, w.bearing_diff_deg,
                       w.direction_match, w.created_at, h.road_name, h.hazard_type, h.severity
                FROM warning_events w
                JOIN hazards h ON h.id = w.hazard_id
                WHERE w.is_simulation = 1
                ORDER BY w.created_at DESC
                LIMIT ?
                """,
                (min(limit, 100),),
            ).fetchall()
        ]
    return {"count": len(rows), "events": rows}


@router.delete("/reset")
async def sim_reset():
    """Clear ONLY simulation hazards and simulation events. Real reports are untouched."""
    with get_db() as conn:
        cur = conn.execute("DELETE FROM hazards WHERE is_simulation = 1")
        deleted_hazards = cur.rowcount
        conn.execute("DELETE FROM warning_events WHERE is_simulation = 1")
        conn.execute("DELETE FROM hazard_reports WHERE is_simulation = 1")
    await ws_manager.broadcast("simulation_reset", {"deleted_hazards": deleted_hazards})
    return {"deleted_simulation_hazards": deleted_hazards, "real_data_touched": False}
