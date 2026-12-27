import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';

describe('Phase 1 server smoke tests', () => {
  const app = createApp(() => 2);

  it('returns API metadata on GET /', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      data: {
        name: 'Go-SyncLayer API',
        brand: 'SyncLayer',
        phase: 1,
        health: '/api/health',
      },
    });
  });

  it('reports honest database state and realtime count on GET /api/health', async () => {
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

    const allowed = await request(app)
      .get('/api/health')
      .set('Origin', 'http://localhost:5173');
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });
});
