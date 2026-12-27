import axios from 'axios';

const DEFAULT_PROD_BACKEND_ORIGIN = 'https://shri-trimurti-fitness-club-p9fx.onrender.com';

function isLocalHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.endsWith('.local') ||
    /^192\.168\.\d+\.\d+$/.test(hostname) ||
    /^10\.\d+\.\d+\.\d+$/.test(hostname) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(hostname)
  );
}

function isLocalUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url);
}

function normalizeApiUrl(url: string): string {
  if (url.startsWith('/')) {
    return url.replace(/\/+$/, '') || '/api';
  }
  return url.endsWith('/api') ? url : `${url.replace(/\/+$/, '')}/api`;
}

/**
 * Resolve the REST API base URL.
 * Uses same-origin `/api` in production (proxied via vercel.json) and in local dev
 * when targeting localhost (proxied via Vite), avoiding cross-origin and LAN localhost bugs.
 */
export function resolveApiBaseUrl(): string {
  const envApiUrl = (import.meta.env.VITE_API_BASE_URL || '').trim();

  if (typeof window === 'undefined') {
    return envApiUrl ? normalizeApiUrl(envApiUrl) : '/api';
  }

  const isLocalHost = isLocalHostname(window.location.hostname);
  if (!isLocalHost) {
    return '/api';
  }

  if (envApiUrl && !isLocalUrl(envApiUrl)) {
    return normalizeApiUrl(envApiUrl);
  }

  return '/api';
}

/**
 * Resolve the Socket.IO server origin.
 * Connects directly to the backend origin in production (since Vercel rewrites do not proxy WebSockets)
 * and uses the current origin in local dev/preview (proxied via Vite `/socket.io`).
 */
export function resolveSocketUrl(): string {
  const explicitSocket = (
    import.meta.env.VITE_SOCKET_URL ||
    import.meta.env.VITE_API_URL ||
    ''
  ).trim();
  if (explicitSocket && /^https?:\/\//i.test(explicitSocket)) {
    return explicitSocket.replace(/\/api\/?$/, '');
  }

  const envApiUrl = (import.meta.env.VITE_API_BASE_URL || '').trim();

  if (typeof window === 'undefined') {
    return envApiUrl && /^https?:\/\//i.test(envApiUrl) && !isLocalUrl(envApiUrl)
      ? envApiUrl.replace(/\/api\/?$/, '')
      : DEFAULT_PROD_BACKEND_ORIGIN;
  }

  if (!isLocalHostname(window.location.hostname)) {
    if (envApiUrl && /^https?:\/\//i.test(envApiUrl) && !isLocalUrl(envApiUrl)) {
      return envApiUrl.replace(/\/api\/?$/, '');
    }
    return DEFAULT_PROD_BACKEND_ORIGIN;
  }

  if (envApiUrl && /^https?:\/\//i.test(envApiUrl) && !isLocalUrl(envApiUrl)) {
    return envApiUrl.replace(/\/api\/?$/, '');
  }

  return window.location.origin;
}

const baseURL = resolveApiBaseUrl();

const api = axios.create({
  baseURL,
});

// Request interceptor to attach the JWT token
api.interceptors.request.use(
  (config: any) => {
    const token = localStorage.getItem('adminToken');
    if (token) {
      if (!config.headers) {
        config.headers = {};
      }
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor for sliding session auto-renewal and error handling
api.interceptors.response.use(
  (response) => {
    // Sliding Session Auto-Renewal: Update token if backend issued a fresh one
    const refreshedToken = response.headers?.['x-refresh-token'];
    if (refreshedToken) {
      localStorage.setItem('adminToken', refreshedToken);
      localStorage.setItem('adminLastActive', Date.now().toString());
    }
    return response;
  },
  (error) => {
    if (error.response && error.response.status === 401) {
      if (
        typeof window !== 'undefined' &&
        window.location.pathname.startsWith('/admin') &&
        !window.location.pathname.includes('/login')
      ) {
        localStorage.removeItem('adminToken');
        localStorage.removeItem('adminLastActive');
        window.location.href = '/admin/login?expired=true';
      }
    }
    return Promise.reject(error);
  }
);

export default api;
