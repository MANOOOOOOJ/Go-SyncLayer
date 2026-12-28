import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { corsOptions } from './config/cors.js';
import { csrfOriginProtection } from './middleware/csrfOrigin.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFoundHandler } from './middleware/notFound.js';
import { apiRateLimiter } from './middleware/rateLimiter.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createExploreRouter } from './routes/explore.routes.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createInvitationRouter } from './routes/invitation.routes.js';
import { createTemplateRouter } from './routes/template.routes.js';
import { createWorkspaceRouter } from './routes/workspace.routes.js';

export function createApp(getConnectedClients: () => number = () => 0): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors(corsOptions));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use('/api', apiRateLimiter);
  app.use('/api', csrfOriginProtection);

  app.get('/', (_req, res) => {
    res.json({
      ok: true,
      data: {
        name: 'Go-SyncLayer API',
        brand: 'SyncLayer',
        phase: 5,
        health: '/api/health',
      },
    });
  });

  app.use('/api/health', createHealthRouter(getConnectedClients));
  app.use('/api/auth', createAuthRouter());
  app.use('/api/workspaces', createWorkspaceRouter());
  app.use('/api/invitations', createInvitationRouter());
  app.use('/api/templates', createTemplateRouter());
  app.use('/api/explore', createExploreRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
