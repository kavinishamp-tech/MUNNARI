"""SQLite database connection, schema initialization, and config persistence."""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator

from app.config import DB_PATH, DEFAULT_INTELLIGENCE_CONFIG


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False, timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


@contextmanager
def get_db() -> Iterator[sqlite3.Connection]:
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    """Create tables and indexes idempotently. Does NOT seed fake real-world hazards."""
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                full_name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'driver' CHECK (role IN ('driver', 'admin')),
                created_at TEXT NOT NULL,
                privacy_consent INTEGER NOT NULL DEFAULT 1,
                location_sharing_enabled INTEGER NOT NULL DEFAULT 1,
                auto_detect_enabled INTEGER NOT NULL DEFAULT 1,
                voice_warnings_enabled INTEGER NOT NULL DEFAULT 1,
                anonymous_reporting INTEGER NOT NULL DEFAULT 1,
                min_warning_speed_kmh REAL NOT NULL DEFAULT 10.0,
                reaction_time_s REAL NOT NULL DEFAULT 2.0,
                braking_decel_ms2 REAL NOT NULL DEFAULT 4.5
            );

            CREATE TABLE IF NOT EXISTS hazards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                lat REAL NOT NULL,
                lng REAL NOT NULL,
                heading_deg REAL,
                road_name TEXT NOT NULL DEFAULT '',
                hazard_type TEXT NOT NULL DEFAULT 'stopped_vehicle'
                    CHECK (hazard_type IN ('stopped_vehicle', 'breakdown', 'accident', 'obstacle', 'slow_traffic')),
                severity TEXT NOT NULL DEFAULT 'high'
                    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
                source TEXT NOT NULL DEFAULT 'manual_driver'
                    CHECK (source IN ('manual_driver', 'auto_motion', 'admin_report', 'simulation')),
                is_simulation INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'cleared', 'expired', 'resolved')),
                confidence REAL NOT NULL DEFAULT 0.65,
                corroborations INTEGER NOT NULL DEFAULT 1,
                clearance_votes INTEGER NOT NULL DEFAULT 0,
                anomaly_score REAL,
                reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                reporter_tag TEXT NOT NULL DEFAULT 'ANON',
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                last_confirmed_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                resolved_at TEXT,
                resolved_reason TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_hazards_status_sim ON hazards(status, is_simulation);
            CREATE INDEX IF NOT EXISTS idx_hazards_lat_lng ON hazards(lat, lng);
            CREATE INDEX IF NOT EXISTS idx_hazards_expires ON hazards(expires_at);

            CREATE TABLE IF NOT EXISTS hazard_reports (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                hazard_id INTEGER NOT NULL REFERENCES hazards(id) ON DELETE CASCADE,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                actor_tag TEXT NOT NULL DEFAULT 'ANON',
                action TEXT NOT NULL
                    CHECK (action IN ('create', 'corroborate', 'clear', 'resolve', 'expire', 'recalculate')),
                source TEXT NOT NULL,
                is_simulation INTEGER NOT NULL DEFAULT 0,
                confidence_after REAL NOT NULL,
                anomaly_score REAL,
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_reports_hazard ON hazard_reports(hazard_id);
            CREATE INDEX IF NOT EXISTS idx_reports_user ON hazard_reports(user_id);

            CREATE TABLE IF NOT EXISTS warning_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                hazard_id INTEGER NOT NULL REFERENCES hazards(id) ON DELETE CASCADE,
                recipient_tag TEXT NOT NULL DEFAULT 'ANON',
                distance_m REAL NOT NULL,
                warning_distance_m REAL NOT NULL,
                speed_kmh REAL NOT NULL,
                bearing_diff_deg REAL,
                direction_match TEXT NOT NULL,
                is_simulation INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_warnings_hazard ON warning_events(hazard_id);
            CREATE INDEX IF NOT EXISTS idx_warnings_sim_time ON warning_events(is_simulation, created_at);

            CREATE TABLE IF NOT EXISTS app_config (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )

        # Ensure default admin config exists
        now = utc_now_iso()
        for k, v in DEFAULT_INTELLIGENCE_CONFIG.items():
            conn.execute(
                "INSERT OR IGNORE INTO app_config (key, value_json, updated_at) VALUES (?, ?, ?)",
                (k, json.dumps(v), now),
            )

        # Seed default admin account only (no fake real-world hazards!)
        admin_exists = conn.execute("SELECT id FROM users WHERE email = ?", ("admin@munnari.in",)).fetchone()
        if not admin_exists:
            from app.security import hash_password  # local import to avoid cycle

            conn.execute(
                """
                INSERT INTO users (
                    email, password_hash, full_name, role, created_at,
                    privacy_consent, location_sharing_enabled, auto_detect_enabled,
                    voice_warnings_enabled, anonymous_reporting
                ) VALUES (?, ?, ?, 'admin', ?, 1, 0, 0, 1, 1)
                """,
                ("admin@munnari.in", hash_password("MunnariAdmin@2027"), "MUNNARI Operations Admin", now),
            )


def get_intelligence_config() -> dict[str, Any]:
    cfg = dict(DEFAULT_INTELLIGENCE_CONFIG)
    with get_db() as conn:
        rows = conn.execute("SELECT key, value_json FROM app_config").fetchall()
        for row in rows:
            try:
                cfg[row["key"]] = json.loads(row["value_json"])
            except Exception:
                pass
    return cfg


def update_intelligence_config(updates: dict[str, Any]) -> dict[str, Any]:
    now = utc_now_iso()
    with get_db() as conn:
        for k, v in updates.items():
            if k in DEFAULT_INTELLIGENCE_CONFIG and v is not None:
                conn.execute(
                    """
                    INSERT INTO app_config (key, value_json, updated_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
                    """,
                    (k, json.dumps(v), now),
                )
    return get_intelligence_config()
