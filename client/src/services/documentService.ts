import type {
  ApplyCanvasOpsRequestDTO,
  ApplyCanvasOpsResponseDTO,
  CanvasDocumentDTO,
  CanvasViewport,
  DocumentSnapshotDTO,
} from '@synclayer/shared';
import { apiGet, apiPatch, apiPost } from './api';

const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) || '/api';
export const KEEPALIVE_MAX_BYTES = 60_000;

export interface UpdateDocumentMetaPayload {
  title?: string;
  gridEnabled?: boolean;
  viewport?: CanvasViewport | null;
}

/**
 * Transport seam enabling Phase 6D REST batch persistence to be swapped for
 * SocketSyncTransport in Phase 7 without modifying the canvas engine, history, or queue.
 */
export interface CanvasTransport {
  loadSnapshot(sinceRevision?: number, signal?: AbortSignal): Promise<DocumentSnapshotDTO>;
  sendOps(
    payload: ApplyCanvasOpsRequestDTO,
    signal?: AbortSignal,
  ): Promise<ApplyCanvasOpsResponseDTO>;
  sendOpsKeepalive?(payload: ApplyCanvasOpsRequestDTO): boolean;
  updateDocumentMeta(patch: UpdateDocumentMetaPayload): Promise<CanvasDocumentDTO>;
}

export function fetchDocumentSnapshot(
  workspaceId: string,
  documentId: string,
  sinceRevision?: number,
  signal?: AbortSignal,
): Promise<DocumentSnapshotDTO> {
  const qs =
    sinceRevision !== undefined ? `?sinceRevision=${encodeURIComponent(sinceRevision)}` : '';
  return apiGet<DocumentSnapshotDTO>(
    `/workspaces/${workspaceId}/documents/${documentId}${qs}`,
    signal,
  );
}

export async function updateDocumentMeta(
  workspaceId: string,
  documentId: string,
  patch: UpdateDocumentMetaPayload,
): Promise<CanvasDocumentDTO> {
  const data = await apiPatch<{ document: CanvasDocumentDTO }>(
    `/workspaces/${workspaceId}/documents/${documentId}`,
    patch,
  );
  return data.document;
}

export function applyCanvasOps(
  workspaceId: string,
  documentId: string,
  payload: ApplyCanvasOpsRequestDTO,
): Promise<ApplyCanvasOpsResponseDTO> {
  return apiPost<ApplyCanvasOpsResponseDTO>(
    `/workspaces/${workspaceId}/documents/${documentId}/ops`,
    payload,
  );
}

/**
 * Best-effort flush on pagehide/visibilitychange. Skips silently if payload exceeds
 * the browser's 64 KB keepalive cap so callers keep unsaved confirmation active.
 */
export function applyCanvasOpsKeepalive(
  workspaceId: string,
  documentId: string,
  payload: ApplyCanvasOpsRequestDTO,
): boolean {
  try {
    const body = JSON.stringify(payload);
    if (body.length >= KEEPALIVE_MAX_BYTES) return false;
    void fetch(`${API_BASE_URL}/workspaces/${workspaceId}/documents/${documentId}/ops`, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body,
    });
    return true;
  } catch {
    return false;
  }
}

export function createRestCanvasTransport(
  workspaceId: string,
  documentId: string,
): CanvasTransport {
  return {
    loadSnapshot: (sinceRevision, signal) =>
      fetchDocumentSnapshot(workspaceId, documentId, sinceRevision, signal),
    sendOps: (payload) => applyCanvasOps(workspaceId, documentId, payload),
    sendOpsKeepalive: (payload) => applyCanvasOpsKeepalive(workspaceId, documentId, payload),
    updateDocumentMeta: (patch) => updateDocumentMeta(workspaceId, documentId, patch),
  };
}
