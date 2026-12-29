import { Router } from 'express';
import {
  createInvitationSchema,
  createWorkspaceSchema,
  inviteParamSchema,
  listWorkspacesQuerySchema,
  memberParamSchema,
  transferOwnershipSchema,
  updateMemberRoleSchema,
  updateWorkspaceSchema,
  uuidParamSchema,
} from '@synclayer/shared';
import {
  createInvitationController,
  leaveWorkspaceController,
  listInvitationsController,
  listMembersController,
  removeMemberController,
  revokeInvitationController,
  updateMemberRoleController,
} from '../controllers/invitation.controller.js';
import {
  createWorkspaceController,
  deleteWorkspaceController,
  getWorkspaceController,
  listWorkspacesController,
  transferOwnershipController,
  updateWorkspaceController,
} from '../controllers/workspace.controller.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import { inviteRateLimiter } from '../middleware/rateLimiter.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';
import { requireWorkspacePermission } from '../middleware/workspaceAuth.js';
import { createDocumentRouter } from './document.routes.js';
import { createAssetRouter } from './asset.routes.js';

export function createWorkspaceRouter(): Router {
  const router = Router();

  // Workspace CRUD (5A)
  router.get('/', requireAuth, validateQuery(listWorkspacesQuerySchema), listWorkspacesController);
  router.post('/', requireAuth, validateBody(createWorkspaceSchema), createWorkspaceController);
  router.get(
    '/:id',
    optionalAuth,
    validateParams(uuidParamSchema),
    requireWorkspacePermission('workspace:read'),
    getWorkspaceController,
  );
  router.patch(
    '/:id',
    requireAuth,
    validateParams(uuidParamSchema),
    requireWorkspacePermission('workspace:update'),
    validateBody(updateWorkspaceSchema),
    updateWorkspaceController,
  );
  router.delete(
    '/:id',
    requireAuth,
    validateParams(uuidParamSchema),
    requireWorkspacePermission('workspace:delete'),
    deleteWorkspaceController,
  );
  router.post(
    '/:id/transfer-ownership',
    requireAuth,
    validateParams(uuidParamSchema),
    requireWorkspacePermission('ownership:transfer'),
    validateBody(transferOwnershipSchema),
    transferOwnershipController,
  );

  // Members (5A/5B)
  router.get(
    '/:id/members',
    requireAuth,
    validateParams(uuidParamSchema),
    requireWorkspacePermission('workspace:read'),
    listMembersController,
  );
  router.patch(
    '/:id/members/:userId',
    requireAuth,
    validateParams(memberParamSchema),
    requireWorkspacePermission('member:manage'),
    validateBody(updateMemberRoleSchema),
    updateMemberRoleController,
  );
  router.delete(
    '/:id/members/:userId',
    requireAuth,
    validateParams(memberParamSchema),
    requireWorkspacePermission('member:manage'),
    removeMemberController,
  );
  router.post(
    '/:id/leave',
    requireAuth,
    validateParams(uuidParamSchema),
    requireWorkspacePermission('member:leave'),
    leaveWorkspaceController,
  );

  // Invitations scoped to workspace (5B)
  router.get(
    '/:id/invitations',
    requireAuth,
    validateParams(uuidParamSchema),
    requireWorkspacePermission('member:invite'),
    listInvitationsController,
  );
  router.post(
    '/:id/invitations',
    requireAuth,
    inviteRateLimiter,
    validateParams(uuidParamSchema),
    requireWorkspacePermission('member:invite'),
    validateBody(createInvitationSchema),
    createInvitationController,
  );
  router.delete(
    '/:id/invitations/:inviteId',
    requireAuth,
    validateParams(inviteParamSchema),
    requireWorkspacePermission('member:invite'),
    revokeInvitationController,
  );

  // Canvas documents & transactional ops (Phase 6A)
  router.use('/:id/documents', createDocumentRouter());

  // Private workspace image assets (Phase 6E.3)
  router.use('/:id/assets', createAssetRouter());

  return router;
}
