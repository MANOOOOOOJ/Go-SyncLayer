import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import * as db from '../config/db.js';
import { createDrainTracker } from '../utils/shutdown.js';

describe('Server smoke tests', () => {
  const app = createApp(() => 2);

  it('returns API metadata on GET /', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      data: {
        name: 'Go-SyncLayer API',
        brand: 'SyncLayer',
        phase: 7,
        health: '/api/health',
      },
    });
  });

  it('reports honest database state and realtime count on GET /api/health', async () => {
    vi.spyOn(db, 'probeDatabaseHealth').mockResolvedValueOnce({ state: 'unconfigured' });
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.data.status).toBe('ok');
    expect(res.body.data.database).toBe('unconfigured');
    expect(res.body.data.realtime.connectedClients).toBe(2);
  });

  it('returns a structured 404 envelope for unknown routes', async () => {
    const res = await request(app).get('/api/non-existent');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      ok: false,
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: 'Route not found: GET /api/non-existent',
      },
    });
  });

  it('rejects disallowed CORS origins and allows configured origins', async () => {
    const denied = await request(app)
      .get('/api/health')
      .set('Origin', 'https://untrusted.example');
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('CORS_ORIGIN_DENIED');

    vi.spyOn(db, 'probeDatabaseHealth').mockResolvedValueOnce({ state: 'up' });
    const allowed = await request(app)
      .get('/api/health')
      .set('Origin', 'http://localhost:5173');
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });

  it('exposes /api/health/live (200) and /api/health/ready (200 -> 503) and rejects new writes with 503 SERVER_DRAINING during drain', async () => {
    const httpDrain = createDrainTracker();
    const drainApp = createApp(() => 3, httpDrain);

    const probeSpy = vi.spyOn(db, 'probeDatabaseHealth').mockResolvedValue({ state: 'up' });
    const liveBefore = await request(drainApp).get('/api/health/live');
    expect(liveBefore.status).toBe(200);
    expect(liveBefore.body.data.draining).toBe(false);
    expect(probeSpy).not.toHaveBeenCalled();

    const readyBefore = await request(drainApp).get('/api/health/ready');
    expect(readyBefore.status).toBe(200);
    expect(readyBefore.body.data.status).toBe('ok');
    expect(readyBefore.body.data.draining).toBe(false);

    // Simulate entering drain mode.
    httpDrain.beginDrain();

    // Liveness stays 200 without querying DB.
    probeSpy.mockClear();
    const liveDuring = await request(drainApp).get('/api/health/live');
    expect(liveDuring.status).toBe(200);
    expect(liveDuring.body.data.draining).toBe(true);
    expect(probeSpy).not.toHaveBeenCalled();

    // Readiness and /api/health return 503 draining.
    const readyDuring = await request(drainApp).get('/api/health/ready');
    expect(readyDuring.status).toBe(503);
    expect(readyDuring.body.data.status).toBe('draining');
    expect(readyDuring.body.data.draining).toBe(true);

    const healthDuring = await request(drainApp).get('/api/health');
    expect(healthDuring.status).toBe(503);
    expect(healthDuring.body.data.status).toBe('draining');

    // New mutating HTTP write rejected immediately with 503 SERVER_DRAINING & Retry-After header.
    const blockedWrite = await request(drainApp)
      .post('/api/workspaces')
      .set('Origin', 'http://localhost:5173')
      .send({ name: 'Blocked' });
    expect(blockedWrite.status).toBe(503);
    expect(blockedWrite.headers['retry-after']).toBe('2');
    expect(blockedWrite.body.error.code).toBe('SERVER_DRAINING');
  });

  it('tracks an already-admitted mutating request through createApp() until response completion during draining', async () => {
    const authService = await import('../services/auth.service.js');
    const httpDrain = createDrainTracker();
    const drainApp = createApp(() => 0, httpDrain);

    let releaseLogin!: () => void;
    let loginStarted!: () => void;
    const started = new Promise<void>((r) => {
      loginStarted = r;
    });

    vi.spyOn(authService, 'loginUser').mockImplementationOnce(async () => {
      loginStarted();
      await new Promise<void>((r) => {
        releaseLogin = r;
      });
      return {
        user: {
          id: '11111111-1111-4111-8111-111111111111',
          email: 'drain-http@synclayer-test.local',
          name: 'Drain HTTP',
          avatarUrl: null,
          bio: null,
          jobTitle: null,
          planTier: 'FREE',
          emailVerifiedAt: null,
          createdAt: new Date().toISOString(),
        },
        accessToken: 'synthetic-test-access',
        refreshToken: 'synthetic-test-refresh',
        refreshExpiresAt: new Date(Date.now() + 60_000),
      };
    });

    const slowReq = request(drainApp)
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'drain-http@synclayer-test.local', password: 'SyntheticPassword123!' })
      .then((res) => res);

    await started;
    expect(httpDrain.getInFlightCount()).toBe(1);

    // Flip to draining while POST /api/auth/login is in flight.
    httpDrain.beginDrain();
    const drainPromise = httpDrain.waitForDrain(2_000);

    // A second POST admitted after beginDrain MUST fail fast with 503 SERVER_DRAINING.
    const blocked = await request(drainApp)
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'drain-http@synclayer-test.local', password: 'SyntheticPassword123!' });
    expect(blocked.status).toBe(503);
    expect(blocked.body.error.code).toBe('SERVER_DRAINING');
    expect(httpDrain.getInFlightCount()).toBe(1);

    // Finish the already-admitted POST -> returns 200 and releases drain cleanly.
    releaseLogin();
    const res = await slowReq;
    expect(res.status).toBe(200);
    expect(await drainPromise).toEqual({ drained: true, remaining: 0 });
  });
});
