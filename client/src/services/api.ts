import type { ApiResponse, HealthStatusDTO } from '@synclayer/shared';

const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) || '/api';

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'GET',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
    },
    signal,
  });

  const body = (await response.json()) as ApiResponse<T>;
  if (!response.ok || !body.ok) {
    const message = body.ok ? `Request failed (${response.status})` : body.error.message;
    throw new Error(message);
  }

  return body.data;
}

export function fetchHealthStatus(signal?: AbortSignal): Promise<HealthStatusDTO> {
  return apiGet<HealthStatusDTO>('/health', signal);
}
