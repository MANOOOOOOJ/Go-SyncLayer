import { Router } from 'express';
import { exploreQuerySchema } from '@synclayer/shared';
import { exploreWorkspacesController } from '../controllers/workspace.controller.js';
import { optionalAuth } from '../middleware/auth.js';
import { validateQuery } from '../middleware/validate.js';

/**
 * Public read-only discovery endpoint returning ONLY PUBLIC, non-archived workspaces.
 */
export function createExploreRouter(): Router {
  const router = Router();

  router.get('/', optionalAuth, validateQuery(exploreQuerySchema), exploreWorkspacesController);

  return router;
}
