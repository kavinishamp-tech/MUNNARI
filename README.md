# MUNNARI — AI-Powered Early Warning System for Stopped Vehicles on Indian Roads

Software-only, privacy-first road safety platform built with **React + Vite + Tailwind CSS + Leaflet/OpenStreetMap** on the frontend and **FastAPI + SQLite + WebSockets** on the backend. Uses only standard smartphone capabilities (Browser Geolocation API, DeviceMotion API, Web Speech API) with zero external hardware or IoT devices.

## Key Features

- **Driver Application**: Account registration/login with explicit consent, Start/End Journey controls, Location Permission management, on-device stopped-vehicle & hard-braking anomaly detection, one-tap manual hazard reporting, live Leaflet/OpenStreetMap map, voice warnings (Web Speech API), hazard history (events only — no journey tracks), and granular Privacy Settings (including right-to-erasure account deletion).
- **Hazard Intelligence Engine**: Haversine distance & initial bearing, direction-aware carriageway matching (suppresses behind-driver & opposite-lane non-critical hazards), dynamic speed-based stopping/warning distance calculation, duplicate hazard spatial/heading merging, explainable multi-factor confidence scoring with decay, and automatic TTL expiry.
- **Admin Operations Dashboard**: Real-time interactive hazard map with cluster overlays, active/cleared/resolved/expired hazard tables, confidence score breakdown inspector, audit report feed, analytics & geographic distribution, live configurable intelligence thresholds, and SQLite/WebSocket system monitoring.
- **Simulation Mode (Strictly Isolated)**: Unmistakably labelled demonstration environment with Indian highway corridor presets (NH-48, Mumbai–Pune Expressway, NH-44). Run a full 2-driver end-to-end demo where Driver A spawns a stopped vehicle, Driver B approaches and receives live visual + voice warnings, Witness C corroborates (+confidence), and Driver D clears it. Simulation data is strictly tagged `is_simulation = true` and never mixed with real-world reports.

## Privacy Guarantees

- **No complete journey histories are stored.** `POST /api/driver/ping` evaluates approaching hazards strictly in memory and returns `location_stored: false`.
- **On-device motion processing.** Rolling GPS speed and `DeviceMotion` acceleration samples remain in browser RAM.
- **Pseudonymous public feeds.** Public/driver hazard endpoints strip `reporter_id`, `email`, and personal names.
- **No fake real-world hazards.** A fresh database contains zero real-world hazards.

## Quick Start

### 1. Start the Backend (FastAPI + SQLite + WebSockets)

```powershell
cd e:\Projects\Roadsafety\backend
python run.py
```

API docs will be available at `http://localhost:8000/docs`.

- **Default Operations Admin Login**: `admin@munnari.in` / `MunnariAdmin@2027`

### 2. Start the Frontend (React + Vite + Tailwind)

```powershell
cd e:\Projects\Roadsafety\frontend
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api` and `/ws` directly to `http://127.0.0.1:8000`.

## Running Automated Tests

```powershell
cd e:\Projects\Roadsafety\backend
pytest -v
```
