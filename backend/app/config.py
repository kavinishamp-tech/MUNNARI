"""Application configuration and default intelligence parameters."""
from __future__ import annotations

import os
import secrets
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

DB_PATH = Path(os.getenv("MUNNARI_DB_PATH", str(DATA_DIR / "munnari.db")))
SECRET_FILE = DATA_DIR / ".secret_key"


def _load_or_create_secret() -> str:
    env_secret = os.getenv("MUNNARI_SECRET_KEY")
    if env_secret:
        return env_secret
    if SECRET_FILE.exists():
        return SECRET_FILE.read_text(encoding="utf-8").strip()
    generated = secrets.token_urlsafe(48)
    SECRET_FILE.write_text(generated, encoding="utf-8")
    return generated


SECRET_KEY = _load_or_create_secret()
TOKEN_EXPIRE_HOURS = int(os.getenv("MUNNARI_TOKEN_EXPIRE_HOURS", "24"))

CORS_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "MUNNARI_CORS_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173,http://localhost:3000",
    ).split(",")
    if origin.strip()
]

# Default Hazard Intelligence parameters (configurable at runtime by Admin)
DEFAULT_INTELLIGENCE_CONFIG = {
    "reaction_time_s": 2.0,          # Conservative reaction time for mixed Indian traffic
    "braking_decel_ms2": 4.5,        # Conservative braking deceleration (uneven/wet asphalt)
    "safety_margin_m": 45.0,         # Extra safety buffer distance
    "min_warning_distance_m": 150.0, # Minimum warning radius regardless of low speed
    "max_warning_distance_m": 1200.0,# Maximum warning radius cap
    "duplicate_radius_m": 120.0,     # Spatial merge threshold for duplicate hazards
    "duplicate_heading_deg": 55.0,   # Heading tolerance for duplicate detection
    "forward_cone_deg": 65.0,        # Half-angle ahead of driver to treat hazard as approaching
    "same_direction_deg": 65.0,      # Max heading difference for same-carriageway matching
    "base_expiry_minutes": 45,       # Default TTL for a manual/auto stopped-vehicle report
    "min_display_confidence": 0.25,  # Below this confidence, suppress active voice alerts
    "expiry_sweep_seconds": 30,      # Background hazard expiry sweep interval
    "clearance_votes_to_resolve": 2, # Distinct clearance reports needed to auto-clear
    "stationary_speed_kmh": 3.0,     # Speed below which vehicle is considered stationary
    "stationary_duration_s": 25.0,   # Seconds stationary after moving to trigger anomaly
    "hard_braking_drop_kmh": 18.0,   # Sudden drop in 3s window indicating hard braking
}

# Initial confidence priors by report source
SOURCE_BASE_CONFIDENCE = {
    "admin_report": 0.85,
    "auto_motion": 0.62,
    "manual_driver": 0.68,
    "simulation": 0.70,
}

SEVERITY_MULTIPLIERS = {
    "low": 0.90,
    "medium": 1.00,
    "high": 1.15,
    "critical": 1.30,
}

SEVERITY_BASE_TTL_MINUTES = {
    "low": 25,
    "medium": 45,
    "high": 60,
    "critical": 90,
}
