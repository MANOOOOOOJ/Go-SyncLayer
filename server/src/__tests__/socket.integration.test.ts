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
import {
  assertAllowedTestDatabase,
  createSyntheticTestEmail,
  getSyntheticTestPassword,
} from './helpers/testTargetGuard.js';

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
  let guardPassed = false;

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
    assertAllowedTestDatabase();
    guardPassed = true;
    // Register Express BEFORE Socket.IO attaches so Engine.IO intercepts /socket.io/* polling.
    let getConnectedClients = () => 0;
    const app = createApp(() => getConnectedClients());
    httpServer = http.createServer(app);
    io = createSocketServer(httpServer, { sessionRecheckIntervalMs: 60_000 });
    getConnectedClients = () => io.engine.clientsCount;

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
      const email = createSyntheticTestEmail(`p7a-${label}`);
      const res = await agent.post('/api/auth/register').send({
        name: `P7A ${label}`,
        email,
        password: getSyntheticTestPassword('primary'),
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
    if (!guardPassed) return;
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

      // Phase 7C.2: canvas:ops is enabled — invalid payload, spoofed fields & GUEST writes must be rejected cleanly.
      const invalidOpsAck = await new Promise<{
        ok: boolean;
        error?: string;
        retryable?: boolean;
      }>((resolve) => {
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
      expect(invalidOpsAck.ok).toBe(false);
      expect(invalidOpsAck.error).toBe('INVALID_PAYLOAD');
      expect(invalidOpsAck.retryable).toBe(false);

      const spoofedOpsAck = await new Promise<{
        ok: boolean;
        error?: string;
        retryable?: boolean;
      }>((resolve) => {
        sOutsider.emit(
          'canvas:ops',
          {
            documentId: publicDocId,
            clientBatchId: '11111111-1111-4111-8111-111111111111',
            baseRevision: 0,
            userId: ownerId,
            ops: [
              {
                kind: 'DELETE',
                objectId: '22222222-2222-4222-8222-222222222222',
                baseVersion: 1,
              },
            ],
          } as never,
          resolve,
        );
      });
      expect(spoofedOpsAck.ok).toBe(false);
      expect(spoofedOpsAck.error).toBe('INVALID_PAYLOAD');

      const guestWriteAck = await new Promise<{
        ok: boolean;
        error?: string;
        retryable?: boolean;
      }>((resolve) => {
        sOutsider.emit(
          'canvas:ops',
          {
            documentId: publicDocId,
            clientBatchId: '11111111-1111-4111-8111-111111111111',
            baseRevision: 0,
            ops: [
              {
                kind: 'DELETE',
                objectId: '22222222-2222-4222-8222-222222222222',
                baseVersion: 1,
              },
            ],
          },
          resolve,
        );
      });
      expect(guestWriteAck.ok).toBe(false);
      expect(guestWriteAck.error).toBe('FORBIDDEN');
      expect(guestWriteAck.retryable).toBe(false);

      const notInDocAck = await new Promise<{
        ok: boolean;
        error?: string;
        retryable?: boolean;
      }>((resolve) => {
        sOutsider.emit(
          'canvas:ops',
          {
            documentId: '99999999-9999-4999-8999-999999999999',
            clientBatchId: '11111111-1111-4111-8111-111111111111',
            baseRevision: 0,
            ops: [
              {
                kind: 'DELETE',
                objectId: '22222222-2222-4222-8222-222222222222',
                baseVersion: 1,
              },
            ],
          },
          resolve,
        );
      });
      expect(notInDocAck.ok).toBe(false);
      expect(notInDocAck.error).toBe('NOT_IN_DOCUMENT');
      expect(notInDocAck.retryable).toBe(true);

      // Phase 7B: GUEST is forbidden from broadcasting cursors even on PUBLIC docs
      const cursorForbidden = waitForEvent<{ code: string; refEvent?: string }>(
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
      expect((await cursorForbidden).code).toBe('FORBIDDEN');

      // Keep outsider joined for archive eviction test later? Better leave cleanly.
      sOutsider.emit('workspace:leave', { workspaceId: publicWsId });
      sOutsider.disconnect();
    },
    60_000,
  );

  it(
    'Phase 7B: isolates live cursors & stroke/transform previews per document, enforces RBAC/rate limits, clears on disconnect, and keeps revision unchanged',
    async () => {
      const sOwner = connectSocket(ownerCookie);
      const sEditor = connectSocket(editorCookie);
      const sGuest = connectSocket(outsiderCookie);

      await Promise.all([waitForConnect(sOwner), waitForConnect(sEditor), waitForConnect(sGuest)]);

      expect((await emitJoin(sOwner, { workspaceId: privateWsId, documentId: privateDocId })).ok).toBe(true);
      expect((await emitJoin(sEditor, { workspaceId: privateWsId, documentId: privateDocId })).ok).toBe(true);
      expect((await emitJoin(sGuest, { workspaceId: publicWsId, documentId: publicDocId })).ok).toBe(true);

      // Cursor isolation: editor moves on privateDoc -> owner receives verified metadata; guest on publicDoc receives nothing
      let guestSawPrivateCursor = false;
      const onGuestCursor = () => {
        guestSawPrivateCursor = true;
      };
      sGuest.on('cursor:update', onGuestCursor);

      const ownerGotCursor = waitForEvent<{
        documentId: string;
        userId: string;
        socketId: string;
        name: string;
        x: number;
        y: number;
        isDrawing: boolean;
      }>(sOwner, 'cursor:update');

      sEditor.emit('cursor:move', {
        documentId: privateDocId,
        x: 145.5,
        y: -32,
        tool: 'FREEHAND',
        isDrawing: true,
      });
      const receivedCursor = await ownerGotCursor;
      expect(receivedCursor).toMatchObject({
        documentId: privateDocId,
        userId: editorId,
        socketId: sEditor.id,
        name: 'P7A Editor',
        x: 145.5,
        y: -32,
        isDrawing: true,
      });
      expect(guestSawPrivateCursor).toBe(false);
      sGuest.off('cursor:update', onGuestCursor);

      // Spoofed identity fields & cross-doc injection rejected
      const spoofCursorErr = waitForEvent<{ code: string; refEvent?: string }>(
        sEditor,
        'error:event',
        (p) => p.refEvent === 'cursor:move',
      );
      sEditor.emit('cursor:move', {
        documentId: privateDocId,
        x: 10,
        y: 10,
        tool: 'SELECT',
        isDrawing: false,
        userId: ownerId,
      } as never);
      expect((await spoofCursorErr).code).toBe('INVALID_PAYLOAD');

      const wrongDocErr = waitForEvent<{ code: string; refEvent?: string }>(
        sGuest,
        'error:event',
        (p) => p.refEvent === 'canvas:stroke_preview',
      );
      sGuest.emit('canvas:stroke_preview', {
        documentId: privateDocId,
        strokeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        phase: 'start',
        seq: 1,
        tool: 'FREEHAND',
        points: [0, 0, 10, 10],
        stroke: '#7C3AED',
        strokeWidth: 3,
      });
      expect((await wrongDocErr).code).toBe('NOT_IN_DOCUMENT');

      // Stroke preview lifecycle (start -> update -> end) & oversized rejection
      const strokeId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const ownerSawStrokeStart = waitForEvent<{ phase: string; userId: string; strokeId: string }>(
        sOwner,
        'canvas:stroke_preview',
        (p) => p.strokeId === strokeId && p.phase === 'start',
      );
      sEditor.emit('canvas:stroke_preview', {
        documentId: privateDocId,
        strokeId,
        phase: 'start',
        seq: 1,
        tool: 'FREEHAND',
        points: [10, 20],
        stroke: '#7C3AED',
        strokeWidth: 4,
      });
      expect((await ownerSawStrokeStart).userId).toBe(editorId);

      const badStrokeErr = waitForEvent<{ code: string; refEvent?: string }>(
        sEditor,
        'error:event',
        (p) => p.refEvent === 'canvas:stroke_preview',
      );
      sEditor.emit('canvas:stroke_preview', {
        documentId: privateDocId,
        strokeId,
        phase: 'update',
        seq: 2,
        tool: 'FREEHAND',
        points: new Array(4002).fill(1),
        stroke: '#7C3AED',
        strokeWidth: 4,
      });
      expect((await badStrokeErr).code).toBe('INVALID_PAYLOAD');

      const ownerSawStrokeCancel = waitForEvent<{ phase: string; strokeId: string }>(
        sOwner,
        'canvas:stroke_preview',
        (p) => p.strokeId === strokeId && p.phase === 'cancel',
      );
      sEditor.emit('canvas:stroke_preview', {
        documentId: privateDocId,
        strokeId,
        phase: 'cancel',
        seq: 3,
        tool: 'FREEHAND',
        points: [],
        stroke: '#7C3AED',
        strokeWidth: 4,
      });
      expect((await ownerSawStrokeCancel).phase).toBe('cancel');

      // Transform preview lifecycle + GUEST forbidden
      const guestTransformDenied = waitForEvent<{ code: string; refEvent?: string }>(
        sGuest,
        'error:event',
        (p) => p.refEvent === 'canvas:transform_preview',
      );
      sGuest.emit('canvas:transform_preview', {
        documentId: publicDocId,
        phase: 'start',
        seq: 1,
        items: [{ objectId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', x: 1, y: 2 }],
      });
      expect((await guestTransformDenied).code).toBe('FORBIDDEN');

      const objId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const ownerSawTransform = waitForEvent<{
        phase: string;
        userId: string;
        items: Array<{ objectId: string; x: number; y: number }>;
      }>(sOwner, 'canvas:transform_preview', (p) => p.phase === 'start');
      sEditor.emit('canvas:transform_preview', {
        documentId: privateDocId,
        phase: 'start',
        seq: 1,
        items: [{ objectId: objId, x: 40, y: 60, width: 120, height: 80, rotation: 10 }],
      });
      const trPayload = await ownerSawTransform;
      expect(trPayload.userId).toBe(editorId);
      expect(trPayload.items[0]).toMatchObject({ objectId: objId, x: 40, y: 60 });

      // Disconnect editor WITHOUT sending transform end -> owner MUST receive cursor:remove & canvas:preview_clear
      // Capture socket.id BEFORE disconnect() because socket.io-client clears `.id` synchronously on disconnect.
      const editorSocketId = sEditor.id;
      const cursorRemoved = waitForEvent<{ documentId: string; socketId: string }>(
        sOwner,
        'cursor:remove',
        (p) => p.socketId === editorSocketId,
      );
      const previewCleared = waitForEvent<{ documentId: string; socketId: string }>(
        sOwner,
        'canvas:preview_clear',
        (p) => p.socketId === editorSocketId,
      );
      sEditor.disconnect();
      const [removedPayload, clearedPayload] = await Promise.all([cursorRemoved, previewCleared]);
      expect(removedPayload.documentId).toBe(privateDocId);
      expect(clearedPayload.documentId).toBe(privateDocId);

      // Rate limit check on cursor:move (burst > 30/sec triggers RATE_LIMITED)
      const rateLimited = waitForEvent<{ code: string; refEvent?: string }>(
        sOwner,
        'error:event',
        (p) => p.code === 'RATE_LIMITED' && p.refEvent === 'cursor:move',
      );
      for (let i = 0; i < 40; i++) {
        sOwner.emit('cursor:move', {
          documentId: privateDocId,
          x: i,
          y: i,
          tool: 'SELECT',
          isDrawing: false,
        });
      }
      expect((await rateLimited).code).toBe('RATE_LIMITED');

      // Ensure document revision was NEVER incremented by cursors or previews
      const db = getPrismaClient();
      const docAfter = await db.canvasDocument.findUnique({
        where: { id: privateDocId },
        select: { revision: true },
      });
      expect(docAfter?.revision).toBe(0);

      sOwner.disconnect();
      sGuest.disconnect();
    },
    90_000,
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

      // Re-mark tab 1 EDITING and start an active stroke preview before downgrade
      const edTab1Editing = waitForEvent<{ onlineUsers: PresenceUserDTO[] }>(
        sOwner,
        'presence:update',
        (p) => p.onlineUsers.find((u) => u.userId === editorId)?.status === 'EDITING',
      );
      sEdTab1.emit('presence:status', { workspaceId: privateWsId, status: 'EDITING' });
      await edTab1Editing;

      const downgradeStrokeStart = waitForEvent<{ strokeId: string; phase: string }>(
        sOwner,
        'canvas:stroke_preview',
        (p) => p.phase === 'start',
      );
      sEdTab1.emit('canvas:stroke_preview', {
        documentId: privateDocId,
        strokeId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        phase: 'start',
        seq: 1,
        tool: 'FREEHAND',
        points: [5, 5],
        stroke: '#7C3AED',
        strokeWidth: 3,
      });
      await downgradeStrokeStart;

      // Owner downgrades EDITOR -> VIEWER: must coerce to VIEWING and clear active editing preview live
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
      const downgradePreviewCleared = waitForEvent<{ socketId: string }>(
        sOwner,
        'canvas:preview_clear',
        (p) => p.socketId === sEdTab1.id,
      );
      const downgradeRes = await agentOwner
        .patch(`/api/workspaces/${privateWsId}/members/${editorId}`)
        .send({ role: 'VIEWER' });
      expect(downgradeRes.status).toBe(200);
      await Promise.all([downgradePresence, roleChangedEvent, downgradePreviewCleared]);

      // Downgraded VIEWER cannot publish stroke previews, and cursor isDrawing is coerced to false
      const viewerStrokeDenied = waitForEvent<{ code: string; refEvent?: string }>(
        sEdTab1,
        'error:event',
        (p) => p.refEvent === 'canvas:stroke_preview',
      );
      sEdTab1.emit('canvas:stroke_preview', {
        documentId: privateDocId,
        strokeId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        phase: 'start',
        seq: 1,
        tool: 'FREEHAND',
        points: [1, 1],
        stroke: '#7C3AED',
        strokeWidth: 3,
      });
      expect((await viewerStrokeDenied).code).toBe('FORBIDDEN');

      const viewerCursorCoerced = waitForEvent<{ isDrawing: boolean; userId: string }>(
        sOwner,
        'cursor:update',
        (p) => p.userId === editorId,
      );
      sEdTab1.emit('cursor:move', {
        documentId: privateDocId,
        x: 20,
        y: 30,
        tool: 'FREEHAND',
        isDrawing: true,
      });
      expect((await viewerCursorCoerced).isDrawing).toBe(false);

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

      // Archived workspace blocks OWNER editing previews
      const archivedPreviewErr = waitForEvent<{ code: string; refEvent?: string }>(
        sOwner,
        'error:event',
        (p) => p.refEvent === 'canvas:stroke_preview',
      );
      sOwner.emit('canvas:stroke_preview', {
        documentId: otherWsDocId,
        strokeId: '12121212-1212-4121-8121-121212121212',
        phase: 'start',
        seq: 1,
        tool: 'FREEHAND',
        points: [1, 1],
        stroke: '#7C3AED',
        strokeWidth: 3,
      });
      expect((await archivedPreviewErr).code).toBe('WORKSPACE_ARCHIVED');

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

  it(
    'supports authenticated HTTP long-polling handshake and workspace join (Phase 8D.4)',
    async () => {
      const handshakeRes = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, {
        headers: { Origin: ALLOWED_ORIGIN },
      });
      expect(handshakeRes.status).toBe(200);
      const handshakeText = await handshakeRes.text();
      expect(handshakeText.startsWith('0{')).toBe(true);

      const pollSocket = createClient(baseUrl, {
        transports: ['polling'],
        upgrade: false,
        reconnection: false,
        extraHeaders: {
          Origin: ALLOWED_ORIGIN,
          Cookie: outsiderCookie,
        },
      });
      openSockets.push(pollSocket);
      await waitForConnect(pollSocket);

      const joinAck = await emitJoin(pollSocket, {
        workspaceId: publicWsId,
        documentId: otherWsDocId,
      });
      // publicWsId was archived by the prior test, so GUEST join fails with WORKSPACE_ARCHIVED
      // proving HTTP polling reached authenticated Socket.IO RBAC cleanly (never Express 404).
      expect(joinAck.ok).toBe(false);
      if (!joinAck.ok) {
        expect(joinAck.error).toBe('WORKSPACE_ARCHIVED');
      }
      pollSocket.disconnect();
    },
    60_000,
  );
});
