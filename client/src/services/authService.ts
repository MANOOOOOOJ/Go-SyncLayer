import type { SessionDTO, UserDTO } from '@synclayer/shared';
import { apiGet, apiPatch, apiPost } from './api';

export interface RegisterPayload {
  name: string;
  email: string;
  password: string;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface UpdateProfilePayload {
  name?: string;
  bio?: string | null;
  jobTitle?: string | null;
  avatarUrl?: string | null;
}

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
}

export async function registerAccount(payload: RegisterPayload): Promise<UserDTO> {
  const data = await apiPost<{ user: UserDTO }>('/auth/register', payload, true);
  return data.user;
}

export async function loginAccount(payload: LoginPayload): Promise<UserDTO> {
  const data = await apiPost<{ user: UserDTO }>('/auth/login', payload, true);
  return data.user;
}

export async function logoutAccount(): Promise<void> {
  await apiPost<{ loggedOut: true }>('/auth/logout', undefined, true);
}

export async function logoutAllSessions(): Promise<{ revokedSessions: number }> {
  return apiPost<{ revokedSessions: number }>('/auth/logout-all');
}

export async function fetchCurrentUser(signal?: AbortSignal): Promise<UserDTO> {
  const data = await apiGet<{ user: UserDTO }>('/auth/me', signal);
  return data.user;
}

export async function updateCurrentUserProfile(payload: UpdateProfilePayload): Promise<UserDTO> {
  const data = await apiPatch<{ user: UserDTO }>('/auth/me', payload);
  return data.user;
}

export async function changeAccountPassword(payload: ChangePasswordPayload): Promise<void> {
  await apiPost<{ passwordChanged: true; reauthRequired: true }>(
    '/auth/change-password',
    payload,
    true,
  );
}

export async function fetchActiveSessions(signal?: AbortSignal): Promise<SessionDTO[]> {
  const data = await apiGet<{ sessions: SessionDTO[] }>('/auth/sessions', signal);
  return data.sessions;
}
