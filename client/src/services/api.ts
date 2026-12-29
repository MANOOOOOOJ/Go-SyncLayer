import type { ApiResponse, HealthStatusDTO } from '@synclayer/shared';

const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) || '/api';

const NO_REFRESH_PATHS = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
  '/auth/change-password',
]);

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let inFlightRefresh: Promise<boolean> | null = null;
let onSessionExpired: (() => void) | null = null;

export function setSessionExpiredHandler(handler: (() => void) | null): void {
  onSessionExpired = handler;
}

export async function runSingleFlightRefresh(): Promise<boolean> {
  if (!inFlightRefresh) {
    inFlightRefresh = (async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { Accept: 'application/json' },
        });
        return res.ok;
      } catch {
        return false;
      } finally {
        inFlightRefresh = null;
      }
    })();
  }
  return inFlightRefresh;
}

interface RequestOptions {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  skipRefresh?: boolean;
}

async function apiRequest<T>(path: string, options: RequestOptions, retried = false): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: options.method,
    credentials: 'include',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    signal: options.signal,
  });

  if (
    response.status === 401 &&
    !retried &&
    !options.skipRefresh &&
    !NO_REFRESH_PATHS.has(path)
  ) {
    const refreshed = await runSingleFlightRefresh();
    if (refreshed) {
      return apiRequest<T>(path, options, true);
    }
    onSessionExpired?.();
  }

  let body: ApiResponse<T> | null = null;
  try {
    body = (await response.json()) as ApiResponse<T>;
  } catch {
    body = null;
  }

  if (!response.ok || !body || !body.ok) {
    const code = body && !body.ok ? body.error.code : 'REQUEST_FAILED';
    const message =
      body && !body.ok ? body.error.message : `Request failed (${response.status})`;
    const details = body && !body.ok ? body.error.details : undefined;
    throw new ApiClientError(response.status, code, message, details);
  }

  return body.data;
}

export function apiGet<T>(path: string, signal?: AbortSignal, skipRefresh = false): Promise<T> {
  return apiRequest<T>(path, { method: 'GET', signal, skipRefresh });
}

export function apiPost<T>(path: string, body?: unknown, skipRefresh = false): Promise<T> {
  return apiRequest<T>(path, { method: 'POST', body, skipRefresh });
}

export function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return apiRequest<T>(path, { method: 'PATCH', body });
}

export function apiDelete<T>(path: string): Promise<T> {
  return apiRequest<T>(path, { method: 'DELETE' });
}

export function fetchHealthStatus(signal?: AbortSignal): Promise<HealthStatusDTO> {
  return apiGet<HealthStatusDTO>('/health', signal, true);
}
