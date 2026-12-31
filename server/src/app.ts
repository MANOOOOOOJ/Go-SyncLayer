import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { corsOptions } from './config/cors.js';
import { env, type TrustProxySetting } from './config/env.js';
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

export interface CreateAppOptions {
  /** Overrides `env.trustProxy` (used by unit tests verifying proxy-hop handling). */
  trustProxy?: TrustProxySetting;
  /** Enables single-origin static SPA serving from the given built `client/dist` directory. */
  staticSpaDir?: string | null;
  /** Overrides `env.isProd` when building CSP directives (used by unit tests). */
  isProd?: boolean;
}

/**
 * Tight CSP derived strictly from SyncLayer's actual frontend resources:
 * - Google Fonts stylesheets/woff2 (`client/index.html`)
 * - Same-origin JS/workers; inline styles for React/Framer Motion/Konva
 * - `blob:` / `data:` for Konva canvas exports & object URLs; `https:` for user `avatarUrl`
 * - `wss:` only in production (`ws:` + `wss:` in dev/test) for same-origin Socket.IO
 */
export function buildCspDirectives(isProd: boolean) {
  return {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
    imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
    connectSrc: isProd ? ["'self'", 'wss:'] : ["'self'", 'ws:', 'wss:'],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'none'"],
    upgradeInsecureRequests: null,
  };
}

function isHealthOrRootPath(pathValue: string): boolean {
  return (
    pathValue === '/' ||
    pathValue === '/api/health' ||
    pathValue.startsWith('/api/health/')
  );
}

function isStaticAssetRead(method: string, pathValue: string): boolean {
  return (
    (method === 'GET' || method === 'HEAD') &&
    pathValue.toLowerCase().startsWith('/assets/')
  );
}

function isApiOrSocketPath(pathValue: string): boolean {
  const lower = pathValue.toLowerCase();
  return (
    lower === '/api' ||
    lower.startsWith('/api/') ||
    lower === '/socket.io' ||
    lower.startsWith('/socket.io/')
  );
}

export function createApp(
  getConnectedClients: () => number = () => 0,
  httpDrain?: DrainTracker,
  options: CreateAppOptions = {},
): Express {
  const app = express();
  const trustProxy = options.trustProxy ?? env.trustProxy;
  const staticSpaDir = options.staticSpaDir ?? null;
  const isProd = options.isProd ?? env.isProd;

  app.disable('x-powered-by');
  // Configure proxy trust strictly before rate limiters and client-IP middleware.
  app.set('trust proxy', trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: buildCspDirectives(isProd),
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  app.use(cors(corsOptions));

  // Track active non-health requests admitted before drain mode and reject new mutating
  // requests immediately with 503 SERVER_DRAINING while keeping health probes and hashed
  // static asset reads accessible.
  if (httpDrain) {
    app.use((req, res, next) => {
      if (
        isHealthOrRootPath(req.path) ||
        isStaticAssetRead(req.method, req.path) ||
        req.method === 'OPTIONS'
      ) {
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

  if (!staticSpaDir) {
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
  }

  app.use(
    '/api/health',
    createHealthRouter(getConnectedClients, httpDrain ? () => httpDrain.isDraining() : undefined),
  );
  app.use('/api/auth', createAuthRouter());
  app.use('/api/workspaces', createWorkspaceRouter());
  app.use('/api/invitations', createInvitationRouter());
  app.use('/api/templates', createTemplateRouter());
  app.use('/api/explore', createExploreRouter());

  if (staticSpaDir) {
    const indexHtmlPath = path.join(staticSpaDir, 'index.html');
    if (!fs.existsSync(indexHtmlPath)) {
      throw new Error(
        'Production SPA build is missing (client/dist/index.html not found). Run `npm run build` before starting with SERVE_STATIC_SPA=true.',
      );
    }

    // Serve Vite content-hashed assets with immutable caching; missing files return 404 (never HTML).
    app.use(
      '/assets',
      express.static(path.join(staticSpaDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
        fallthrough: true,
      }),
      (_req, res) => {
        res.status(404).end();
      },
    );

    // Serve any other root-level static files without shadowing SPA index.html headers.
    app.use(
      express.static(staticSpaDir, {
        index: false,
        maxAge: '1h',
      }),
    );

    // Express 5-safe SPA fallback (avoids `app.get('*')` syntax errors in path-to-regexp v8).
    // Never swallows `/api*`, `/socket.io*`, non-GET/HEAD requests, or paths with file extensions.
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      if (isApiOrSocketPath(req.path)) {
        next();
        return;
      }
      if (path.posix.extname(req.path) !== '') {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtmlPath, (err) => {
        if (err) next(err);
      });
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
