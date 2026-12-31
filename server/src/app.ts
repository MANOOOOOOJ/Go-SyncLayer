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
import type { DrainTracker } from './utils/shutdown.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isHealthOrRootPath(path: string): boolean {
  return path === '/' || path === '/api/health' || path.startsWith('/api/health/');
}

export function createApp(
  getConnectedClients: () => number = () => 0,
  httpDrain?: DrainTracker,
): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors(corsOptions));

  // Track active non-health requests admitted before drain mode and reject new mutating
  // requests immediately with 503 SERVER_DRAINING while keeping health probes accessible.
  if (httpDrain) {
    app.use((req, res, next) => {
      if (isHealthOrRootPath(req.path) || req.method === 'OPTIONS') {
        next();
        return;
      }

      if (MUTATING_METHODS.has(req.method)) {
        const release = httpDrain.tryEnter();
        if (!release) {
          res.setHeader('Retry-After', '2');
          res.status(503).json({
            ok: false,
            error: {
              code: 'SERVER_DRAINING',
              message: 'Server is restarting. Please retry shortly.',
            },
          });
          return;
        }
        res.once('finish', release);
        res.once('close', release);
        next();
        return;
      }

      // Track reads admitted prior to drain so in-flight snapshots finish before disconnect.
      const release = httpDrain.tryEnter();
      if (release) {
        res.once('finish', release);
        res.once('close', release);
      }
      next();
    });
  }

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
        phase: 7,
        health: '/api/health',
      },
    });
  });

  app.use(
    '/api/health',
    createHealthRouter(getConnectedClients, httpDrain ? () => httpDrain.isDraining() : undefined),
  );
  app.use('/api/auth', createAuthRouter());
  app.use('/api/workspaces', createWorkspaceRouter());
  app.use('/api/invitations', createInvitationRouter());
  app.use('/api/templates', createTemplateRouter());
  app.use('/api/explore', createExploreRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
