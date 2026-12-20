"""Shared hazard lifecycle service: create/deduplicate, corroborate, clear, resolve, expire."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.database import get_db, get_intelligence_config, utc_now_iso
from app.intelligence import (
    compute_confidence_score,
    compute_expiry_iso,
    find_duplicate_hazard,
)
from app.security import anonymize_tag
from app.ws_manager import ws_manager

RUNTIME_STATS: dict[str, Any] = {
    "started_at": utc_now_iso(),
    "pings_processed": 0,
    "warnings_issued": 0,
    "anomalies_evaluated": 0,
    "expiry_sweeps": 0,
    "last_expiry_sweep": None,
}


def serialize_public_hazard(row: dict[str, Any], include_breakdown: bool = True) -> dict[str, Any]:
    """Return a privacy-safe representation of a hazard (never exposes reporter_id or identity)."""
    conf_info = compute_confidence_score(
        source=row["source"],
        corroborations=int(row["corroborations"]),
        clearance_votes=int(row["clearance_votes"]),
        anomaly_score=row.get("anomaly_score"),
        last_confirmed_at=row["last_confirmed_at"],
        expires_at=row["expires_at"],
        severity=row["severity"],
    )
    out = {
        "id": row["id"],
        "lat": float(row["lat"]),
        "lng": float(row["lng"]),
        "heading_deg": float(row["heading_deg"]) if row.get("heading_deg") is not None else None,
        "road_name": row.get("road_name") or "",
        "hazard_type": row["hazard_type"],
        "severity": row["severity"],
        "source": row["source"],
        "is_simulation": bool(row["is_simulation"]),
        "status": row["status"],
        "confidence": conf_info["score"],
        "confidence_label": conf_info["label"],
        "corroborations": int(row["corroborations"]),
        "clearance_votes": int(row["clearance_votes"]),
        "anomaly_score": float(row["anomaly_score"]) if row.get("anomaly_score") is not None else None,
        "reporter_tag": row.get("reporter_tag") or "ANON",
        "description": row.get("description") or "",
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "last_confirmed_at": row["last_confirmed_at"],
        "expires_at": row["expires_at"],
        "resolved_at": row.get("resolved_at"),
        "resolved_reason": row.get("resolved_reason"),
    }
    if include_breakdown:
        out["confidence_breakdown"] = conf_info["breakdown"]
    return out


async def create_or_merge_hazard(
    *,
    lat: float,
    lng: float,
    heading_deg: float | None,
    road_name: str,
    hazard_type: str,
    severity: str,
    source: str,
    is_simulation: bool,
    anomaly_score: float | None,
    description: str,
    ttl_minutes: int | None,
    user: dict[str, Any] | None,
    actor_tag_override: str | None = None,
) -> dict[str, Any]:
    """Create a new hazard or corroborate an existing duplicate hazard."""
    cfg = get_intelligence_config()
    now = utc_now_iso()

    if actor_tag_override:
        actor_tag = actor_tag_override
    elif user is not None:
        actor_tag = anonymize_tag(user["id"]) if user.get("anonymous_reporting", 1) else f"DRV-{user['id']}"
    else:
        actor_tag = "ANON"

    user_id = user["id"] if user else None

    with get_db() as conn:
        active_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM hazards WHERE status = 'active' AND is_simulation = ?",
                (1 if is_simulation else 0,),
            ).fetchall()
        ]
        dup, dup_dist_m = find_duplicate_hazard(
            lat=lat,
            lng=lng,
            heading_deg=heading_deg,
            hazard_type=hazard_type,
            is_simulation=is_simulation,
            active_hazards=active_rows,
            cfg=cfg,
        )

        if dup is not None:
            new_corr = int(dup["corroborations"]) + 1
            new_expires = compute_expiry_iso(dup["severity"], ttl_minutes, cfg)
            merged_anomaly = anomaly_score if anomaly_score is not None else dup.get("anomaly_score")
            if anomaly_score is not None and dup.get("anomaly_score") is not None:
                merged_anomaly = max(float(dup["anomaly_score"]), float(anomaly_score))

            conf_info = compute_confidence_score(
                source=dup["source"],
                corroborations=new_corr,
                clearance_votes=int(dup["clearance_votes"]),
                anomaly_score=merged_anomaly,
                last_confirmed_at=now,
                expires_at=new_expires,
                severity=dup["severity"],
            )
            conn.execute(
                """
                UPDATE hazards
                SET corroborations = ?, confidence = ?, anomaly_score = ?,
                    last_confirmed_at = ?, updated_at = ?, expires_at = ?
                WHERE id = ?
                """,
                (new_corr, conf_info["score"], merged_anomaly, now, now, new_expires, dup["id"]),
            )
            conn.execute(
                """
                INSERT INTO hazard_reports (
                    hazard_id, user_id, actor_tag, action, source, is_simulation,
                    confidence_after, anomaly_score, note, created_at
                ) VALUES (?, ?, ?, 'corroborate', ?, ?, ?, ?, ?, ?)
                """,
                (
                    dup["id"],
                    user_id,
                    actor_tag,
                    source,
                    1 if is_simulation else 0,
                    conf_info["score"],
                    anomaly_score,
                    f"Merged duplicate within {round(dup_dist_m or 0, 1)}m. {description}".strip(),
                    now,
                ),
            )
            updated_row = dict(conn.execute("SELECT * FROM hazards WHERE id = ?", (dup["id"],)).fetchone())
            hazard_out = serialize_public_hazard(updated_row)
            action_taken = "corroborated_duplicate"
        else:
            expires_at = compute_expiry_iso(severity, ttl_minutes, cfg)
            conf_info = compute_confidence_score(
                source=source,
                corroborations=1,
                clearance_votes=0,
                anomaly_score=anomaly_score,
                last_confirmed_at=now,
                expires_at=expires_at,
                severity=severity,
            )
            cur = conn.execute(
                """
                INSERT INTO hazards (
                    lat, lng, heading_deg, road_name, hazard_type, severity, source,
                    is_simulation, status, confidence, corroborations, clearance_votes,
                    anomaly_score, reporter_id, reporter_tag, description,
                    created_at, updated_at, last_confirmed_at, expires_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    lat,
                    lng,
                    heading_deg,
                    road_name.strip(),
                    hazard_type,
                    severity,
                    source,
                    1 if is_simulation else 0,
                    conf_info["score"],
                    anomaly_score,
                    user_id,
                    actor_tag,
                    description.strip(),
                    now,
                    now,
                    now,
                    expires_at,
                ),
            )
            new_id = cur.lastrowid
            conn.execute(
                """
                INSERT INTO hazard_reports (
                    hazard_id, user_id, actor_tag, action, source, is_simulation,
                    confidence_after, anomaly_score, note, created_at
                ) VALUES (?, ?, ?, 'create', ?, ?, ?, ?, ?, ?)
                """,
                (
                    new_id,
                    user_id,
                    actor_tag,
                    source,
                    1 if is_simulation else 0,
                    conf_info["score"],
                    anomaly_score,
                    description.strip() or f"New {hazard_type.replace('_', ' ')} report",
                    now,
                ),
            )
            created_row = dict(conn.execute("SELECT * FROM hazards WHERE id = ?", (new_id,)).fetchone())
            hazard_out = serialize_public_hazard(created_row)
            action_taken = "created"

    await ws_manager.broadcast(
        "hazard_updated" if action_taken == "corroborated_duplicate" else "hazard_created",
        {"hazard": hazard_out, "action": action_taken, "duplicate_distance_m": round(dup_dist_m, 1) if dup_dist_m is not None else None},
    )
    return {
        "action": action_taken,
        "duplicate_distance_m": round(dup_dist_m, 1) if dup_dist_m is not None else None,
        "hazard": hazard_out,
    }


async def sweep_expired_hazards() -> int:
    """Mark active hazards past expires_at as expired and refresh confidence decay on active ones."""
    now_dt = datetime.now(timezone.utc)
    now_iso = now_dt.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    expired_ids: list[int] = []

    with get_db() as conn:
        rows = [dict(r) for r in conn.execute("SELECT * FROM hazards WHERE status = 'active'").fetchall()]
        for row in rows:
            exp_dt = datetime.fromisoformat(row["expires_at"].replace("Z", "+00:00"))
            if now_dt >= exp_dt:
                conn.execute(
                    """
                    UPDATE hazards
                    SET status = 'expired', updated_at = ?, resolved_at = ?, resolved_reason = 'TTL expired'
                    WHERE id = ?
                    """,
                    (now_iso, now_iso, row["id"]),
                )
                conn.execute(
                    """
                    INSERT INTO hazard_reports (
                        hazard_id, user_id, actor_tag, action, source, is_simulation,
                        confidence_after, note, created_at
                    ) VALUES (?, NULL, 'SYSTEM', 'expire', ?, ?, ?, 'Hazard automatically expired after TTL', ?)
                    """,
                    (row["id"], row["source"], row["is_simulation"], row["confidence"], now_iso),
                )
                expired_ids.append(row["id"])
            else:
                conf_info = compute_confidence_score(
                    source=row["source"],
                    corroborations=int(row["corroborations"]),
                    clearance_votes=int(row["clearance_votes"]),
                    anomaly_score=row.get("anomaly_score"),
                    last_confirmed_at=row["last_confirmed_at"],
                    expires_at=row["expires_at"],
                    severity=row["severity"],
                )
                if abs(conf_info["score"] - float(row["confidence"])) >= 0.01:
                    conn.execute(
                        "UPDATE hazards SET confidence = ?, updated_at = ? WHERE id = ?",
                        (conf_info["score"], now_iso, row["id"]),
                    )

    RUNTIME_STATS["expiry_sweeps"] += 1
    RUNTIME_STATS["last_expiry_sweep"] = now_iso

    if expired_ids:
        await ws_manager.broadcast("hazards_expired", {"hazard_ids": expired_ids, "timestamp": now_iso})
    return len(expired_ids)
