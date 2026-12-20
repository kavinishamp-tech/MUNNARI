"""MUNNARI FastAPI application entrypoint."""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from app import __version__
from app.config import CORS_ORIGINS, DEFAULT_INTELLIGENCE_CONFIG
from app.database import get_intelligence_config, init_db, utc_now_iso
from app.routes import admin, auth, driver, hazards, simulation
from app.service import sweep_expired_hazards
from app.ws_manager import ws_manager


async def _expiry_worker() -> None:
    while True:
        interval = int(DEFAULT_INTELLIGENCE_CONFIG.get("expiry_sweep_seconds", 30))
        try:
            await asyncio.sleep(interval)
            await sweep_expired_hazards()
        except asyncio.CancelledError:
            break
        except Exception:
            await asyncio.sleep(5)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    task = asyncio.create_task(_expiry_worker())
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


app = FastAPI(
    title="MUNNARI API",
    description="AI-Powered Early Warning System for Stopped Vehicles on Indian Roads (Software-Only).",
    version=__version__,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(hazards.router)
app.include_router(driver.router)
app.include_router(admin.router)
app.include_router(simulation.router)


@app.get("/api/health")
def health_check():
    return {
        "service": "munnari-api",
        "version": __version__,
        "status": "ok",
        "timestamp": utc_now_iso(),
        "ws_connections": ws_manager.active_count,
    }


@app.get("/api/config/public")
def public_config():
    """Public kinematics assumptions so client matches server calculations identically."""
    cfg = get_intelligence_config()
    return {
        "reaction_time_s": cfg["reaction_time_s"],
        "braking_decel_ms2": cfg["braking_decel_ms2"],
        "safety_margin_m": cfg["safety_margin_m"],
        "min_warning_distance_m": cfg["min_warning_distance_m"],
        "max_warning_distance_m": cfg["max_warning_distance_m"],
        "forward_cone_deg": cfg["forward_cone_deg"],
        "stationary_speed_kmh": cfg["stationary_speed_kmh"],
        "stationary_duration_s": cfg["stationary_duration_s"],
        "clearance_votes_to_resolve": cfg["clearance_votes_to_resolve"],
    }


@app.websocket("/ws/live")
async def websocket_live(ws: WebSocket):
    await ws_manager.connect(ws)
    try:
        await ws.send_json({"type": "connected", "payload": {"timestamp": utc_now_iso(), "service": "munnari"}})
        while True:
            # Keep alive; ignore or pong client pings
            msg = await ws.receive_text()
            if msg == "ping":
                await ws.send_json({"type": "pong", "payload": {"timestamp": utc_now_iso()}})
    except WebSocketDisconnect:
        await ws_manager.disconnect(ws)
    except Exception:
        await ws_manager.disconnect(ws)
