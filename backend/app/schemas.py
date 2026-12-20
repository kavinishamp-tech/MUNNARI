"""Pydantic schemas for request validation and response serialization."""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

HazardType = Literal["stopped_vehicle", "breakdown", "accident", "obstacle", "slow_traffic"]
HazardSeverity = Literal["low", "medium", "high", "critical"]
HazardSource = Literal["manual_driver", "auto_motion", "admin_report", "simulation"]
HazardStatus = Literal["active", "cleared", "expired", "resolved"]


# ---------- Auth & Privacy ----------
class RegisterRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=120)
    password: str = Field(..., min_length=6, max_length=128)
    full_name: str = Field(..., min_length=2, max_length=80)
    privacy_consent: bool = Field(..., description="Explicit user consent for event-only hazard processing")
    location_sharing_enabled: bool = True
    auto_detect_enabled: bool = True
    voice_warnings_enabled: bool = True
    anonymous_reporting: bool = True


class LoginRequest(BaseModel):
    email: str
    password: str


class PrivacyUpdateRequest(BaseModel):
    privacy_consent: Optional[bool] = None
    location_sharing_enabled: Optional[bool] = None
    auto_detect_enabled: Optional[bool] = None
    voice_warnings_enabled: Optional[bool] = None
    anonymous_reporting: Optional[bool] = None
    min_warning_speed_kmh: Optional[float] = Field(None, ge=0, le=160)
    reaction_time_s: Optional[float] = Field(None, ge=0.5, le=5.0)
    braking_decel_ms2: Optional[float] = Field(None, ge=2.0, le=9.0)


class UserPublic(BaseModel):
    id: int
    email: str
    full_name: str
    role: str
    created_at: str
    privacy_consent: bool
    location_sharing_enabled: bool
    auto_detect_enabled: bool
    voice_warnings_enabled: bool
    anonymous_reporting: bool
    min_warning_speed_kmh: float
    reaction_time_s: float
    braking_decel_ms2: float


class AuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserPublic


# ---------- Hazards ----------
class HazardCreateRequest(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    heading_deg: Optional[float] = Field(None, ge=0, lt=360)
    road_name: str = Field("", max_length=140)
    hazard_type: HazardType = "stopped_vehicle"
    severity: HazardSeverity = "high"
    source: HazardSource = "manual_driver"
    is_simulation: bool = False
    anomaly_score: Optional[float] = Field(None, ge=0.0, le=1.0)
    description: str = Field("", max_length=400)
    ttl_minutes: Optional[int] = Field(None, ge=2, le=240)


class HazardActionRequest(BaseModel):
    note: str = Field("", max_length=250)
    anomaly_score: Optional[float] = Field(None, ge=0.0, le=1.0)
    is_simulation: Optional[bool] = None


# ---------- Driver Ephemeral Ping (NEVER stored as journey history) ----------
class DriverPingRequest(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    speed_kmh: float = Field(0.0, ge=0, le=240)
    heading_deg: Optional[float] = Field(None, ge=0, lt=360)
    include_simulation: bool = True
    log_warning_events: bool = True
    reaction_time_s: Optional[float] = Field(None, ge=0.5, le=5.0)
    braking_decel_ms2: Optional[float] = Field(None, ge=2.0, le=9.0)


class MotionSample(BaseModel):
    timestamp_s: float
    speed_kmh: float = Field(..., ge=0, le=240)
    accel_mag_ms2: Optional[float] = Field(None, ge=0, le=100)


class AnomalyEvalRequest(BaseModel):
    samples: list[MotionSample] = Field(..., min_length=2, max_length=120)
    stationary_duration_override_s: Optional[float] = Field(None, ge=2, le=120)


# ---------- Admin Config ----------
class IntelligenceConfigUpdate(BaseModel):
    reaction_time_s: Optional[float] = Field(None, ge=0.5, le=5.0)
    braking_decel_ms2: Optional[float] = Field(None, ge=2.0, le=9.0)
    safety_margin_m: Optional[float] = Field(None, ge=10.0, le=200.0)
    min_warning_distance_m: Optional[float] = Field(None, ge=50.0, le=500.0)
    max_warning_distance_m: Optional[float] = Field(None, ge=300.0, le=3000.0)
    duplicate_radius_m: Optional[float] = Field(None, ge=20.0, le=500.0)
    duplicate_heading_deg: Optional[float] = Field(None, ge=15.0, le=180.0)
    forward_cone_deg: Optional[float] = Field(None, ge=20.0, le=120.0)
    same_direction_deg: Optional[float] = Field(None, ge=20.0, le=120.0)
    base_expiry_minutes: Optional[int] = Field(None, ge=5, le=240)
    min_display_confidence: Optional[float] = Field(None, ge=0.0, le=0.95)
    clearance_votes_to_resolve: Optional[int] = Field(None, ge=1, le=10)
    stationary_speed_kmh: Optional[float] = Field(None, ge=0.5, le=15.0)
    stationary_duration_s: Optional[float] = Field(None, ge=5.0, le=180.0)
    hard_braking_drop_kmh: Optional[float] = Field(None, ge=5.0, le=60.0)


# ---------- Simulation ----------
class SimStoppedVehicleRequest(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    heading_deg: Optional[float] = Field(None, ge=0, lt=360)
    road_name: str = Field("NH-48 Corridor (Simulated)", max_length=140)
    hazard_type: HazardType = "stopped_vehicle"
    severity: HazardSeverity = "high"
    anomaly_score: Optional[float] = Field(0.84, ge=0.0, le=1.0)
    description: str = Field("Simulated stopped vehicle blocking lane", max_length=400)
    ttl_minutes: Optional[int] = Field(30, ge=2, le=120)
    driver_label: str = Field("SIM-DRIVER-A", max_length=40)


class SimApproachRequest(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    speed_kmh: float = Field(72.0, ge=0, le=180)
    heading_deg: float = Field(0.0, ge=0, lt=360)
    driver_label: str = Field("SIM-DRIVER-B", max_length=40)
    reaction_time_s: Optional[float] = Field(None, ge=0.5, le=5.0)
    braking_decel_ms2: Optional[float] = Field(None, ge=2.0, le=9.0)
