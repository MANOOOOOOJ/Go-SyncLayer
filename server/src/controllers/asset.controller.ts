import type { Request, RequestHandler } from 'express';
import type { ApiSuccess, WorkspaceAssetDTO } from '@synclayer/shared';
import {
  deleteWorkspaceAsset,
  getWorkspaceAssetStream,
  requireConfiguredStorage,
  uploadWorkspaceAsset,
} from '../services/asset.service.js';
import { AppError } from '../utils/AppError.js';
import { formatSafeContentDisposition } from '../utils/imageValidation.js';

function getAssetId(req: Request): string {
  const assetId = req.params.assetId;
  if (typeof assetId !== 'string') {
    throw new AppError(400, 'INVALID_ASSET_ID', 'Asset ID is required.');
  }
  return assetId;
}

export const ensureStorageConfiguredMiddleware: RequestHandler = (_req, _res, next) => {
  try {
    requireConfiguredStorage();
    next();
  } catch (err) {
    next(err);
  }
};

export const uploadWorkspaceAssetController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  if (!req.file) {
    throw new AppError(400, 'MISSING_FILE', 'Please attach an image file in the "file" field.');
  }

  const asset = await uploadWorkspaceAsset(
    req.workspace.id,
    req.auth.userId,
    req.workspace.isArchived,
    req.file,
  );
  const body: ApiSuccess<{ asset: WorkspaceAssetDTO }> = { ok: true, data: { asset } };
  res.status(201).json(body);
};

export const getWorkspaceAssetController: RequestHandler = async (req, res) => {
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const assetId = getAssetId(req);

  const { asset, stream } = await getWorkspaceAssetStream(req.workspace.id, assetId);

  // Override default helmet `CORP: same-origin` strictly on the authenticated asset GET route
  // so cross-origin allowed frontends can fetch images while RBAC + private caching apply.
  res.setHeader('Content-Type', asset.mimeType);
  res.setHeader('Content-Disposition', formatSafeContentDisposition(asset.originalName));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('Vary', 'Origin, Cookie');
  if (stream.contentLength !== undefined) {
    res.setHeader('Content-Length', String(stream.contentLength));
  }
  if (stream.etag) {
    res.setHeader('ETag', stream.etag);
  }

  const body = stream.body;
  if (Buffer.isBuffer(body)) {
    res.status(200).send(body);
    return;
  }
  if (body && typeof (body as NodeJS.ReadableStream).pipe === 'function') {
    (body as NodeJS.ReadableStream).pipe(res);
    return;
  }
  if (body && typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    res.status(200).send(Buffer.concat(chunks));
    return;
  }

  throw new AppError(502, 'STORAGE_READ_FAILED', 'Unable to read stored image stream.');
};

export const deleteWorkspaceAssetController: RequestHandler = async (req, res) => {
  if (!req.auth) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  if (!req.workspace) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
  const assetId = getAssetId(req);

  const data = await deleteWorkspaceAsset(
    req.workspace.id,
    assetId,
    req.workspace.isArchived,
  );
  const body: ApiSuccess<{ deletedId: string }> = { ok: true, data };
  res.status(200).json(body);
};
