import http from 'node:http';
import { createApp } from './app.js';
import { disconnectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { createSocketServer } from './socket/index.js';
import { setDefaultAssetStorage } from './storage/assetStorage.js';
import { R2AssetStorage } from './storage/r2AssetStorage.js';
import { logger } from './utils/logger.js';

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

const httpServer = http.createServer();
const io = createSocketServer(httpServer);
const app = createApp(() => io.engine.clientsCount);

httpServer.on('request', app);

httpServer.listen(env.PORT, () => {
  logger.info(`Go-SyncLayer server listening on http://localhost:${env.PORT}`, {
    env: env.NODE_ENV,
    allowedOrigins: env.allowedOrigins,
    databaseConfigured: env.isDatabaseConfigured,
    r2Configured: env.isR2Configured,
  });
});

async function shutdown(signal: string): Promise<void> {
  logger.info(`Received ${signal}, shutting down gracefully...`);
  io.close();
  httpServer.close(async () => {
    await disconnectDatabase();
    logger.info('Shutdown complete.');
    process.exit(0);
  });
  setTimeout(() => {
    logger.warn('Forced shutdown timeout reached.');
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
