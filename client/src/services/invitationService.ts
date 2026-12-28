import type {
  InvitationCreatedDTO,
  InvitationDTO,
  InvitationPreviewDTO,
  InvitationRole,
  WorkspaceRole,
} from '@synclayer/shared';
import { apiDelete, apiGet, apiPost } from './api';

export interface CreateInvitationInput {
  inviteeEmail?: string;
  role: InvitationRole;
  maxUses?: number;
  expiresInHours?: number;
}

export async function fetchWorkspaceInvitations(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<InvitationDTO[]> {
  const data = await apiGet<{ invitations: InvitationDTO[] }>(
    `/workspaces/${workspaceId}/invitations`,
    signal,
  );
  return data.invitations;
}

export function createWorkspaceInvitation(
  workspaceId: string,
  input: CreateInvitationInput,
): Promise<InvitationCreatedDTO> {
  return apiPost<InvitationCreatedDTO>(`/workspaces/${workspaceId}/invitations`, input);
}

export async function revokeWorkspaceInvitation(
  workspaceId: string,
  inviteId: string,
): Promise<void> {
  await apiDelete<{ revoked: true }>(`/workspaces/${workspaceId}/invitations/${inviteId}`);
}

/**
 * Always sends the invitation token in the JSON request body (never in URL paths or query strings).
 */
export async function previewInvitation(token: string): Promise<InvitationPreviewDTO> {
  const data = await apiPost<{ preview: InvitationPreviewDTO }>(
    '/invitations/preview',
    { token },
    true,
  );
  return data.preview;
}

export function acceptInvitation(
  token: string,
): Promise<{ workspaceId: string; role: WorkspaceRole; alreadyMember: boolean }> {
  return apiPost<{ workspaceId: string; role: WorkspaceRole; alreadyMember: boolean }>(
    '/invitations/accept',
    { token },
  );
}
