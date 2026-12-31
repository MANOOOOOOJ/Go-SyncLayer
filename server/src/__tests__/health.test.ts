import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';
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

describe('Phase 8A trust proxy, same-origin SPA serving & CSP', () => {
  const tempDirs: string[] = [];

  function makeFakeSpaDist(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synclayer-spa-test-'));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><html><head><title>SyncLayer SPA Test</title></head><body><div id="root"></div></body></html>',
    );
    fs.writeFileSync(path.join(dir, 'assets', 'index-abc123.js'), 'console.log("ok");');
    fs.writeFileSync(path.join(dir, 'robots.txt'), 'User-agent: *\nAllow: /\n');
    return dir;
  }

  afterAll(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves SPA index.html on root & deep routes, caches hashed assets, and never swallows /api, /socket.io, or missing assets', async () => {
    const spaDir = makeFakeSpaDist();
    const spaApp = createApp(() => 0, undefined, { staticSpaDir: spaDir, isProd: true });

    const rootRes = await request(spaApp).get('/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers['content-type']).toContain('text/html');
    expect(rootRes.headers['cache-control']).toBe('no-cache');
    expect(rootRes.text).toContain('SyncLayer SPA Test');

    // Deep frontend SPA routes return index.html
    for (const route of [
      '/dashboard',
      '/explore',
      '/invite',
      '/workspaces/11111111-1111-4111-8111-111111111111/boards/22222222-2222-4222-8222-222222222222',
    ]) {
      const r = await request(spaApp).get(route);
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toContain('text/html');
      expect(r.headers['cache-control']).toBe('no-cache');
    }

    // Hashed asset served with immutable cache
    const assetRes = await request(spaApp).get('/assets/index-abc123.js');
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers['cache-control']).toContain('immutable');
    expect(assetRes.text).toContain('console.log');

    // Root static file served directly
    const robotsRes = await request(spaApp).get('/robots.txt');
    expect(robotsRes.status).toBe(200);
    expect(robotsRes.text).toContain('User-agent');

    // Missing hashed asset returns 404 (NOT SPA HTML)
    const missingAsset = await request(spaApp).get('/assets/missing-999.js');
    expect(missingAsset.status).toBe(404);
    expect(missingAsset.headers['content-type'] ?? '').not.toContain('text/html');

    // Missing file with extension returns 404 JSON (NOT SPA HTML)
    const missingExt = await request(spaApp).get('/favicon.ico');
    expect(missingExt.status).toBe(404);
    expect(missingExt.headers['content-type'] ?? '').not.toContain('text/html');

    // Unknown API endpoint returns structured 404 JSON
    const api404 = await request(spaApp).get('/api/does-not-exist');
    expect(api404.status).toBe(404);
    expect(api404.body).toEqual({
      ok: false,
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: 'Route not found: GET /api/does-not-exist',
      },
    });

    // Socket.IO path is NOT swallowed by SPA fallback
    const socketPath = await request(spaApp).get('/socket.io/?EIO=4&transport=polling');
    expect(socketPath.status).toBe(404);
    expect(socketPath.body?.error?.code).toBe('ROUTE_NOT_FOUND');
    expect(socketPath.headers['content-type'] ?? '').not.toContain('text/html');

    // Case-insensitive API, Socket.IO, and static asset paths behave identically to lowercase
    for (const upperApiPath of ['/API', '/API/missing']) {
      const r = await request(spaApp).get(upperApiPath);
      expect(r.status).toBe(404);
      expect(r.headers['content-type'] ?? '').toContain('application/json');
      expect(r.body?.error?.code).toBe('ROUTE_NOT_FOUND');
    }

    for (const upperSocketPath of ['/SOCKET.IO/', '/SOCKET.IO/?EIO=4&transport=polling']) {
      const r = await request(spaApp).get(upperSocketPath);
      expect(r.status).toBe(404);
      expect(r.headers['content-type'] ?? '').not.toContain('text/html');
      expect(r.body?.error?.code).toBe('ROUTE_NOT_FOUND');
    }

    const upperAsset = await request(spaApp).get('/ASSETS/index-abc123.js');
    expect(upperAsset.status).toBe(200);
    expect(upperAsset.headers['cache-control']).toContain('immutable');
    const upperMissingAsset = await request(spaApp).get('/ASSETS/missing-999.js');
    expect(upperMissingAsset.status).toBe(404);
    expect(upperMissingAsset.headers['content-type'] ?? '').not.toContain('text/html');

    // Uppercase asset read remains exempt from drain tracking, matching lowercase `/assets/`
    const drainTracker = createDrainTracker();
    const drainSpaApp = createApp(() => 0, drainTracker, { staticSpaDir: spaDir, isProd: true });
    drainTracker.beginDrain();
    const upperAssetDuringDrain = await request(drainSpaApp).get('/ASSETS/index-abc123.js');
    expect(upperAssetDuringDrain.status).toBe(200);
    const upperApiWriteDuringDrain = await request(drainSpaApp)
      .post('/API/workspaces')
      .set('Origin', 'http://localhost:5173')
      .send({ name: 'Blocked' });
    expect(upperApiWriteDuringDrain.status).toBe(503);
    expect(upperApiWriteDuringDrain.body?.error?.code).toBe('SERVER_DRAINING');
  });

  it('fails fast with a clear error when staticSpaDir is configured without index.html', () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synclayer-empty-spa-'));
    tempDirs.push(emptyDir);
    expect(() => createApp(() => 0, undefined, { staticSpaDir: emptyDir })).toThrow(
      /Production SPA build is missing/i,
    );
  });

  it('emits a tight production CSP allowing Google Fonts, blob/data images, and wss: without unsafe-eval or unsafe-inline scripts', async () => {
    const spaDir = makeFakeSpaDist();
    const prodApp = createApp(() => 0, undefined, { staticSpaDir: spaDir, isProd: true });
    const res = await request(prodApp).get('/');
    const csp = res.headers['content-security-policy'] ?? '';

    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).toContain('https://fonts.googleapis.com');
    expect(csp).toContain('https://fonts.gstatic.com');
    expect(csp).toMatch(/img-src[^;]*blob:/);
    expect(csp).toMatch(/img-src[^;]*data:/);
    expect(csp).toContain("connect-src 'self' wss:");
    expect(csp).not.toMatch(/connect-src[^;]*\bws:/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
  });

  it('applies trust proxy before rate limiting so X-Forwarded-For honors 1 hop cleanly', async () => {
    const proxyApp = createApp(() => 0, undefined, { trustProxy: 1 });
    expect(proxyApp.get('trust proxy')).toBe(1);

    const probeSpy = vi.spyOn(db, 'probeDatabaseHealth').mockResolvedValueOnce({ state: 'up' });
    const errorSpy = vi.spyOn(console, 'error');
    const res = await request(proxyApp)
      .get('/api/health/ready')
      .set('X-Forwarded-For', '203.0.113.10');

    expect(res.status).toBe(200);
    expect(probeSpy).toHaveBeenCalledTimes(1);
    const logged = errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).not.toContain('ERR_ERL_UNEXPECTED_X_FORWARDED_FOR');
    errorSpy.mockRestore();
  });
});
