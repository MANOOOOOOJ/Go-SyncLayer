import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { JoinWorkspaceAck, PresenceUserDTO } from '@synclayer/shared';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectDatabase, getPrismaClient } from '../config/db.js';
import { env } from '../config/env.js';
import { createSocketServer, type TypedSocketIOServer } from '../socket/index.js';
import { ACCESS_COOKIE_NAME } from '../utils/cookies.js';
import { signAccessToken } from '../utils/tokens.js';

const runLive = env.isDatabaseConfigured && env.isAuthConfigured;
const ALLOWED_ORIGIN = env.allowedOrigins[0] ?? 'http://localhost:5173';
const EVIL_ORIGIN = 'https://evil-attacker.invalid';

function extractCookieHeader(setCookieHeader: string[] | string | undefined): string {
  const arr = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  return arr.map((c) => c.split(';')[0]!).join('; ');
}

function waitForConnect(socket: ClientSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for socket connect')), 15_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitForConnectError(socket: ClientSocket): Promise<{ message: string; data?: { code?: string } }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for connect_error')), 15_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      reject(new Error('Expected connect_error, but socket connected'));
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      resolve(err as { message: string; data?: { code?: string } });
    });
  });
}

function waitForEvent<T>(socket: ClientSocket, event: string, predicate?: (payload: T) => boolean): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 15_000);
    const handler = (payload: T) => {
      if (predicate && !predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });
}

function waitForDisconnect(socket: ClientSocket): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!socket.connected) {
      resolve('already-disconnected');
      return;
    }
    const timer = setTimeout(() => reject(new Error('Timed out waiting for disconnect')), 15_000);
    socket.once('disconnect', (reason) => {
      clearTimeout(timer);
      resolve(reason);
    });
  });
}

function emitJoin(
  socket: ClientSocket,
  payload: Record<string, unknown>,
): Promise<JoinWorkspaceAck> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for workspace:join ack')), 15_000);
    socket.emit('workspace:join', payload, (ack: JoinWorkspaceAck) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

describe.skipIf(!runLive)('Phase 7A Socket.IO auth, room RBAC, revocation & multi-tab presence (live Neon)', () => {
  const suffix = Date.now().toString(36);
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];
  const openSockets: ClientSocket[] = [];

  let httpServer: http.Server;
  let io: TypedSocketIOServer;
  let baseUrl = '';
  let agentOwner: ReturnType<typeof request.agent>;
  let agentEditor: ReturnType<typeof request.agent>;
  let agentOutsider: ReturnType<typeof request.agent>;
  let ownerCookie = '';
  let editorCookie = '';
  let outsiderCookie = '';
  let ownerId = '';
  let editorId = '';
  let outsiderId = '';
  let privateWsId = '';
  let privateDocId = '';
  let publicWsId = '';
  let publicDocId = '';
  let otherWsDocId = '';

  function connectSocket(cookieHeader: string, origin: string = ALLOWED_ORIGIN): ClientSocket {
    const sock = createClient(baseUrl, {
      transports: ['websocket', 'polling'],
      reconnection: false,
      extraHeaders: {
        Origin: origin,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
    });
    openSockets.push(sock);
    return sock;
  }

  beforeAll(async () => {
    httpServer = http.createServer();
    io = createSocketServer(httpServer, { sessionRecheckIntervalMs: 60_000 });
    const app = createApp(() => io.engine.clientsCount);
    httpServer.on('request', app);

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;

    agentOwner = request.agent(app);
    agentEditor = request.agent(app);
    agentOutsider = request.agent(app);

    const registerUser = async (
      agent: ReturnType<typeof request.agent>,
      label: string,
    ): Promise<{ id: string; cookie: string }> => {
      const email = `p7a-${label}-${suffix}@synclayer-test.local`;
      const res = await agent.post('/api/auth/register').send({
        name: `P7A ${label}`,
        email,
        password: 'StrongPassword123!',
      });
      expect(res.status).toBe(201);
      const id = res.body.data.user.id as string;
      createdUserIds.push(id);
      return { id, cookie: extractCookieHeader(res.headers['set-cookie']) };
    };

    const owner = await registerUser(agentOwner, 'Owner');
    const editor = await registerUser(agentEditor, 'Editor');
    const outsider = await registerUser(agentOutsider, 'Outsider');
    ownerId = owner.id;
    editorId = editor.id;
    outsiderId = outsider.id;
    ownerCookie = owner.cookie;
    editorCookie = editor.cookie;
    outsiderCookie = outsider.cookie;

    // Create private workspace (owner + editor via invite)
    const wsPriv = await agentOwner
      .post('/api/workspaces')
      .send({ name: `P7A Private ${suffix}`, visibility: 'PRIVATE' });
    expect(wsPriv.status).toBe(201);
    privateWsId = wsPriv.body.data.workspace.id;
    privateDocId = wsPriv.body.data.workspace.documents[0].id;
    createdWorkspaceIds.push(privateWsId);

    const invite = await agentOwner
      .post(`/api/workspaces/${privateWsId}/invitations`)
      .send({ role: 'EDITOR', maxUses: 1, expiresInHours: 24 });
    expect(invite.status).toBe(201);
    const accepted = await agentEditor
      .post('/api/invitations/accept')
      .send({ token: invite.body.data.rawToken });
    expect(accepted.status).toBe(200);

    // Create public workspace (used to verify archived eviction of non-member GUEST viewers)
    const wsPub = await agentOwner
      .post('/api/workspaces')
      .send({ name: `P7A Public ${suffix}`, visibility: 'PUBLIC' });
    expect(wsPub.status).toBe(201);
    publicWsId = wsPub.body.data.workspace.id;
    publicDocId = wsPub.body.data.workspace.documents[0].id;
    otherWsDocId = publicDocId;
    createdWorkspaceIds.push(publicWsId);
  }, 120_000);

  afterAll(async () => {
    for (const sock of openSockets) {
      sock.disconnect();
    }
    if (io) {
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
    if (httpServer?.listening) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    const db = getPrismaClient();
    if (createdWorkspaceIds.length > 0) {
      await db.workspace.deleteMany({ where: { id: { in: createdWorkspaceIds } } });
    }
    if (createdUserIds.length > 0) {
      await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await disconnectDatabase();
  }, 60_000);

  it(
    'rejects missing cookies, disallowed origins, forged JWTs, and revoked sessions',
    async () => {
      // Missing cookie
      const sNoCookie = connectSocket('');
      const errNoCookie = await waitForConnectError(sNoCookie);
      expect(errNoCookie.data?.code ?? errNoCookie.message).toBe('UNAUTHORIZED');

      // Disallowed Origin (polling and websocket)
      const sEvil = connectSocket(ownerCookie, EVIL_ORIGIN);
      const errEvil = await waitForConnectError(sEvil);
      expect(errEvil.message.length).toBeGreaterThan(0);
      expect(sEvil.connected).toBe(false);

      // Malformed / forged JWT
      const sBadJwt = connectSocket(`${ACCESS_COOKIE_NAME}=not-a-valid-jwt`);
      const errBadJwt = await waitForConnectError(sBadJwt);
      expect(errBadJwt.data?.code ?? errBadJwt.message).toBe('INVALID_ACCESS_TOKEN');

      // Valid signature pointing at nonexistent/revoked session
      const forgedSessionJwt = signAccessToken({
        userId: ownerId,
        sessionId: '00000000-0000-4000-8000-000000000000',
      });
      const sRevoked = connectSocket(`${ACCESS_COOKIE_NAME}=${forgedSessionJwt}`);
      const errRevoked = await waitForConnectError(sRevoked);
      expect(errRevoked.data?.code ?? errRevoked.message).toBe('SESSION_REVOKED');
    },
    60_000,
  );

  it(
    'enforces room RBAC, rejects forged room/spoofed payloads & cross-workspace doc IDOR, and refuses Phase 7B/7C events',
    async () => {
      const sOutsider = connectSocket(outsiderCookie);
      await waitForConnect(sOutsider);

      // Outsider denied private workspace
      const deniedPrivate = await emitJoin(sOutsider, {
        workspaceId: privateWsId,
        documentId: privateDocId,
      });
      expect(deniedPrivate.ok).toBe(false);
      expect(deniedPrivate.error).toBe('WORKSPACE_NOT_FOUND');

      // Arbitrary room name / spoofed identity rejected via strict Zod schema
      const forgedRoom = await emitJoin(sOutsider, {
        workspaceId: publicWsId,
        room: `workspace:${privateWsId}`,
        userId: ownerId,
        role: 'OWNER',
      });
      expect(forgedRoom.ok).toBe(false);
      expect(forgedRoom.error).toBe('INVALID_PAYLOAD');

      // Cross-workspace document IDOR rejected (publicWsId + privateDocId)
      const idorDoc = await emitJoin(sOutsider, {
        workspaceId: publicWsId,
        documentId: privateDocId,
      });
      expect(idorDoc.ok).toBe(false);
      expect(idorDoc.error).toBe('DOCUMENT_NOT_FOUND');

      // Outsider can join active PUBLIC workspace read-only as GUEST (cannot spoof EDITING)
      const pubJoin = await emitJoin(sOutsider, {
        workspaceId: publicWsId,
        documentId: publicDocId,
      });
      expect(pubJoin.ok).toBe(true);
      expect(pubJoin.onlineUsers?.[0]).toMatchObject({
        userId: outsiderId,
        role: 'GUEST',
        status: 'VIEWING',
      });

      const statusCoerced = waitForEvent<{ workspaceId: string; onlineUsers: PresenceUserDTO[] }>(
        sOutsider,
        'presence:update',
      );
      sOutsider.emit('presence:status', { workspaceId: publicWsId, status: 'EDITING' });
      const presenceAfter = await statusCoerced;
      expect(presenceAfter.onlineUsers.find((u) => u.userId === outsiderId)?.status).toBe('VIEWING');

      // Spoofed presence:status fields rejected with error:event
      const spoofErr = waitForEvent<{ code: string; refEvent?: string }>(sOutsider, 'error:event', (p) => p.refEvent === 'presence:status');
      sOutsider.emit('presence:status', {
        workspaceId: publicWsId,
        status: 'EDITING',
        userId: ownerId,
        name: 'Fake Admin',
      } as never);
      expect((await spoofErr).code).toBe('INVALID_PAYLOAD');

      // Reserved Phase 7B/7C events explicitly refused
      const opsAck = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
        sOutsider.emit(
          'canvas:ops',
          {
            documentId: publicDocId,
            clientBatchId: '11111111-1111-4111-8111-111111111111',
            baseRevision: 0,
            ops: [],
          },
          resolve,
        );
      });
      expect(opsAck).toEqual({ ok: false, error: 'EVENT_NOT_ENABLED' });

      const cursorRefused = waitForEvent<{ code: string; refEvent?: string }>(
        sOutsider,
        'error:event',
        (p) => p.refEvent === 'cursor:move',
      );
      sOutsider.emit('cursor:move', {
        documentId: publicDocId,
        x: 1,
        y: 2,
        tool: 'SELECT',
        isDrawing: false,
      });
      expect((await cursorRefused).code).toBe('EVENT_NOT_ENABLED');

      // Keep outsider joined for archive eviction test later? Better leave cleanly.
      sOutsider.emit('workspace:leave', { workspaceId: publicWsId });
      sOutsider.disconnect();
    },
    60_000,
  );

  it(
    'tracks multi-tab presence safely, updates role downgrade, evicts removed member & archived GUESTs, and disconnects revoked sessions',
    async () => {
      const sOwner = connectSocket(ownerCookie);
      const sEdTab1 = connectSocket(editorCookie);
      const sEdTab2 = connectSocket(editorCookie);
      const sGuest = connectSocket(outsiderCookie);

      await Promise.all([
        waitForConnect(sOwner),
        waitForConnect(sEdTab1),
        waitForConnect(sEdTab2),
        waitForConnect(sGuest),
      ]);

      // Both join private workspace; editor opens 2 tabs
      expect((await emitJoin(sOwner, { workspaceId: privateWsId, documentId: privateDocId })).ok).toBe(true);
      expect((await emitJoin(sEdTab1, { workspaceId: privateWsId, documentId: privateDocId })).ok).toBe(true);
      const edTab2Ack = await emitJoin(sEdTab2, { workspaceId: privateWsId, documentId: privateDocId });
      expect(edTab2Ack.ok).toBe(true);
      expect(edTab2Ack.onlineUsers?.find((u) => u.userId === editorId)?.connectionCount).toBe(2);

      // Editor switches tab 2 to EDITING -> aggregate becomes EDITING
      const editingUpdate = waitForEvent<{ onlineUsers: PresenceUserDTO[] }>(
        sOwner,
        'presence:update',
        (p) => p.onlineUsers.find((u) => u.userId === editorId)?.status === 'EDITING',
      );
      sEdTab2.emit('presence:status', { workspaceId: privateWsId, status: 'EDITING' });
      await editingUpdate;

      // Disconnect tab 2 -> editor MUST remain online on tab 1 with connectionCount=1 and status=VIEWING
      const tab1Remains = waitForEvent<{ onlineUsers: PresenceUserDTO[] }>(
        sOwner,
        'presence:update',
        (p) => {
          const ed = p.onlineUsers.find((u) => u.userId === editorId);
          return ed !== undefined && ed.connectionCount === 1 && ed.status === 'VIEWING';
        },
      );
      sEdTab2.disconnect();
      await tab1Remains;

      // Re-mark tab 1 EDITING, then owner downgrades EDITOR -> VIEWER: must coerce to VIEWING live
      const edTab1Editing = waitForEvent<{ onlineUsers: PresenceUserDTO[] }>(
        sOwner,
        'presence:update',
        (p) => p.onlineUsers.find((u) => u.userId === editorId)?.status === 'EDITING',
      );
      sEdTab1.emit('presence:status', { workspaceId: privateWsId, status: 'EDITING' });
      await edTab1Editing;

      const downgradePresence = waitForEvent<{ onlineUsers: PresenceUserDTO[] }>(
        sOwner,
        'presence:update',
        (p) => {
          const ed = p.onlineUsers.find((u) => u.userId === editorId);
          return ed?.role === 'VIEWER' && ed?.status === 'VIEWING';
        },
      );
      const roleChangedEvent = waitForEvent<{ action: string; userId: string; role?: string }>(
        sEdTab1,
        'workspace:member_changed',
        (p) => p.action === 'ROLE_CHANGED' && p.userId === editorId,
      );
      const downgradeRes = await agentOwner
        .patch(`/api/workspaces/${privateWsId}/members/${editorId}`)
        .send({ role: 'VIEWER' });
      expect(downgradeRes.status).toBe(200);
      await Promise.all([downgradePresence, roleChangedEvent]);

      // Remove member -> must emit REMOVED, evict from workspace room & remove from presence
      const edRemoved = waitForEvent<{ action: string; userId: string }>(
        sEdTab1,
        'workspace:member_changed',
        (p) => p.action === 'REMOVED' && p.userId === editorId,
      );
      const presenceWithoutEd = waitForEvent<{ onlineUsers: PresenceUserDTO[] }>(
        sOwner,
        'presence:update',
        (p) => !p.onlineUsers.some((u) => u.userId === editorId),
      );
      const removeRes = await agentOwner.delete(`/api/workspaces/${privateWsId}/members/${editorId}`);
      expect(removeRes.status).toBe(200);
      await Promise.all([edRemoved, presenceWithoutEd]);

      // Archive PUBLIC workspace -> evicts GUEST viewer, keeps OWNER read-only VIEWING
      expect((await emitJoin(sOwner, { workspaceId: publicWsId, documentId: otherWsDocId })).ok).toBe(true);
      expect((await emitJoin(sGuest, { workspaceId: publicWsId, documentId: otherWsDocId })).ok).toBe(true);
      const ownerPubEditing = waitForEvent<{ onlineUsers: PresenceUserDTO[] }>(
        sGuest,
        'presence:update',
        (p) => p.onlineUsers.find((u) => u.userId === ownerId)?.status === 'EDITING',
      );
      sOwner.emit('presence:status', { workspaceId: publicWsId, status: 'EDITING' });
      await ownerPubEditing;

      const guestEvicted = waitForEvent<{ code: string }>(
        sGuest,
        'error:event',
        (p) => p.code === 'WORKSPACE_ARCHIVED',
      );
      const ownerArchivedPresence = waitForEvent<{
        workspaceId: string;
        onlineUsers: PresenceUserDTO[];
      }>(
        sOwner,
        'presence:update',
        (p) =>
          p.workspaceId === publicWsId &&
          !p.onlineUsers.some((u) => u.userId === outsiderId) &&
          p.onlineUsers.find((u) => u.userId === ownerId)?.status === 'VIEWING',
      );
      const archiveRes = await agentOwner
        .patch(`/api/workspaces/${publicWsId}`)
        .send({ isArchived: true });
      expect(archiveRes.status).toBe(200);
      await Promise.all([guestEvicted, ownerArchivedPresence]);

      // Logout revokes session -> active socket must receive session:revoked and disconnect immediately
      const revokedMsg = waitForEvent<{ code: string }>(sOwner, 'session:revoked');
      const ownerDisconnected = waitForDisconnect(sOwner);
      const logoutRes = await agentOwner.post('/api/auth/logout');
      expect(logoutRes.status).toBe(200);
      expect((await revokedMsg).code).toBe('SESSION_REVOKED');
      await ownerDisconnected;

      sEdTab1.disconnect();
      sGuest.disconnect();
    },
    120_000,
  );
});
