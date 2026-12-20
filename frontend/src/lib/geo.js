/**
 * Client-side geolocation math, Indian highway presets, and kinematics helpers.
 */
const EARTH_RADIUS_M = 6371000;

export const toRad = (d) => (d * Math.PI) / 180;
export const toDeg = (r) => (r * 180) / Math.PI;

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dphi = toRad(lat2 - lat1);
  const dlam = toRad(lng2 - lng1);
  const a =
    Math.sin(dphi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlam / 2) ** 2;
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function bearingDegrees(lat1, lng1, lat2, lng2) {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dlam = toRad(lng2 - lng1);
  const y = Math.sin(dlam) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dlam);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function offsetLatLng(lat, lng, distanceM, bearingDeg) {
  const angDist = distanceM / EARTH_RADIUS_M;
  const brng = toRad(bearingDeg);
  const phi1 = toRad(lat);
  const lam1 = toRad(lng);

  const phi2 = Math.asin(
    Math.sin(phi1) * Math.cos(angDist) +
      Math.cos(phi1) * Math.sin(angDist) * Math.cos(brng)
  );
  const lam2 =
    lam1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(angDist) * Math.cos(phi1),
      Math.cos(angDist) - Math.sin(phi1) * Math.sin(phi2)
    );

  return { lat: toDeg(phi2), lng: toDeg(lam2) };
}

export function formatDistance(m) {
  if (m === null || m === undefined || Number.isNaN(m)) return '—';
  if (m >= 1000) return `${(m / 1000).toFixed(2)} km`;
  return `${Math.round(m)} m`;
}

export function formatHeading(deg) {
  if (deg === null || deg === undefined || Number.isNaN(deg)) return 'Unknown';
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round(((deg % 360) + 360) % 360 / 45) % 8;
  return `${Math.round(deg)}° ${dirs[idx]}`;
}

export function computeWarningDistanceLocal({
  speedKmh,
  reactionTimeS = 2.0,
  brakingDecelMs2 = 4.5,
  safetyMarginM = 45,
  severity = 'high',
}) {
  const mults = { low: 0.9, medium: 1.0, high: 1.15, critical: 1.3 };
  const v = Math.max(0, speedKmh) / 3.6;
  const reactionM = v * reactionTimeS;
  const brakingM = (v * v) / Math.max(0.5, 2 * brakingDecelMs2);
  const stoppingM = reactionM + brakingM;
  const raw = (stoppingM + safetyMarginM) * (mults[severity] ?? 1.0);
  return {
    reactionM: Math.round(reactionM),
    brakingM: Math.round(brakingM),
    stoppingM: Math.round(stoppingM),
    warningM: Math.round(Math.max(150, Math.min(1200, raw))),
  };
}

export const INDIAN_CORRIDOR_PRESETS = [
  {
    id: 'nh48_chennai',
    label: 'NH-48 Chennai–Bengaluru (Sriperumbudur)',
    lat: 12.9675,
    lng: 79.9419,
    headingDeg: 265,
    roadName: 'NH-48 Chennai–Bengaluru Hwy (Simulated)',
  },
  {
    id: 'mumbai_pune',
    label: 'Mumbai–Pune Expressway (Lonavala)',
    lat: 18.7537,
    lng: 73.4068,
    headingDeg: 118,
    roadName: 'Mumbai–Pune Expressway (Simulated)',
  },
  {
    id: 'nh44_bengaluru',
    label: 'NH-44 Bengaluru Elevated (Hosur Rd)',
    lat: 12.8452,
    lng: 77.6602,
    headingDeg: 155,
    roadName: 'NH-44 Electronic City Elevated (Simulated)',
  },
  {
    id: 'nh48_gurugram',
    label: 'NH-48 Delhi–Gurugram Expressway',
    lat: 28.4595,
    lng: 77.0266,
    headingDeg: 220,
    roadName: 'NH-48 Delhi–Gurugram Hwy (Simulated)',
  },
];

export const HAZARD_TYPE_LABELS = {
  stopped_vehicle: 'Stopped Vehicle',
  breakdown: 'Vehicle Breakdown',
  accident: 'Accident / Collision',
  obstacle: 'Road Obstacle',
  slow_traffic: 'Sudden Congestion',
};
