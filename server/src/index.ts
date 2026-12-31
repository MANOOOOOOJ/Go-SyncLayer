import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { disconnectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { createSocketServer } from './socket/index.js';
import { setDefaultAssetStorage } from './storage/assetStorage.js';
import { R2AssetStorage } from './storage/r2AssetStorage.js';
import { logger } from './utils/logger.js';
import {
  DEFAULT_DRAIN_TIMEOUT_MS,
  DEFAULT_FORCED_EXIT_MS,
  classifyUnhandledRejection,
  closeHttpServerGracefully,
  closeSocketIoGracefully,
  createDrainTracker,
  createGracefulShutdownController,
} from './utils/shutdown.js';

if (env.isR2Configured) {
  setDefaultAssetStorage(
    new R2AssetStorage({
      endpoint: env.R2_ENDPOINT,
      bucketName: env.R2_BUCKET_NAME,
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    }),
  );
} else {
  setDefaultAssetStorage(null);
}

const clientDistDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../client/dist',
);

if (env.serveStaticSpa && !fs.existsSync(path.join(clientDistDir, 'index.html'))) {
  logger.error(
    'Production SPA build is missing (client/dist/index.html not found). Run `npm run build` before starting with SERVE_STATIC_SPA=true.',
  );
  process.exit(1);
}

const httpDrain = createDrainTracker();
const socketOpsDrain = createDrainTracker();
// Register Express on httpServer BEFORE Socket.IO attaches so Engine.IO wraps Express
// and intercepts all /socket.io/* HTTP polling and WebSocket requests cleanly.
let getConnectedClients = () => 0;
const app = createApp(() => getConnectedClients(), httpDrain, {
  trustProxy: env.trustProxy,
  staticSpaDir: env.serveStaticSpa ? clientDistDir : null,
  isProd: env.isProd,
});
const httpServer = http.createServer(app);
const io = createSocketServer(httpServer, { drain: socketOpsDrain });
getConnectedClients = () => io.engine.clientsCount;

const shutdownController = createGracefulShutdownController({
  httpDrain,
  socketOpsDrain,
  closeSocketServer: () => closeSocketIoGracefully(io),
  closeHttpServer: () => closeHttpServerGracefully(httpServer),
  disconnectDatabase,
  drainTimeoutMs: DEFAULT_DRAIN_TIMEOUT_MS,
  forcedExitMs: DEFAULT_FORCED_EXIT_MS,
  logger,
  exit: (code) => process.exit(code),
});

httpServer.listen(env.PORT, '0.0.0.0', () => {
  logger.info(`Go-SyncLayer server listening on http://0.0.0.0:${env.PORT}`, {
    env: env.NODE_ENV,
    allowedOrigins: env.allowedOrigins,
    trustProxy: env.trustProxy,
    serveStaticSpa: env.serveStaticSpa,
    databaseConfigured: env.isDatabaseConfigured,
    r2Configured: env.isR2Configured,
    drainTimeoutMs: DEFAULT_DRAIN_TIMEOUT_MS,
    forcedExitMs: DEFAULT_FORCED_EXIT_MS,
  });
});

process.on('SIGINT', () => void shutdownController.shutdown('SIGINT', { exitCode: 0 }));
process.on('SIGTERM', () => void shutdownController.shutdown('SIGTERM', { exitCode: 0 }));

process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception — initiating bounded shutdown', {
    name: err.name,
    message: err.message,
  });
  void shutdownController.shutdown('uncaughtException', { exitCode: 1 });
});

process.on('unhandledRejection', (reason) => {
  const classification = classifyUnhandledRejection(reason);
  const rawCode =
    reason instanceof Error ? (reason as { code?: unknown }).code : undefined;
  logger.error('Unhandled promise rejection', {
    classification,
    name: reason instanceof Error ? reason.name : typeof reason,
    code: typeof rawCode === 'string' ? rawCode : undefined,
    message: reason instanceof Error ? reason.message : 'Non-Error rejection',
  });
  if (classification === 'fatal') {
    void shutdownController.shutdown('unhandledRejection:fatal', { exitCode: 1 });
  }
});
