import { Router } from 'express';
import type { ApiSuccess, HealthStatusDTO } from '@synclayer/shared';
import { probeDatabaseHealth } from '../config/db.js';
import { env } from '../config/env.js';

export function createHealthRouter(
  getConnectedClients: () => number,
  isDraining: () => boolean = () => false,
): Router {
  const router = Router();

  const sendReadiness = async (res: import('express').Response) => {
    const draining = isDraining();
    const db = await probeDatabaseHealth();
    const isDegraded = db.state === 'down';
    const unavailable = draining || isDegraded;

    const payload: ApiSuccess<HealthStatusDTO> = {
      ok: true,
      data: {
        status: draining ? 'draining' : isDegraded ? 'degraded' : 'ok',
        service: 'go-synclayer-api',
        phase: 7,
        environment: env.NODE_ENV,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
        draining,
        realtime: {
          transport: 'socket.io',
          connectedClients: getConnectedClients(),
        },
        database: db.state,
        ...(db.note ? { databaseNote: db.note } : {}),
      },
    };

    res.status(unavailable ? 503 : 200).json(payload);
  };

  // Zero-DB liveness probe remains 200 even while draining so orchestrators do not force-kill mid-drain.
  router.get('/live', (_req, res) => {
    res.status(200).json({
      ok: true,
      data: {
        status: 'ok',
        draining: isDraining(),
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      },
    });
  });

  router.get('/ready', (_req, res) => {
    void sendReadiness(res);
  });

  router.get('/', (_req, res) => {
    void sendReadiness(res);
  });

  return router;
}
