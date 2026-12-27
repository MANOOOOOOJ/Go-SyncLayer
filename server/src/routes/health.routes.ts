import { Router } from 'express';
import type { ApiSuccess, HealthStatusDTO } from '@synclayer/shared';
import { probeDatabaseHealth } from '../config/db.js';
import { env } from '../config/env.js';

export function createHealthRouter(getConnectedClients: () => number): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    const db = await probeDatabaseHealth();
    const isDegraded = db.state === 'down';

    const payload: ApiSuccess<HealthStatusDTO> = {
      ok: true,
      data: {
        status: isDegraded ? 'degraded' : 'ok',
        service: 'go-synclayer-api',
        phase: 1,
        environment: env.NODE_ENV,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
        realtime: {
          transport: 'socket.io',
          connectedClients: getConnectedClients(),
        },
        database: db.state,
        ...(db.note ? { databaseNote: db.note } : {}),
      },
    };

    res.status(isDegraded ? 503 : 200).json(payload);
  });

  return router;
}
