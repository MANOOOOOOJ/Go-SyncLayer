import { Router } from 'express';
import { IMAGE_LIMITS, assetParamSchema, uuidParamSchema } from '@synclayer/shared';
import multer from 'multer';
import { env } from '../config/env.js';
import {
  deleteWorkspaceAssetController,
  ensureStorageConfiguredMiddleware,
  getWorkspaceAssetController,
  uploadWorkspaceAssetController,
} from '../controllers/asset.controller.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import { assetDownloadRateLimiter, assetUploadRateLimiter } from '../middleware/rateLimiter.js';
import { createUploadConcurrencyLimiter } from '../middleware/uploadConcurrency.js';
import { validateParams } from '../middleware/validate.js';
import { assertWorkspaceNotArchived, requireWorkspacePermission } from '../middleware/workspaceAuth.js';

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: IMAGE_LIMITS.MAX_BYTES,
    files: 1,
    fields: 5,
    parts: 6,
  },
}).single('file');

export const assetUploadConcurrencyLimiter = createUploadConcurrencyLimiter(
  env.ASSET_MAX_CONCURRENT_UPLOADS,
);

function rejectIfArchived(
  req: Parameters<Parameters<Router['post']>[1]>[0],
  _res: Parameters<Parameters<Router['post']>[1]>[1],
  next: Parameters<Parameters<Router['post']>[1]>[2],
): void {
  try {
    if (req.workspace) {
      assertWorkspaceNotArchived(req.workspace);
    }
    next();
  } catch (err) {
    next(err);
  }
}

export function createAssetRouter(): Router {
  // mergeParams preserves parent `:id` workspace UUID param.
  const router = Router({ mergeParams: true });

  router.post(
    '/',
    requireAuth,
    assetUploadRateLimiter,
    validateParams(uuidParamSchema),
    requireWorkspacePermission('canvas:write'),
    rejectIfArchived,
    ensureStorageConfiguredMiddleware,
    assetUploadConcurrencyLimiter.middleware,
    uploadMiddleware,
    uploadWorkspaceAssetController,
  );

  router.get(
    '/:assetId',
    optionalAuth,
    assetDownloadRateLimiter,
    validateParams(assetParamSchema),
    requireWorkspacePermission('canvas:read'),
    getWorkspaceAssetController,
  );

  router.delete(
    '/:assetId',
    requireAuth,
    assetUploadRateLimiter,
    validateParams(assetParamSchema),
    requireWorkspacePermission('canvas:write'),
    rejectIfArchived,
    deleteWorkspaceAssetController,
  );

  return router;
}
