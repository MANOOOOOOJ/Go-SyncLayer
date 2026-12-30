import type {
  ApiSuccess,
  BoardVersionDetailDTO,
  BoardVersionSummaryDTO,
  BoardVersionsListDTO,
  RestoreBoardVersionResponseDTO,
} from '@synclayer/shared';
import type { Request, RequestHandler } from 'express';
import {
  createManualVersion,
  getBoardVersionDetail,
  listBoardVersions,
  restoreBoardVersion,
} from '../services/version.service.js';
import { broadcastCanvasSyncRequired } from '../socket/realtimeBus.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

function getIds(req: Request): { workspaceId: string; docId: string } {
  const workspaceId = req.params.id;
  const docId = req.params.docId;
  if (typeof workspaceId !== 'string' || typeof docId !== 'string') {
    throw new AppError(400, 'INVALID_PARAMS', 'Workspace ID and document ID are required.');
  }
  return { workspaceId, docId };
}

function getVersionId(req: Request): string {
  const versionId = req.params.versionId;
  if (typeof versionId !== 'string') {
    throw new AppError(400, 'INVALID_PARAMS', 'Version ID is required.');
  }
  return versionId;
}

export const listBoardVersionsController: RequestHandler = async (req, res) => {
  const { workspaceId, docId } = getIds(req);
  const data = await listBoardVersions(workspaceId, docId);
  res.json({ ok: true, data } satisfies ApiSuccess<BoardVersionsListDTO>);
};

export const getBoardVersionDetailController: RequestHandler = async (req, res) => {
  const { workspaceId, docId } = getIds(req);
  const versionId = getVersionId(req);
  const data = await getBoardVersionDetail(workspaceId, docId, versionId);
  res.json({ ok: true, data } satisfies ApiSuccess<BoardVersionDetailDTO>);
};

export const createManualVersionController: RequestHandler = async (req, res) => {
  if (!req.auth || !req.workspace) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required.');
  }
  const { workspaceId, docId } = getIds(req);
  const version = await createManualVersion(
    workspaceId,
    docId,
    req.auth.userId,
    req.workspace.isArchived,
    req.body.label,
  );
  res.status(201).json({ ok: true, data: { version } } satisfies ApiSuccess<{
    version: BoardVersionSummaryDTO;
  }>);
};

export const restoreBoardVersionController: RequestHandler = async (req, res) => {
  if (!req.auth || !req.workspace) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required.');
  }
  const { workspaceId, docId } = getIds(req);
  const versionId = getVersionId(req);
  const data = await restoreBoardVersion(
    workspaceId,
    docId,
    versionId,
    req.auth.userId,
    req.workspace.isArchived,
    req.body,
  );

  // Best-effort post-commit notification so collaborators perform full restore reconciliation.
  if (!data.noOp) {
    try {
      broadcastCanvasSyncRequired({
        documentId: data.document.id,
        serverRevision: data.document.revision,
        reason: 'VERSION_RESTORED',
      });
    } catch (err) {
      logger.error('Failed to broadcast VERSION_RESTORED signal', {
        documentId: data.document.id,
        message: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  }

  res.json({ ok: true, data } satisfies ApiSuccess<RestoreBoardVersionResponseDTO>);
};
