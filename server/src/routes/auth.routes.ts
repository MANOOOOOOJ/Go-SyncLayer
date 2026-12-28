import { Router } from 'express';
import {
  changePasswordSchema,
  loginSchema,
  registerSchema,
  updateProfileSchema,
} from '@synclayer/shared';
import {
  changePasswordController,
  listSessionsController,
  loginController,
  logoutAllController,
  logoutController,
  meController,
  refreshController,
  registerController,
  updateMeController,
} from '../controllers/auth.controller.js';
import { requireAuth } from '../middleware/auth.js';
import {
  authRateLimiter,
  loginRateLimiter,
  refreshRateLimiter,
} from '../middleware/rateLimiter.js';
import { validateBody } from '../middleware/validate.js';

export function createAuthRouter(): Router {
  const router = Router();

  router.post('/register', authRateLimiter, validateBody(registerSchema), registerController);
  router.post('/login', loginRateLimiter, validateBody(loginSchema), loginController);
  router.post('/refresh', refreshRateLimiter, refreshController);
  router.post('/logout', logoutController);
  router.post('/logout-all', requireAuth, logoutAllController);

  router.get('/me', requireAuth, meController);
  router.patch('/me', requireAuth, validateBody(updateProfileSchema), updateMeController);
  router.post(
    '/change-password',
    requireAuth,
    authRateLimiter,
    validateBody(changePasswordSchema),
    changePasswordController,
  );
  router.get('/sessions', requireAuth, listSessionsController);

  return router;
}
