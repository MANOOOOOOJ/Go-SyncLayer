import type {
  BoardVersionDetailDTO,
  BoardVersionSummaryDTO,
  BoardVersionsListDTO,
  RestoreBoardVersionResponseDTO,
} from '@synclayer/shared';
import { apiGet, apiPost } from './api';

export function listBoardVersions(
  workspaceId: string,
  documentId: string,
  signal?: AbortSignal,
): Promise<BoardVersionsListDTO> {
  return apiGet<BoardVersionsListDTO>(
    `/workspaces/${workspaceId}/documents/${documentId}/versions`,
    signal,
  );
}

export function getBoardVersionDetail(
  workspaceId: string,
  documentId: string,
  versionId: string,
  signal?: AbortSignal,
): Promise<BoardVersionDetailDTO> {
  return apiGet<BoardVersionDetailDTO>(
    `/workspaces/${workspaceId}/documents/${documentId}/versions/${versionId}`,
    signal,
  );
}

export async function createManualVersion(
  workspaceId: string,
  documentId: string,
  label: string,
): Promise<BoardVersionSummaryDTO> {
  const res = await apiPost<{ version: BoardVersionSummaryDTO }>(
    `/workspaces/${workspaceId}/documents/${documentId}/versions`,
    { label },
  );
  return res.version;
}

export function restoreBoardVersion(
  workspaceId: string,
  documentId: string,
  versionId: string,
  payload: { expectedRevision: number; skipMissingImages?: boolean },
): Promise<RestoreBoardVersionResponseDTO> {
  return apiPost<RestoreBoardVersionResponseDTO>(
    `/workspaces/${workspaceId}/documents/${documentId}/versions/${versionId}/restore`,
    payload,
  );
}
