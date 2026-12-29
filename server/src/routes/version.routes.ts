import { Router } from 'express';
import {
  createVersionSchema,
  documentParamSchema,
  restoreVersionSchema,
  versionParamSchema,
} from '@synclayer/shared';
import {
  createManualVersionController,
  getBoardVersionDetailController,
  listBoardVersionsController,
  restoreBoardVersionController,
} from '../controllers/version.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { versionRateLimiter } from '../middleware/rateLimiter.js';
import { validateBody, validateParams } from '../middleware/validate.js';
import { requireWorkspacePermission } from '../middleware/workspaceAuth.js';

/**
 * Board Version History router (Phase 6E.5).
 * Strictly restricted to authenticated workspace members (`OWNER`/`EDITOR`/`VIEWER`);
 * signed-out visitors receive 401 and non-members receive 404 (private/team/archived) or 403 (public).
 */
export function createVersionRouter(): Router {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    requireAuth,
    versionRateLimiter,
    validateParams(documentParamSchema),
    requireWorkspacePermission('version:read'),
    listBoardVersionsController,
  );

  router.get(
    '/:versionId',
    requireAuth,
    versionRateLimiter,
    validateParams(versionParamSchema),
    requireWorkspacePermission('version:read'),
    getBoardVersionDetailController,
  );

  router.post(
    '/',
    requireAuth,
    versionRateLimiter,
    validateParams(documentParamSchema),
    requireWorkspacePermission('canvas:write'),
    validateBody(createVersionSchema),
    createManualVersionController,
  );

  router.post(
    '/:versionId/restore',
    requireAuth,
    versionRateLimiter,
    validateParams(versionParamSchema),
    requireWorkspacePermission('canvas:write'),
    validateBody(restoreVersionSchema),
    restoreBoardVersionController,
  );

  return router;
}
