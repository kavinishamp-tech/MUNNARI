import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { formatDistance, formatHeading, HAZARD_TYPE_LABELS } from '../lib/geo';

function createHazardIcon(hazard) {
  const isSim = Boolean(hazard.is_simulation);
  const isActive = hazard.status === 'active';
  const colorMap = {
    critical: '#FF3B30',
    high: '#F97316',
    medium: '#FFB020',
    low: '#38BDF8',
  };
  const baseColor = !isActive ? '#64748B' : isSim ? '#A78BFA' : colorMap[hazard.severity] || '#FFB020';
  const ringClass = isActive ? 'hazard-pulse-ring' : '';
  const headingArrow =
    hazard.heading_deg !== null && hazard.heading_deg !== undefined
      ? `<div style="position:absolute;top:-7px;left:50%;transform:translateX(-50%) rotate(${hazard.heading_deg}deg);transform-origin:50% 19px;width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:8px solid ${baseColor};"></div>`
      : '';

  return L.divIcon({
    className: 'munnari-hazard-icon',
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
    html: `
      <div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
        <span class="${ringClass}" style="position:absolute;inset:0;border-radius:9999px;background:${baseColor};opacity:0.35;"></span>
        ${headingArrow}
        <span style="position:relative;width:18px;height:18px;border-radius:9999px;background:${baseColor};border:2.5px solid #050A14;box-shadow:0 0 10px ${baseColor};display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:900;color:#050A14;">
          ${isSim ? 'S' : '!'}
        </span>
      </div>
    `,
  });
}

function createDriverIcon(headingDeg, color = '#22D3EE', label = '') {
  const rot = headingDeg ?? 0;
  return L.divIcon({
    className: 'munnari-driver-icon',
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -16],
    html: `
      <div style="position:relative;width:32px;height:32px;display:flex;align-items:center;justify-content:center;">
        <div style="transform:rotate(${rot}deg);width:26px;height:26px;display:flex;align-items:center;justify-content:center;">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none">
            <path d="M12 2L20 20L12 16L4 20L12 2Z" fill="${color}" stroke="#050A14" stroke-width="2" />
          </svg>
        </div>
        ${label ? `<span style="position:absolute;top:30px;white-space:nowrap;background:#050A14;color:${color};border:1px solid ${color};border-radius:6px;padding:1px 5px;font-size:9px;font-weight:800;">${label}</span>` : ''}
      </div>
    `,
  });
}

export function HazardMap({
  hazards = [],
  center = [12.9675, 79.9419],
  zoom = 12,
  heightClass = 'h-[420px]',
  driverPosition = null,
  secondaryVehicles = [],
  warningRadiusM = null,
  geoClusters = [],
  onMapClick = null,
  onSelectHazard = null,
  autoFit = false,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const layersRef = useRef(null);
  const hasFittedRef = useRef(false);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center,
      zoom,
      zoomControl: true,
      preferCanvas: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
      className: 'munnari-dark-tiles',
    }).addTo(map);

    layersRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    setTimeout(() => map.invalidateSize(), 150);

    return () => {
      map.remove();
      mapRef.current = null;
      layersRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !onMapClick) return;
    const handler = (e) => onMapClick({ lat: e.latlng.lat, lng: e.latlng.lng });
    map.on('click', handler);
    return () => map.off('click', handler);
  }, [onMapClick]);

  // Smooth pan when center explicitly changes (only when not autoFit)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !center || autoFit) return;
    const cur = map.getCenter();
    const dist = map.distance(cur, L.latLng(center[0], center[1]));
    if (dist > 8000) {
      map.setView(center, zoom);
    }
  }, [center?.[0], center?.[1], zoom, autoFit]);

  useEffect(() => {
    const map = mapRef.current;
    const group = layersRef.current;
    if (!map || !group) return;

    group.clearLayers();
    const boundsPoints = [];

    // Optional geo distribution circles (Admin analytics)
    geoClusters.forEach((cell) => {
      const r = Math.min(2400, 400 + cell.count * 260);
      L.circle([cell.lat, cell.lng], {
        radius: r,
        color: '#FFB020',
        weight: 1.5,
        fillColor: '#FFB020',
        fillOpacity: 0.14,
      })
        .bindPopup(
          `<div style="font-size:12px;">
            <strong style="color:#FFB020;">Hotspot Cluster</strong><br/>
            Road: ${cell.sample_road}<br/>
            Total: <b>${cell.count}</b> (${cell.active} active)<br/>
            Avg Confidence: <b>${Math.round(cell.avg_confidence * 100)}%</b>
          </div>`
        )
        .addTo(group);
      boundsPoints.push([cell.lat, cell.lng]);
    });

    // Hazards
    hazards.forEach((h) => {
      if (h.lat === undefined || h.lng === undefined) return;
      boundsPoints.push([h.lat, h.lng]);

      const marker = L.marker([h.lat, h.lng], { icon: createHazardIcon(h) });
      const tag = h.is_simulation
        ? '<span style="background:#5b21b6;color:#ede9fe;padding:1px 6px;border-radius:99px;font-size:9px;font-weight:800;">SIMULATION</span>'
        : '<span style="background:#065f46;color:#d1fae5;padding:1px 6px;border-radius:99px;font-size:9px;font-weight:800;">REAL REPORT</span>';

      marker.bindPopup(`
        <div style="min-width:190px;font-size:12px;line-height:1.45;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
            <strong style="color:#f8fafc;">#${h.id} ${HAZARD_TYPE_LABELS[h.hazard_type] || h.hazard_type}</strong>
          </div>
          <div style="margin-bottom:6px;">${tag} <span style="margin-left:4px;font-size:10px;color:#fbbf24;font-weight:700;text-transform:uppercase;">${h.severity}</span></div>
          <div style="color:#cbd5e1;">${h.road_name || 'Road segment'}</div>
          <div style="margin-top:4px;font-size:11px;color:#94a3b8;">
            Confidence: <b style="color:#e2e8f0;">${Math.round((h.confidence || 0) * 100)}%</b> · Corroborations: <b>${h.corroborations}</b><br/>
            Heading: ${formatHeading(h.heading_deg)} · Status: <b style="text-transform:uppercase;">${h.status}</b>
            ${h.distance_m !== undefined ? `<br/>Distance: <b>${formatDistance(h.distance_m)}</b>` : ''}
          </div>
        </div>
      `);

      marker.on('click', () => onSelectHazard?.(h));
      marker.addTo(group);
    });

    // Primary driver position + warning radius ring
    if (driverPosition && driverPosition.lat !== null && driverPosition.lng !== null) {
      boundsPoints.push([driverPosition.lat, driverPosition.lng]);
      if (warningRadiusM) {
        L.circle([driverPosition.lat, driverPosition.lng], {
          radius: warningRadiusM,
          color: '#22D3EE',
          weight: 1.5,
          dashArray: '6 6',
          fillColor: '#22D3EE',
          fillOpacity: 0.08,
        }).addTo(group);
      }
      L.marker([driverPosition.lat, driverPosition.lng], {
        icon: createDriverIcon(driverPosition.headingDeg, driverPosition.color || '#22D3EE', driverPosition.label || 'YOU'),
        zIndexOffset: 1000,
      }).addTo(group);
    }

    // Secondary simulated vehicles
    secondaryVehicles.forEach((v) => {
      if (v.lat === null || v.lng === null) return;
      boundsPoints.push([v.lat, v.lng]);
      if (v.warningRadiusM) {
        L.circle([v.lat, v.lng], {
          radius: v.warningRadiusM,
          color: v.color || '#F59E0B',
          weight: 1.5,
          dashArray: '5 5',
          fillColor: v.color || '#F59E0B',
          fillOpacity: 0.08,
        }).addTo(group);
      }
      L.marker([v.lat, v.lng], {
        icon: createDriverIcon(v.headingDeg, v.color || '#F59E0B', v.label || 'SIM'),
        zIndexOffset: 900,
      }).addTo(group);
    });

    if (autoFit && boundsPoints.length > 0 && !hasFittedRef.current) {
      hasFittedRef.current = true;
      const bounds = L.latLngBounds(boundsPoints);
      map.fitBounds(bounds.pad(0.28), { maxZoom: 15 });
    }
  }, [hazards, driverPosition, secondaryVehicles, warningRadiusM, geoClusters, autoFit, onSelectHazard]);

  return (
    <div className={`relative w-full overflow-hidden rounded-2xl border border-navy-700 ${heightClass}`}>
      <div ref={containerRef} className="h-full w-full z-0" />
      <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-[400] flex flex-wrap items-center gap-2 rounded-lg border border-navy-700/80 bg-navy-950/90 px-2.5 py-1.5 text-[10px] font-semibold text-slate-300 backdrop-blur">
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-red-500" /> Critical</span>
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-orange-500" /> High</span>
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-amber-400" /> Medium</span>
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-violet-400" /> Simulation</span>
        <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-cyan-400" /> Driver</span>
      </div>
    </div>
  );
}
