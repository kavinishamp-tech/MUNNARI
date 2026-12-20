const TOKEN_KEY = 'munnari_access_token';

export function getStoredToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

export class ApiError extends Error {
  constructor(message, status, detail) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

export async function apiFetch(path, options = {}) {
  const token = getStoredToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let res;
  try {
    res = await fetch(path, {
      ...options,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError(
      'Unable to reach MUNNARI backend server. Check network connection or ensure FastAPI is running on port 8000.',
      0,
      'network_error'
    );
  }

  let data = null;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  } else {
    data = await res.text();
  }

  if (!res.ok) {
    const msg =
      (data && typeof data === 'object' && (data.detail || data.message)) ||
      `Request failed with status ${res.status}`;
    throw new ApiError(msg, res.status, data);
  }
  return data;
}

export const api = {
  // Health & config
  health: () => apiFetch('/api/health'),
  publicConfig: () => apiFetch('/api/config/public'),

  // Auth & Privacy
  register: (body) => apiFetch('/api/auth/register', { method: 'POST', body }),
  login: (body) => apiFetch('/api/auth/login', { method: 'POST', body }),
  me: () => apiFetch('/api/auth/me'),
  updatePrivacy: (body) => apiFetch('/api/auth/privacy', { method: 'PATCH', body }),
  deleteAccount: () => apiFetch('/api/auth/account', { method: 'DELETE' }),

  // Hazards
  listHazards: ({ status = 'active', mode = 'all', hazard_type = 'all', min_confidence = 0 } = {}) =>
    apiFetch(
      `/api/hazards?status=${encodeURIComponent(status)}&mode=${encodeURIComponent(mode)}&hazard_type=${encodeURIComponent(hazard_type)}&min_confidence=${min_confidence}`
    ),
  nearbyHazards: ({ lat, lng, radius_m = 3000, mode = 'all' }) =>
    apiFetch(`/api/hazards/nearby?lat=${lat}&lng=${lng}&radius_m=${radius_m}&mode=${mode}`),
  hazardDetail: (id) => apiFetch(`/api/hazards/${id}`),
  myHistory: () => apiFetch('/api/hazards/my-history'),
  reportHazard: (body) => apiFetch('/api/hazards', { method: 'POST', body }),
  confirmHazard: (id, note = '') => apiFetch(`/api/hazards/${id}/confirm`, { method: 'POST', body: { note } }),
  clearHazard: (id, note = '') => apiFetch(`/api/hazards/${id}/clear`, { method: 'POST', body: { note } }),
  resolveHazard: (id, note = '') => apiFetch(`/api/hazards/${id}/resolve`, { method: 'POST', body: { note } }),

  // Driver ephemeral matching & anomaly check
  driverPing: (body) => apiFetch('/api/driver/ping', { method: 'POST', body }),
  evalAnomaly: (body) => apiFetch('/api/driver/anomaly-eval', { method: 'POST', body }),

  // Admin
  adminOverview: (mode = 'all') => apiFetch(`/api/admin/overview?mode=${mode}`),
  adminAnalytics: (mode = 'all') => apiFetch(`/api/admin/analytics?mode=${mode}`),
  adminSystem: () => apiFetch('/api/admin/system'),
  adminUpdateConfig: (body) => apiFetch('/api/admin/config', { method: 'PUT', body }),
  adminSweepExpired: () => apiFetch('/api/admin/sweep-expired', { method: 'POST' }),

  // Simulation
  simSpawnStopped: (body) => apiFetch('/api/simulation/stopped-vehicle', { method: 'POST', body }),
  simApproach: (body) => apiFetch('/api/simulation/approach', { method: 'POST', body }),
  simConfirm: (id, driverLabel = 'SIM-DRIVER-C') =>
    apiFetch(`/api/simulation/hazards/${id}/confirm?driver_label=${encodeURIComponent(driverLabel)}`, { method: 'POST' }),
  simClear: (id, { driverLabel = 'SIM-DRIVER-D', force = false } = {}) =>
    apiFetch(`/api/simulation/hazards/${id}/clear?driver_label=${encodeURIComponent(driverLabel)}&force=${force}`, {
      method: 'POST',
    }),
  simWarningLog: (limit = 30) => apiFetch(`/api/simulation/warning-log?limit=${limit}`),
  simReset: () => apiFetch('/api/simulation/reset', { method: 'DELETE' }),
};
