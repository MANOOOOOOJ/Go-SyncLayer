import type { RequestHandler } from 'express';
import type {
  ApiSuccess,
  ApplyCanvasOpsRequestDTO,
  ApplyCanvasOpsResponseDTO,
  CanvasDocumentDTO,
  DocumentSnapshotDTO,
} from '@synclayer/shared';
import {
  applyCanvasOpsBatch,
  getDocumentSnapshot,
  updateDocumentMetadata,
} from '../services/document.service.js';
import { broadcastCanvasSyncRequired } from '../socket/realtimeBus.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

export const getDocumentSnapshotController: RequestHandler = async (req, res) => {
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const docId = req.params.docId;
  if (typeof docId !== 'string') {
    throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Document ID is required.');
  }
  const query = (res.locals.validatedQuery ?? {}) as { sinceRevision?: number };
  const data = await getDocumentSnapshot(
    req.workspace.id,
    docId,
    req.auth?.userId ?? null,
    query.sinceRevision,
  );
  const body: ApiSuccess<DocumentSnapshotDTO> = { ok: true, data };
  res.status(200).json(body);
};

export const updateDocumentController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const docId = req.params.docId;
  if (typeof docId !== 'string') {
    throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Document ID is required.');
  }
  const patch = req.body as { title?: string; gridEnabled?: boolean; viewport?: unknown };
  const document = await updateDocumentMetadata(
    req.workspace.id,
    docId,
    req.auth.userId,
    req.workspace.isArchived,
    req.body,
  );

  // Best-effort metadata signal (revision stays unchanged on title/gridEnabled edits).
  if (patch.title !== undefined || patch.gridEnabled !== undefined) {
    try {
      broadcastCanvasSyncRequired({
        documentId: document.id,
        serverRevision: document.revision,
        reason: 'DOCUMENT_UPDATED',
      });
    } catch (err) {
      logger.error('Failed to broadcast DOCUMENT_UPDATED signal', {
        documentId: document.id,
        message: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  }

  const body: ApiSuccess<{ document: CanvasDocumentDTO }> = { ok: true, data: { document } };
  res.status(200).json(body);
};

export const applyCanvasOpsController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const docId = req.params.docId;
  if (typeof docId !== 'string') {
    throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Document ID is required.');
  }
  const data = await applyCanvasOpsBatch(
    req.workspace.id,
    docId,
    req.auth.userId,
    req.workspace.isArchived,
    req.body as ApplyCanvasOpsRequestDTO,
    { source: 'rest' },
  );
  const body: ApiSuccess<ApplyCanvasOpsResponseDTO> = { ok: true, data };
  res.status(200).json(body);
};
