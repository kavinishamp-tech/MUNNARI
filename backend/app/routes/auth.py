"""Authentication and privacy settings routes."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status

from app.database import get_db, utc_now_iso
from app.schemas import AuthResponse, LoginRequest, PrivacyUpdateRequest, RegisterRequest, UserPublic
from app.security import create_access_token, get_current_user, hash_password, verify_password

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _to_user_public(row: dict) -> UserPublic:
    return UserPublic(
        id=row["id"],
        email=row["email"],
        full_name=row["full_name"],
        role=row["role"],
        created_at=row["created_at"],
        privacy_consent=bool(row["privacy_consent"]),
        location_sharing_enabled=bool(row["location_sharing_enabled"]),
        auto_detect_enabled=bool(row["auto_detect_enabled"]),
        voice_warnings_enabled=bool(row["voice_warnings_enabled"]),
        anonymous_reporting=bool(row["anonymous_reporting"]),
        min_warning_speed_kmh=float(row["min_warning_speed_kmh"]),
        reaction_time_s=float(row["reaction_time_s"]),
        braking_decel_ms2=float(row["braking_decel_ms2"]),
    )


@router.post("/register", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
def register(payload: RegisterRequest):
    if not payload.privacy_consent:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Explicit privacy consent is required to register for MUNNARI.",
        )
    email = payload.email.strip().lower()
    if "@" not in email or "." not in email.split("@")[-1]:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Please enter a valid email address.")

    now = utc_now_iso()
    with get_db() as conn:
        existing = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
        if existing:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="An account with this email already exists.")
        cur = conn.execute(
            """
            INSERT INTO users (
                email, password_hash, full_name, role, created_at,
                privacy_consent, location_sharing_enabled, auto_detect_enabled,
                voice_warnings_enabled, anonymous_reporting
            ) VALUES (?, ?, ?, 'driver', ?, ?, ?, ?, ?, ?)
            """,
            (
                email,
                hash_password(payload.password),
                payload.full_name.strip(),
                now,
                1 if payload.privacy_consent else 0,
                1 if payload.location_sharing_enabled else 0,
                1 if payload.auto_detect_enabled else 0,
                1 if payload.voice_warnings_enabled else 0,
                1 if payload.anonymous_reporting else 0,
            ),
        )
        row = dict(
            conn.execute(
                """
                SELECT id, email, full_name, role, created_at,
                       privacy_consent, location_sharing_enabled, auto_detect_enabled,
                       voice_warnings_enabled, anonymous_reporting,
                       min_warning_speed_kmh, reaction_time_s, braking_decel_ms2
                FROM users WHERE id = ?
                """,
                (cur.lastrowid,),
            ).fetchone()
        )

    token = create_access_token(row["id"], row["role"], row["email"])
    return AuthResponse(access_token=token, user=_to_user_public(row))


@router.post("/login", response_model=AuthResponse)
def login(payload: LoginRequest):
    email = payload.email.strip().lower()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if not row or not verify_password(payload.password, row["password_hash"]):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password.")
    user_dict = dict(row)
    token = create_access_token(user_dict["id"], user_dict["role"], user_dict["email"])
    return AuthResponse(access_token=token, user=_to_user_public(user_dict))


@router.get("/me", response_model=UserPublic)
def get_me(user: dict = Depends(get_current_user)):
    return _to_user_public(user)


@router.patch("/privacy", response_model=UserPublic)
def update_privacy(payload: PrivacyUpdateRequest, user: dict = Depends(get_current_user)):
    fields = payload.model_dump(exclude_none=True)
    if not fields:
        return _to_user_public(user)

    db_updates = {}
    for k, v in fields.items():
        if isinstance(v, bool):
            db_updates[k] = 1 if v else 0
        else:
            db_updates[k] = v

    # If user revokes privacy consent, automatically turn off sharing and auto-detect
    if db_updates.get("privacy_consent") == 0:
        db_updates["location_sharing_enabled"] = 0
        db_updates["auto_detect_enabled"] = 0

    set_clause = ", ".join(f"{k} = ?" for k in db_updates)
    values = list(db_updates.values()) + [user["id"]]

    with get_db() as conn:
        conn.execute(f"UPDATE users SET {set_clause} WHERE id = ?", values)
        updated = dict(
            conn.execute(
                """
                SELECT id, email, full_name, role, created_at,
                       privacy_consent, location_sharing_enabled, auto_detect_enabled,
                       voice_warnings_enabled, anonymous_reporting,
                       min_warning_speed_kmh, reaction_time_s, braking_decel_ms2
                FROM users WHERE id = ?
                """,
                (user["id"],),
            ).fetchone()
        )
    return _to_user_public(updated)


@router.delete("/account")
def delete_my_account(user: dict = Depends(get_current_user)):
    """Right-to-erasure: deletes account and detaches reporter identity from past hazard events."""
    if user["role"] == "admin":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Admin operations account cannot be self-deleted.",
        )
    with get_db() as conn:
        conn.execute("UPDATE hazards SET reporter_id = NULL, reporter_tag = 'DELETED' WHERE reporter_id = ?", (user["id"],))
        conn.execute("UPDATE hazard_reports SET user_id = NULL, actor_tag = 'DELETED' WHERE user_id = ?", (user["id"],))
        conn.execute("DELETE FROM users WHERE id = ?", (user["id"],))
    return {"status": "deleted", "message": "Account and personal data erased."}
