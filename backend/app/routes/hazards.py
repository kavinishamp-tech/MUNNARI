"""Hazard reporting, corroboration, clearance, resolution, and history routes."""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.database import get_db, get_intelligence_config, utc_now_iso
from app.intelligence import compute_confidence_score, compute_expiry_iso, haversine_distance_m
from app.schemas import HazardActionRequest, HazardCreateRequest
from app.security import anonymize_tag, get_current_user, require_admin
from app.service import create_or_merge_hazard, serialize_public_hazard
from app.ws_manager import ws_manager

router = APIRouter(prefix="/api/hazards", tags=["hazards"])


@router.get("")
def list_hazards(
    status_filter: Optional[str] = Query("active", alias="status"),
    mode: str = Query("all", pattern="^(all|real|simulation)$"),
    hazard_type: Optional[str] = Query(None),
    min_confidence: float = Query(0.0, ge=0.0, le=1.0),
    limit: int = Query(200, ge=1, le=500),
):
    clauses = []
    params: list = []

    if status_filter and status_filter != "all":
        clauses.append("status = ?")
        params.append(status_filter)

    if mode == "real":
        clauses.append("is_simulation = 0")
    elif mode == "simulation":
        clauses.append("is_simulation = 1")

    if hazard_type and hazard_type != "all":
        clauses.append("hazard_type = ?")
        params.append(hazard_type)

    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    params.append(limit)

    with get_db() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                f"SELECT * FROM hazards {where} ORDER BY updated_at DESC LIMIT ?",
                params,
            ).fetchall()
        ]

    hazards = [serialize_public_hazard(r) for r in rows]
    if min_confidence > 0:
        hazards = [h for h in hazards if h["confidence"] >= min_confidence]

    return {"count": len(hazards), "hazards": hazards}


@router.get("/nearby")
def get_nearby_hazards(
    lat: float = Query(..., ge=-90, le=90),
    lng: float = Query(..., ge=-180, le=180),
    radius_m: float = Query(3000.0, ge=50, le=50000),
    mode: str = Query("all", pattern="^(all|real|simulation)$"),
):
    clauses = ["status = 'active'"]
    if mode == "real":
        clauses.append("is_simulation = 0")
    elif mode == "simulation":
        clauses.append("is_simulation = 1")

    with get_db() as conn:
        rows = [
            dict(r)
            for r in conn.execute(f"SELECT * FROM hazards WHERE {' AND '.join(clauses)}").fetchall()
        ]

    nearby = []
    for row in rows:
        d = haversine_distance_m(lat, lng, float(row["lat"]), float(row["lng"]))
        if d <= radius_m:
            h = serialize_public_hazard(row)
            h["distance_m"] = round(d, 1)
            nearby.append(h)

    nearby.sort(key=lambda x: x["distance_m"])
    return {"count": len(nearby), "hazards": nearby}


@router.get("/my-history")
def get_my_hazard_history(user: dict = Depends(get_current_user)):
    """Return ONLY hazard events reported/acted on by this user (never a GPS journey track)."""
    with get_db() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT hr.id AS report_id, hr.hazard_id, hr.action, hr.source,
                       hr.is_simulation, hr.confidence_after, hr.anomaly_score,
                       hr.note, hr.created_at,
                       h.road_name, h.hazard_type, h.severity, h.status, h.lat, h.lng
                FROM hazard_reports hr
                JOIN hazards h ON h.id = hr.hazard_id
                WHERE hr.user_id = ?
                ORDER BY hr.created_at DESC
                LIMIT 100
                """,
                (user["id"],),
            ).fetchall()
        ]
    for r in rows:
        r["is_simulation"] = bool(r["is_simulation"])
    return {"count": len(rows), "history": rows}


@router.get("/{hazard_id}")
def get_hazard_detail(hazard_id: int):
    with get_db() as conn:
        row = conn.execute("SELECT * FROM hazards WHERE id = ?", (hazard_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Hazard not found")
        reports = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, actor_tag, action, source, is_simulation,
                       confidence_after, anomaly_score, note, created_at
                FROM hazard_reports
                WHERE hazard_id = ?
                ORDER BY created_at DESC
                """,
                (hazard_id,),
            ).fetchall()
        ]
        warnings_count = conn.execute(
            "SELECT COUNT(*) AS cnt FROM warning_events WHERE hazard_id = ?", (hazard_id,)
        ).fetchone()["cnt"]

    for rep in reports:
        rep["is_simulation"] = bool(rep["is_simulation"])

    return {
        "hazard": serialize_public_hazard(dict(row)),
        "reports": reports,
        "warnings_delivered": int(warnings_count),
    }


@router.post("", status_code=status.HTTP_201_CREATED)
async def report_hazard(payload: HazardCreateRequest, user: dict = Depends(get_current_user)):
    if not user.get("privacy_consent") and not payload.is_simulation:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Privacy consent is revoked. Re-enable it in Privacy Settings to submit real reports.",
        )

    source = payload.source
    if payload.is_simulation:
        source = "simulation"
    elif source == "admin_report" and user.get("role") != "admin":
        source = "manual_driver"

    result = await create_or_merge_hazard(
        lat=payload.lat,
        lng=payload.lng,
        heading_deg=payload.heading_deg,
        road_name=payload.road_name,
        hazard_type=payload.hazard_type,
        severity=payload.severity,
        source=source,
        is_simulation=payload.is_simulation,
        anomaly_score=payload.anomaly_score,
        description=payload.description,
        ttl_minutes=payload.ttl_minutes,
        user=user,
    )
    return result


@router.post("/{hazard_id}/confirm")
async def confirm_hazard(hazard_id: int, payload: HazardActionRequest, user: dict = Depends(get_current_user)):
    cfg = get_intelligence_config()
    now = utc_now_iso()
    actor_tag = anonymize_tag(user["id"]) if user.get("anonymous_reporting", 1) else f"DRV-{user['id']}"

    with get_db() as conn:
        row = conn.execute("SELECT * FROM hazards WHERE id = ?", (hazard_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Hazard not found")
        h = dict(row)
        if h["status"] != "active":
            raise HTTPException(status_code=400, detail=f"Cannot confirm hazard in status '{h['status']}'")

        new_corr = int(h["corroborations"]) + 1
        new_expires = compute_expiry_iso(h["severity"], None, cfg)
        conf_info = compute_confidence_score(
            source=h["source"],
            corroborations=new_corr,
            clearance_votes=int(h["clearance_votes"]),
            anomaly_score=payload.anomaly_score if payload.anomaly_score is not None else h.get("anomaly_score"),
            last_confirmed_at=now,
            expires_at=new_expires,
            severity=h["severity"],
        )
        conn.execute(
            """
            UPDATE hazards
            SET corroborations = ?, confidence = ?, last_confirmed_at = ?, updated_at = ?, expires_at = ?
            WHERE id = ?
            """,
            (new_corr, conf_info["score"], now, now, new_expires, hazard_id),
        )
        conn.execute(
            """
            INSERT INTO hazard_reports (
                hazard_id, user_id, actor_tag, action, source, is_simulation,
                confidence_after, anomaly_score, note, created_at
            ) VALUES (?, ?, ?, 'corroborate', ?, ?, ?, ?, ?, ?)
            """,
            (
                hazard_id,
                user["id"],
                actor_tag,
                h["source"],
                h["is_simulation"],
                conf_info["score"],
                payload.anomaly_score,
                payload.note.strip() or "Driver confirmed hazard still present",
                now,
            ),
        )
        updated = serialize_public_hazard(dict(conn.execute("SELECT * FROM hazards WHERE id = ?", (hazard_id,)).fetchone()))

    await ws_manager.broadcast("hazard_updated", {"hazard": updated, "action": "confirmed"})
    return {"action": "confirmed", "hazard": updated}


@router.post("/{hazard_id}/clear")
async def report_hazard_clear(hazard_id: int, payload: HazardActionRequest, user: dict = Depends(get_current_user)):
    cfg = get_intelligence_config()
    now = utc_now_iso()
    actor_tag = anonymize_tag(user["id"]) if user.get("anonymous_reporting", 1) else f"DRV-{user['id']}"
    votes_needed = int(cfg.get("clearance_votes_to_resolve", 2))

    with get_db() as conn:
        row = conn.execute("SELECT * FROM hazards WHERE id = ?", (hazard_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Hazard not found")
        h = dict(row)
        if h["status"] != "active":
            raise HTTPException(status_code=400, detail=f"Hazard is already '{h['status']}'")

        new_clear = int(h["clearance_votes"]) + 1
        should_clear = new_clear >= votes_needed
        new_status = "cleared" if should_clear else "active"
        conf_info = compute_confidence_score(
            source=h["source"],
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
                    updated_at = ?, resolved_at = ?, resolved_reason = ?
                WHERE id = ?
                """,
                (new_clear, conf_info["score"], now, now, f"Cleared by {new_clear} driver reports", hazard_id),
            )
        else:
            conn.execute(
                """
                UPDATE hazards
                SET clearance_votes = ?, confidence = ?, updated_at = ?
                WHERE id = ?
                """,
                (new_clear, conf_info["score"], now, hazard_id),
            )

        conn.execute(
            """
            INSERT INTO hazard_reports (
                hazard_id, user_id, actor_tag, action, source, is_simulation,
                confidence_after, note, created_at
            ) VALUES (?, ?, ?, 'clear', ?, ?, ?, ?, ?)
            """,
            (
                hazard_id,
                user["id"],
                actor_tag,
                h["source"],
                h["is_simulation"],
                conf_info["score"],
                payload.note.strip() or f"Driver reported road clear ({new_clear}/{votes_needed})",
                now,
            ),
        )
        updated = serialize_public_hazard(dict(conn.execute("SELECT * FROM hazards WHERE id = ?", (hazard_id,)).fetchone()))

    await ws_manager.broadcast(
        "hazard_cleared" if new_status == "cleared" else "hazard_updated",
        {"hazard": updated, "action": "cleared" if should_clear else "clearance_vote"},
    )
    return {"action": "cleared" if should_clear else "clearance_vote", "votes_needed": votes_needed, "hazard": updated}


@router.post("/{hazard_id}/resolve")
async def admin_resolve_hazard(hazard_id: int, payload: HazardActionRequest, admin: dict = Depends(require_admin)):
    now = utc_now_iso()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM hazards WHERE id = ?", (hazard_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Hazard not found")
        h = dict(row)
        conn.execute(
            """
            UPDATE hazards
            SET status = 'resolved', updated_at = ?, resolved_at = ?, resolved_reason = ?
            WHERE id = ?
            """,
            (now, now, payload.note.strip() or "Resolved by operations admin", hazard_id),
        )
        conn.execute(
            """
            INSERT INTO hazard_reports (
                hazard_id, user_id, actor_tag, action, source, is_simulation,
                confidence_after, note, created_at
            ) VALUES (?, ?, 'ADMIN', 'resolve', ?, ?, ?, ?, ?)
            """,
            (
                hazard_id,
                admin["id"],
                h["source"],
                h["is_simulation"],
                h["confidence"],
                payload.note.strip() or "Resolved by operations admin",
                now,
            ),
        )
        updated = serialize_public_hazard(dict(conn.execute("SELECT * FROM hazards WHERE id = ?", (hazard_id,)).fetchone()))

    await ws_manager.broadcast("hazard_cleared", {"hazard": updated, "action": "admin_resolved"})
    return {"action": "resolved", "hazard": updated}
