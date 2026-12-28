import { Router } from 'express';
import { invitationTokenBodySchema } from '@synclayer/shared';
import {
  acceptInvitationController,
  previewInvitationController,
} from '../controllers/invitation.controller.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import { inviteRateLimiter } from '../middleware/rateLimiter.js';
import { validateBody } from '../middleware/validate.js';

/**
 * Token preview and acceptance exclusively accept tokens in the JSON request body
 * (never in URL paths or query strings) to avoid server/proxy access log and Referer leaks.
 */
export function createInvitationRouter(): Router {
  const router = Router();

  router.post(
    '/preview',
    optionalAuth,
    inviteRateLimiter,
    validateBody(invitationTokenBodySchema),
    previewInvitationController,
  );

  router.post(
    '/accept',
    requireAuth,
    inviteRateLimiter,
    validateBody(invitationTokenBodySchema),
    acceptInvitationController,
  );

  return router;
}
