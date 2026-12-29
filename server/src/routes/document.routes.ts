import { Router } from 'express';
import {
  canvasOpsBatchSchema,
  documentParamSchema,
  documentQuerySchema,
  updateDocumentSchema,
} from '@synclayer/shared';
import {
  applyCanvasOpsController,
  getDocumentSnapshotController,
  updateDocumentController,
} from '../controllers/document.controller.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import { canvasOpsRateLimiter } from '../middleware/rateLimiter.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import { requireWorkspacePermission } from '../middleware/workspaceAuth.js';
import { createCommentRouter } from './comment.routes.js';
import { createVersionRouter } from './version.routes.js';

export function createDocumentRouter(): Router {
  // mergeParams preserves parent `:id` workspace UUID param.
  const router = Router({ mergeParams: true });

  router.get(
    '/:docId',
    optionalAuth,
    validateParams(documentParamSchema),
    validateQuery(documentQuerySchema),
    requireWorkspacePermission('canvas:read'),
    getDocumentSnapshotController,
  );

  router.patch(
    '/:docId',
    requireAuth,
    validateParams(documentParamSchema),
    requireWorkspacePermission('canvas:write'),
    validateBody(updateDocumentSchema),
    updateDocumentController,
  );

  router.post(
    '/:docId/ops',
    requireAuth,
    canvasOpsRateLimiter,
    validateParams(documentParamSchema),
    requireWorkspacePermission('canvas:write'),
    validateBody(canvasOpsBatchSchema),
    applyCanvasOpsController,
  );

  // Board comments, threaded replies & reactions (Phase 6E.2)
  router.use('/:docId/comments', createCommentRouter());

  // Board version history, preview & restoration (Phase 6E.5)
  router.use('/:docId/versions', createVersionRouter());

  return router;
}
