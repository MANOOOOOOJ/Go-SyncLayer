import type {
  PaginatedResponse,
  WorkspaceCoverKey,
  WorkspaceDetailDTO,
  WorkspaceMemberDTO,
  WorkspaceRole,
  WorkspaceSummaryDTO,
  WorkspaceVisibility,
} from '@synclayer/shared';
import { apiDelete, apiGet, apiPatch, apiPost } from './api';

export interface ListWorkspacesParams {
  q?: string;
  visibility?: WorkspaceVisibility;
  archived?: boolean;
  sort?: 'updated' | 'created' | 'name';
  page?: number;
  limit?: number;
}

export interface ExploreWorkspacesParams {
  q?: string;
  templateKey?: string;
  sort?: 'updated' | 'members' | 'newest';
  page?: number;
  limit?: number;
}

export interface CreateWorkspaceInput {
  name: string;
  description?: string;
  coverKey: WorkspaceCoverKey;
  visibility: WorkspaceVisibility;
  templateKey?: string;
}

export interface UpdateWorkspaceInput {
  name?: string;
  description?: string | null;
  coverKey?: WorkspaceCoverKey;
  visibility?: WorkspaceVisibility;
  isArchived?: boolean;
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      sp.set(k, String(v));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export function fetchWorkspaces(
  params: ListWorkspacesParams = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<WorkspaceSummaryDTO>> {
  const qs = buildQuery({
    q: params.q,
    visibility: params.visibility,
    archived: params.archived !== undefined ? String(params.archived) : undefined,
    sort: params.sort,
    page: params.page,
    limit: params.limit,
  });
  return apiGet<PaginatedResponse<WorkspaceSummaryDTO>>(`/workspaces${qs}`, signal);
}

export function fetchExploreWorkspaces(
  params: ExploreWorkspacesParams = {},
  signal?: AbortSignal,
): Promise<PaginatedResponse<WorkspaceSummaryDTO>> {
  const qs = buildQuery({
    q: params.q,
    templateKey: params.templateKey,
    sort: params.sort,
    page: params.page,
    limit: params.limit,
  });
  return apiGet<PaginatedResponse<WorkspaceSummaryDTO>>(`/explore${qs}`, signal, true);
}

export async function fetchWorkspaceDetail(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<WorkspaceDetailDTO> {
  const data = await apiGet<{ workspace: WorkspaceDetailDTO }>(`/workspaces/${workspaceId}`, signal);
  return data.workspace;
}

export async function createWorkspace(input: CreateWorkspaceInput): Promise<WorkspaceDetailDTO> {
  const data = await apiPost<{ workspace: WorkspaceDetailDTO }>('/workspaces', input);
  return data.workspace;
}

export async function updateWorkspace(
  workspaceId: string,
  input: UpdateWorkspaceInput,
): Promise<WorkspaceDetailDTO> {
  const data = await apiPatch<{ workspace: WorkspaceDetailDTO }>(`/workspaces/${workspaceId}`, input);
  return data.workspace;
}

export async function deleteWorkspace(workspaceId: string): Promise<void> {
  await apiDelete<{ deleted: true }>(`/workspaces/${workspaceId}`);
}

export async function transferWorkspaceOwnership(
  workspaceId: string,
  newOwnerUserId: string,
): Promise<WorkspaceDetailDTO> {
  const data = await apiPost<{ workspace: WorkspaceDetailDTO }>(
    `/workspaces/${workspaceId}/transfer-ownership`,
    { newOwnerUserId },
  );
  return data.workspace;
}

export async function fetchWorkspaceMembers(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<WorkspaceMemberDTO[]> {
  const data = await apiGet<{ members: WorkspaceMemberDTO[] }>(
    `/workspaces/${workspaceId}/members`,
    signal,
  );
  return data.members;
}

export async function updateWorkspaceMemberRole(
  workspaceId: string,
  userId: string,
  role: Exclude<WorkspaceRole, 'OWNER'>,
): Promise<WorkspaceMemberDTO> {
  const data = await apiPatch<{ member: WorkspaceMemberDTO }>(
    `/workspaces/${workspaceId}/members/${userId}`,
    { role },
  );
  return data.member;
}

export async function removeWorkspaceMember(workspaceId: string, userId: string): Promise<void> {
  await apiDelete<{ removed: true }>(`/workspaces/${workspaceId}/members/${userId}`);
}

export async function leaveWorkspace(workspaceId: string): Promise<void> {
  await apiPost<{ left: true }>(`/workspaces/${workspaceId}/leave`);
}
