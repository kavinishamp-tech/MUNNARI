"""Admin dashboard, analytics, geographic distribution, config, and system monitoring."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query

from app.config import DB_PATH
from app.database import get_db, get_intelligence_config, update_intelligence_config
from app.schemas import IntelligenceConfigUpdate
from app.security import require_admin
from app.service import RUNTIME_STATS, serialize_public_hazard, sweep_expired_hazards
from app.ws_manager import ws_manager

router = APIRouter(prefix="/api/admin", tags=["admin"])


@router.get("/overview")
def admin_overview(
    mode: str = Query("all", pattern="^(all|real|simulation)$"),
    _admin: dict = Depends(require_admin),
):
    sim_filter = ""
    if mode == "real":
        sim_filter = "WHERE is_simulation = 0"
    elif mode == "simulation":
        sim_filter = "WHERE is_simulation = 1"

    warn_filter = ""
    if mode == "real":
        warn_filter = "WHERE is_simulation = 0"
    elif mode == "simulation":
        warn_filter = "WHERE is_simulation = 1"

    with get_db() as conn:
        status_rows = conn.execute(
            f"SELECT status, COUNT(*) AS cnt, AVG(confidence) AS avg_conf FROM hazards {sim_filter} GROUP BY status"
        ).fetchall()
        status_counts = {r["status"]: int(r["cnt"]) for r in status_rows}
        avg_active_conf = conn.execute(
            f"SELECT AVG(confidence) AS avg_conf FROM hazards {'WHERE status = \"active\"' if not sim_filter else sim_filter + ' AND status = \"active\"'}"
        ).fetchone()["avg_conf"]

        total_reports = conn.execute(
            f"SELECT COUNT(*) AS cnt FROM hazard_reports {sim_filter}"
        ).fetchone()["cnt"]
        total_warnings = conn.execute(
            f"SELECT COUNT(*) AS cnt FROM warning_events {warn_filter}"
        ).fetchone()["cnt"]
        total_users = conn.execute("SELECT COUNT(*) AS cnt FROM users WHERE role = 'driver'").fetchone()["cnt"]

        sim_vs_real = conn.execute(
            """
            SELECT is_simulation, status, COUNT(*) AS cnt
            FROM hazards GROUP BY is_simulation, status
            """
        ).fetchall()

        recent_reports = [
            dict(r)
            for r in conn.execute(
                f"""
                SELECT hr.id, hr.hazard_id, hr.actor_tag, hr.action, hr.source,
                       hr.is_simulation, hr.confidence_after, hr.note, hr.created_at,
                       h.road_name, h.hazard_type
                FROM hazard_reports hr
                JOIN hazards h ON h.id = hr.hazard_id
                {('WHERE hr.is_simulation = 0' if mode == 'real' else ('WHERE hr.is_simulation = 1' if mode == 'simulation' else ''))}
                ORDER BY hr.created_at DESC
                LIMIT 25
                """
            ).fetchall()
        ]
        for rep in recent_reports:
            rep["is_simulation"] = bool(rep["is_simulation"])

    return {
        "mode": mode,
        "counts": {
            "active": status_counts.get("active", 0),
            "cleared": status_counts.get("cleared", 0),
            "expired": status_counts.get("expired", 0),
            "resolved": status_counts.get("resolved", 0),
            "total_hazards": sum(status_counts.values()),
            "total_reports": int(total_reports),
            "total_warnings_delivered": int(total_warnings),
            "registered_drivers": int(total_users),
        },
        "avg_active_confidence": round(float(avg_active_conf), 3) if avg_active_conf is not None else 0.0,
        "breakdown_real_vs_sim": [
            {"is_simulation": bool(r["is_simulation"]), "status": r["status"], "count": int(r["cnt"])}
            for r in sim_vs_real
        ],
        "recent_reports": recent_reports,
    }


@router.get("/analytics")
def admin_analytics(
    mode: str = Query("all", pattern="^(all|real|simulation)$"),
    _admin: dict = Depends(require_admin),
):
    sim_clause = ""
    if mode == "real":
        sim_clause = "WHERE is_simulation = 0"
    elif mode == "simulation":
        sim_clause = "WHERE is_simulation = 1"

    with get_db() as conn:
        by_type = [
            {"type": r["hazard_type"], "count": int(r["cnt"])}
            for r in conn.execute(
                f"SELECT hazard_type, COUNT(*) AS cnt FROM hazards {sim_clause} GROUP BY hazard_type ORDER BY cnt DESC"
            ).fetchall()
        ]
        by_severity = [
            {"severity": r["severity"], "count": int(r["cnt"])}
            for r in conn.execute(
                f"SELECT severity, COUNT(*) AS cnt FROM hazards {sim_clause} GROUP BY severity"
            ).fetchall()
        ]
        by_source = [
            {"source": r["source"], "count": int(r["cnt"])}
            for r in conn.execute(
                f"SELECT source, COUNT(*) AS cnt FROM hazards {sim_clause} GROUP BY source"
            ).fetchall()
        ]
        # Geographic clustering grid (0.05 deg ~ 5.5km buckets)
        geo_cells = [
            {
                "lat": round(float(r["lat_bin"]), 3),
                "lng": round(float(r["lng_bin"]), 3),
                "count": int(r["cnt"]),
                "active": int(r["active_cnt"]),
                "avg_confidence": round(float(r["avg_conf"]), 3),
                "sample_road": r["sample_road"] or "Unnamed road",
            }
            for r in conn.execute(
                f"""
                SELECT ROUND(lat / 0.05) * 0.05 AS lat_bin,
                       ROUND(lng / 0.05) * 0.05 AS lng_bin,
                       COUNT(*) AS cnt,
                       SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_cnt,
                       AVG(confidence) AS avg_conf,
                       MAX(road_name) AS sample_road
                FROM hazards
                {sim_clause}
                GROUP BY lat_bin, lng_bin
                ORDER BY cnt DESC
                LIMIT 50
                """
            ).fetchall()
        ]
        # Confidence histogram
        all_hazards = [
            dict(r)
            for r in conn.execute(f"SELECT confidence FROM hazards {sim_clause}").fetchall()
        ]
        buckets = {"0-25%": 0, "25-50%": 0, "50-75%": 0, "75-100%": 0}
        for row in all_hazards:
            c = float(row["confidence"])
            if c < 0.25:
                buckets["0-25%"] += 1
            elif c < 0.50:
                buckets["25-50%"] += 1
            elif c < 0.75:
                buckets["50-75%"] += 1
            else:
                buckets["75-100%"] += 1

        # Warnings by direction match
        warn_by_dir = [
            {"direction_match": r["direction_match"], "count": int(r["cnt"]), "avg_distance_m": round(float(r["avg_d"]), 1)}
            for r in conn.execute(
                f"""
                SELECT direction_match, COUNT(*) AS cnt, AVG(distance_m) AS avg_d
                FROM warning_events
                {sim_clause}
                GROUP BY direction_match
                """
            ).fetchall()
        ]

    return {
        "mode": mode,
        "by_type": by_type,
        "by_severity": by_severity,
        "by_source": by_source,
        "confidence_distribution": [{"bucket": k, "count": v} for k, v in buckets.items()],
        "geo_distribution": geo_cells,
        "warnings_by_direction": warn_by_dir,
    }


@router.get("/system")
def admin_system_health(_admin: dict = Depends(require_admin)):
    started = datetime.fromisoformat(RUNTIME_STATS["started_at"].replace("Z", "+00:00"))
    uptime_s = int((datetime.now(timezone.utc) - started).total_seconds())
    db_size_kb = round(DB_PATH.stat().st_size / 1024.0, 1) if DB_PATH.exists() else 0.0

    with get_db() as conn:
        integrity = conn.execute("PRAGMA quick_check;").fetchone()[0]
        table_counts = {
            tbl: int(conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0])
            for tbl in ("users", "hazards", "hazard_reports", "warning_events")
        }

    return {
        "status": "healthy" if integrity == "ok" else "degraded",
        "uptime_seconds": uptime_s,
        "database": {
            "engine": "SQLite (WAL)",
            "size_kb": db_size_kb,
            "integrity": integrity,
            "rows": table_counts,
        },
        "realtime": {
            "active_ws_connections": ws_manager.active_count,
            "ws_messages_sent": ws_manager.total_messages_sent,
        },
        "counters": RUNTIME_STATS,
        "intelligence_config": get_intelligence_config(),
        "privacy_model": {
            "journey_histories_stored": False,
            "public_identity_exposure": False,
            "edge_motion_processing": "Browser DeviceMotion + Geolocation (local only)",
        },
    }


@router.put("/config")
def admin_update_config(payload: IntelligenceConfigUpdate, _admin: dict = Depends(require_admin)):
    updates = payload.model_dump(exclude_none=True)
    updated = update_intelligence_config(updates)
    return {"config": updated}


@router.post("/sweep-expired")
async def trigger_expiry_sweep(_admin: dict = Depends(require_admin)):
    expired_count = await sweep_expired_hazards()
    return {"expired_count": expired_count}
