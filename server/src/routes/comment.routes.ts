import { Router } from 'express';
import {
  commentParamSchema,
  commentReactionParamSchema,
  createCommentSchema,
  documentParamSchema,
  listCommentsQuerySchema,
  resolveCommentSchema,
  toggleReactionSchema,
  updateCommentSchema,
} from '@synclayer/shared';
import {
  addCommentReactionController,
  createBoardCommentController,
  deleteBoardCommentController,
  listBoardCommentsController,
  removeCommentReactionController,
  resolveBoardCommentController,
  updateBoardCommentController,
} from '../controllers/comment.controller.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import { commentRateLimiter } from '../middleware/rateLimiter.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import { requireWorkspacePermission } from '../middleware/workspaceAuth.js';

export function createCommentRouter(): Router {
  // mergeParams preserves parent `:id` (workspace) and `:docId` (document) UUID params.
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    optionalAuth,
    commentRateLimiter,
    validateParams(documentParamSchema),
    validateQuery(listCommentsQuerySchema),
    requireWorkspacePermission('canvas:read'),
    listBoardCommentsController,
  );

  router.post(
    '/',
    requireAuth,
    commentRateLimiter,
    validateParams(documentParamSchema),
    requireWorkspacePermission('comment:create'),
    validateBody(createCommentSchema),
    createBoardCommentController,
  );

  router.patch(
    '/:commentId',
    requireAuth,
    commentRateLimiter,
    validateParams(commentParamSchema),
    requireWorkspacePermission('comment:create'),
    validateBody(updateCommentSchema),
    updateBoardCommentController,
  );

  router.delete(
    '/:commentId',
    requireAuth,
    commentRateLimiter,
    validateParams(commentParamSchema),
    requireWorkspacePermission('comment:create'),
    deleteBoardCommentController,
  );

  router.post(
    '/:commentId/resolve',
    requireAuth,
    commentRateLimiter,
    validateParams(commentParamSchema),
    requireWorkspacePermission('comment:resolve'),
    validateBody(resolveCommentSchema),
    resolveBoardCommentController,
  );

  router.post(
    '/:commentId/reactions',
    requireAuth,
    commentRateLimiter,
    validateParams(commentParamSchema),
    requireWorkspacePermission('comment:create'),
    validateBody(toggleReactionSchema),
    addCommentReactionController,
  );

  router.delete(
    '/:commentId/reactions/:emoji',
    requireAuth,
    commentRateLimiter,
    validateParams(commentReactionParamSchema),
    requireWorkspacePermission('comment:create'),
    removeCommentReactionController,
  );

  return router;
}
