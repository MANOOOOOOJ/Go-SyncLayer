import type { Server as HttpServer } from 'node:http';
import {
  SYNC_LIMITS,
  canvasOpsPayloadSchema,
  cursorMovePayloadSchema,
  getDocumentRoom,
  getUserRoom,
  getUtf8ByteLength,
  getWorkspaceRoom,
  hasWorkspacePermission,
  presenceStatusPayloadSchema,
  strokePreviewPayloadSchema,
  transformPreviewPayloadSchema,
  workspaceJoinPayloadSchema,
  workspaceLeavePayloadSchema,
  type CanvasOpsAck,
  type CanvasOpsSocketErrorCode,
  type ClientToServerEvents,
  type InterServerEvents,
  type JoinWorkspaceAck,
  type ServerToClientEvents,
  type SocketData,
  type WorkspaceRole,
  type WorkspaceSummaryDTO,
} from '@synclayer/shared';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { getPrismaClient } from '../config/db.js';
import { env } from '../config/env.js';
import { validateActiveSession } from '../middleware/auth.js';
import { consumeSharedCanvasOpsUserLimit } from '../middleware/rateLimiter.js';
import { loadWorkspaceAccess } from '../middleware/workspaceAuth.js';
import { applyCanvasOpsBatch } from '../services/document.service.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';
import type { DrainTracker } from '../utils/shutdown.js';
import { emitCanvasOpsCompleted, emitRateLimitRejected } from '../utils/syncTelemetry.js';
import { PresenceManager } from './presenceManager.js';
import {
  clearRealtimeController,
  registerRealtimeController,
  type RealtimeController,
} from './realtimeBus.js';
import {
  SocketRateLimiter,
  checkSocketOrigin,
  createSocketAuthMiddleware,
} from './socketAuth.js';

export type TypedSocketIOServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

type TypedSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

const SESSION_RECHECK_INTERVAL_MS = 60_000;
const JOIN_RATE_LIMIT_MAX = 20;
const STATUS_RATE_LIMIT_MAX = 60;
const MINUTE_WINDOW_MS = 60_000;
const SECOND_WINDOW_MS = 1_000;
const CURSOR_SOCKET_RATE_MAX = 30;
const CURSOR_DOC_RATE_MAX = 120;
const STROKE_USER_RATE_MAX = 35;
const STROKE_DOC_RATE_MAX = 150;
const TRANSFORM_USER_RATE_MAX = 25;
const TRANSFORM_DOC_RATE_MAX = 120;
const TERMINAL_PREVIEW_RATE_MAX = 15;
const MAX_TRACKED_STROKES_PER_SOCKET_DOC = 16;

interface SocketDocEphemeralState {
  userId: string;
  workspaceId: string;
  hasCursor: boolean;
  activeStrokes: Set<string>;
  hasTransform: boolean;
}

export interface CreateSocketServerOptions {
  /** Overrides periodic DB session re-check interval (used by automated expiry tests). */
  sessionRecheckIntervalMs?: number;
  /** Optional drain tracker to reject new writes/joins and await in-flight canvas:ops during shutdown. */
  drain?: DrainTracker;
}

/**
 * Phase 7A + 7B Socket.IO server:
 * - Strict Origin verification on both HTTP polling (`allowRequest`) and handshake middleware.
 * - Authenticated HTTP-only cookie JWT + DB session revocation verification.
 * - Server-authorized `workspace:<id>` and `document:<id>` rooms (zero arbitrary room joins).
 * - Ephemeral multi-tab presence (`EDITING` / `VIEWING`) with server-controlled identity.
 * - Ephemeral live cursors (`cursor:move`), freehand/shape stroke previews (`canvas:stroke_preview`),
 *   and drag/transform previews (`canvas:transform_preview`) with strict validation, rate limits,
 *   document-room isolation, and full lifecycle cleanup.
 * - Authoritative persistent `canvas:ops` routed through the exact same `applyCanvasOpsBatch`
 *   pipeline as REST `/ops`, with shared per-user + per-doc rate limits and post-commit broadcasts.
 */
export function createSocketServer(
  httpServer: HttpServer,
  options: CreateSocketServerOptions = {},
): TypedSocketIOServer {
  const presenceManager = new PresenceManager();
  const joinLimiter = new SocketRateLimiter(JOIN_RATE_LIMIT_MAX, MINUTE_WINDOW_MS);
  const statusLimiter = new SocketRateLimiter(STATUS_RATE_LIMIT_MAX, MINUTE_WINDOW_MS);
  const cursorSocketLimiter = new SocketRateLimiter(CURSOR_SOCKET_RATE_MAX, SECOND_WINDOW_MS);
  const cursorDocLimiter = new SocketRateLimiter(CURSOR_DOC_RATE_MAX, SECOND_WINDOW_MS);
  const strokeUserLimiter = new SocketRateLimiter(STROKE_USER_RATE_MAX, SECOND_WINDOW_MS);
  const strokeDocLimiter = new SocketRateLimiter(STROKE_DOC_RATE_MAX, SECOND_WINDOW_MS);
  const transformUserLimiter = new SocketRateLimiter(TRANSFORM_USER_RATE_MAX, SECOND_WINDOW_MS);
  const transformDocLimiter = new SocketRateLimiter(TRANSFORM_DOC_RATE_MAX, SECOND_WINDOW_MS);
  const terminalPreviewLimiter = new SocketRateLimiter(TERMINAL_PREVIEW_RATE_MAX, SECOND_WINDOW_MS);
  const canvasOpsDocLimiter = new SocketRateLimiter(
    SYNC_LIMITS.MAX_CANVAS_OPS_DOC_RATE_PER_MIN,
    MINUTE_WINDOW_MS,
  );
  const rateWarnLimiter = new SocketRateLimiter(1, SECOND_WINDOW_MS);

  // Tracks which sockets currently own cursors/previews in which documents for O(1) cleanup.
  const ephemeralTracker = new Map<string, Map<string, SocketDocEphemeralState>>();
  // Guards against async workspace:join finishing after a newer join, leave, or disconnect.
  const socketWorkspaceSeq = new Map<string, Map<string, number>>();

  function nextWorkspaceSeq(socketId: string, workspaceId: string): number {
    let byWs = socketWorkspaceSeq.get(socketId);
    if (!byWs) {
      byWs = new Map();
      socketWorkspaceSeq.set(socketId, byWs);
    }
    const next = (byWs.get(workspaceId) ?? 0) + 1;
    byWs.set(workspaceId, next);
    return next;
  }

  function isCurrentWorkspaceSeq(socketId: string, workspaceId: string, seq: number): boolean {
    return socketWorkspaceSeq.get(socketId)?.get(workspaceId) === seq;
  }

  const recheckIntervalMs = options.sessionRecheckIntervalMs ?? SESSION_RECHECK_INTERVAL_MS;

  const io: TypedSocketIOServer = new SocketIOServer(httpServer, {
    cors: {
      origin: env.allowedOrigins,
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    maxHttpBufferSize: 1_000_000,
    pingInterval: 25_000,
    pingTimeout: 20_000,
    allowRequest: (req, callback) => {
      if (options.drain?.isDraining()) {
        callback('Server is restarting. Please retry shortly.', false);
        return;
      }
      const originCheck = checkSocketOrigin(req.headers);
      if (!originCheck.allowed) {
        callback(originCheck.reason ?? 'Origin not allowed.', false);
        return;
      }
      callback(null, true);
    },
  });

  io.use(createSocketAuthMiddleware());

  function getOrCreateEphemeralEntry(
    socketId: string,
    documentId: string,
    userId: string,
    workspaceId: string,
  ): SocketDocEphemeralState {
    let byDoc = ephemeralTracker.get(socketId);
    if (!byDoc) {
      byDoc = new Map();
      ephemeralTracker.set(socketId, byDoc);
    }
    let entry = byDoc.get(documentId);
    if (!entry) {
      entry = {
        userId,
        workspaceId,
        hasCursor: false,
        activeStrokes: new Set(),
        hasTransform: false,
      };
      byDoc.set(documentId, entry);
    }
    return entry;
  }

  function clearEphemeralsForSocketDoc(
    socketId: string,
    documentId: string,
    optionsClear: { cursors: boolean; previews: boolean },
  ): void {
    const byDoc = ephemeralTracker.get(socketId);
    const entry = byDoc?.get(documentId);
    if (!byDoc || !entry) return;

    const docRoom = getDocumentRoom(documentId);
    if (optionsClear.cursors && entry.hasCursor) {
      entry.hasCursor = false;
      io.to(docRoom).emit('cursor:remove', {
        documentId,
        userId: entry.userId,
        socketId,
      });
    }
    if (optionsClear.previews && (entry.activeStrokes.size > 0 || entry.hasTransform)) {
      entry.activeStrokes.clear();
      entry.hasTransform = false;
      io.to(docRoom).emit('canvas:preview_clear', {
        documentId,
        userId: entry.userId,
        socketId,
      });
    }

    if (!entry.hasCursor && entry.activeStrokes.size === 0 && !entry.hasTransform) {
      byDoc.delete(documentId);
      if (byDoc.size === 0) {
        ephemeralTracker.delete(socketId);
      }
    }
  }

  function clearEphemeralsForSocketWorkspace(
    socketId: string,
    workspaceId: string,
    optionsClear: { cursors: boolean; previews: boolean },
  ): void {
    const byDoc = ephemeralTracker.get(socketId);
    if (!byDoc) return;
    for (const [documentId, entry] of Array.from(byDoc.entries())) {
      if (entry.workspaceId === workspaceId) {
        clearEphemeralsForSocketDoc(socketId, documentId, optionsClear);
      }
    }
  }

  function clearAllEphemeralsForSocket(socketId: string): void {
    const byDoc = ephemeralTracker.get(socketId);
    if (!byDoc) return;
    for (const documentId of Array.from(byDoc.keys())) {
      clearEphemeralsForSocketDoc(socketId, documentId, { cursors: true, previews: true });
    }
    ephemeralTracker.delete(socketId);
  }

  function maybeWarnRateLimited(socket: TypedSocket, refEvent: string): void {
    if (!rateWarnLimiter.consume(`${socket.id}:${refEvent}`)) return;
    socket.emit('error:event', {
      code: 'RATE_LIMITED',
      message: `Too many ${refEvent} events. Please slow down.`,
      refEvent,
    });
  }

  function leaveWorkspaceRooms(socket: TypedSocket, workspaceId: string): void {
    nextWorkspaceSeq(socket.id, workspaceId);
    clearEphemeralsForSocketWorkspace(socket.id, workspaceId, { cursors: true, previews: true });
    socket.leave(getWorkspaceRoom(workspaceId));
    socket.data.joinedWorkspaces.delete(workspaceId);

    for (const [docId, mappedWsId] of Array.from(socket.data.joinedDocuments.entries())) {
      if (mappedWsId === workspaceId) {
        socket.leave(getDocumentRoom(docId));
        socket.data.joinedDocuments.delete(docId);
      }
    }
  }

  function emitPresence(workspaceId: string): void {
    const onlineUsers = presenceManager.getWorkspaceUsers(workspaceId);
    io.to(getWorkspaceRoom(workspaceId)).emit('presence:update', {
      workspaceId,
      onlineUsers,
    });
  }

  function revokeAndDisconnect(socket: TypedSocket, code: string, message: string): void {
    socket.emit('session:revoked', { code, message });
    socket.disconnect(true);
  }

  async function ensureSessionStillActive(socket: TypedSocket): Promise<boolean> {
    if (Date.now() >= socket.data.sessionExpiresAt) {
      revokeAndDisconnect(
        socket,
        'SESSION_EXPIRED',
        'Your session has expired. Please sign in again.',
      );
      return false;
    }
    const active = await validateActiveSession(socket.data.sessionId, socket.data.userId);
    if (!active) {
      revokeAndDisconnect(
        socket,
        'SESSION_REVOKED',
        'Session is no longer active. Please sign in again.',
      );
      return false;
    }
    socket.data.sessionExpiresAt = active.expiresAt.getTime();
    return true;
  }

  const controller: RealtimeController = {
    async disconnectRevokedSessions(sessionIds, code = 'SESSION_REVOKED') {
      const revokedSet = new Set(sessionIds);
      const sockets = await io.fetchSockets();
      for (const s of sockets) {
        if (revokedSet.has(s.data.sessionId)) {
          s.emit('session:revoked', {
            code,
            message: 'Session is no longer active. Please sign in again.',
          });
          s.disconnect(true);
        }
      }
    },

    async disconnectRevokedUser(userId, code = 'SESSION_REVOKED') {
      const sockets = await io.in(getUserRoom(userId)).fetchSockets();
      for (const s of sockets) {
        s.emit('session:revoked', {
          code,
          message: 'All sessions were signed out. Please sign in again.',
        });
        s.disconnect(true);
      }
    },

    async evictUserFromWorkspace(workspaceId, userId, action) {
      const { evictedSocketIds } = presenceManager.evictUser(workspaceId, userId);
      for (const socketId of evictedSocketIds) {
        clearEphemeralsForSocketWorkspace(socketId, workspaceId, {
          cursors: true,
          previews: true,
        });
      }
      const evictedSet = new Set(evictedSocketIds);
      const sockets = await io.in(getUserRoom(userId)).fetchSockets();
      for (const s of sockets) {
        const shouldEvict = evictedSet.has(s.id) || s.data.joinedWorkspaces.has(workspaceId);
        if (!shouldEvict) continue;
        clearEphemeralsForSocketWorkspace(s.id, workspaceId, { cursors: true, previews: true });
        s.emit('workspace:member_changed', { workspaceId, action, userId });
        s.leave(getWorkspaceRoom(workspaceId));
        s.data.joinedWorkspaces.delete(workspaceId);
        for (const [docId, mappedWsId] of Array.from(s.data.joinedDocuments.entries())) {
          if (mappedWsId === workspaceId) {
            s.leave(getDocumentRoom(docId));
            s.data.joinedDocuments.delete(docId);
          }
        }
      }
      io.to(getWorkspaceRoom(workspaceId)).emit('workspace:member_changed', {
        workspaceId,
        action,
        userId,
      });
      emitPresence(workspaceId);
    },

    async notifyWorkspaceRoleChanged(workspaceId, userId, role: WorkspaceRole) {
      const canWrite = hasWorkspacePermission(role, 'canvas:write');
      presenceManager.updateRole(workspaceId, userId, role, canWrite);
      if (!canWrite) {
        // Immediately drop active stroke/transform previews for downgraded user.
        for (const [socketId, byDoc] of Array.from(ephemeralTracker.entries())) {
          for (const [documentId, entry] of Array.from(byDoc.entries())) {
            if (entry.workspaceId === workspaceId && entry.userId === userId) {
              clearEphemeralsForSocketDoc(socketId, documentId, { cursors: false, previews: true });
            }
          }
        }
      }
      io.to(getWorkspaceRoom(workspaceId)).emit('workspace:member_changed', {
        workspaceId,
        action: 'ROLE_CHANGED',
        userId,
        role,
      });
      io.to(getUserRoom(userId)).emit('workspace:member_changed', {
        workspaceId,
        action: 'ROLE_CHANGED',
        userId,
        role,
      });
      emitPresence(workspaceId);
    },

    async notifyWorkspaceUpdated(workspaceId, summary: WorkspaceSummaryDTO) {
      let evictedSocketIds: string[] = [];
      if (summary.isArchived) {
        const archived = presenceManager.applyWorkspaceArchived(workspaceId);
        evictedSocketIds = archived.evictedSocketIds;
        // Clear ALL editing previews in this archived workspace immediately.
        for (const [socketId, byDoc] of Array.from(ephemeralTracker.entries())) {
          for (const [documentId, entry] of Array.from(byDoc.entries())) {
            if (entry.workspaceId === workspaceId) {
              clearEphemeralsForSocketDoc(socketId, documentId, { cursors: false, previews: true });
            }
          }
        }
      } else if (summary.visibility !== 'PUBLIC') {
        const restricted = presenceManager.evictGuests(workspaceId);
        evictedSocketIds = restricted.evictedSocketIds;
      } else {
        presenceManager.applyWorkspaceUnarchived(workspaceId, (role) =>
          role === 'GUEST' ? false : hasWorkspacePermission(role, 'canvas:write'),
        );
      }

      if (evictedSocketIds.length > 0) {
        for (const socketId of evictedSocketIds) {
          clearEphemeralsForSocketWorkspace(socketId, workspaceId, {
            cursors: true,
            previews: true,
          });
        }
        const evictedSet = new Set(evictedSocketIds);
        const sockets = await io.in(getWorkspaceRoom(workspaceId)).fetchSockets();
        for (const s of sockets) {
          if (!evictedSet.has(s.id)) continue;
          s.emit('error:event', {
            code: summary.isArchived ? 'WORKSPACE_ARCHIVED' : 'ACCESS_REVOKED',
            message: summary.isArchived
              ? 'This workspace has been archived.'
              : 'This workspace is no longer publicly accessible.',
            refEvent: 'workspace:updated',
          });
          s.leave(getWorkspaceRoom(workspaceId));
          s.data.joinedWorkspaces.delete(workspaceId);
          for (const [docId, mappedWsId] of Array.from(s.data.joinedDocuments.entries())) {
            if (mappedWsId === workspaceId) {
              s.leave(getDocumentRoom(docId));
              s.data.joinedDocuments.delete(docId);
            }
          }
        }
      }

      io.to(getWorkspaceRoom(workspaceId)).emit('workspace:updated', summary);
      emitPresence(workspaceId);
    },

    async notifyWorkspaceDeleted(workspaceId) {
      const evictedSocketIds = presenceManager.clearWorkspace(workspaceId);
      for (const socketId of evictedSocketIds) {
        clearEphemeralsForSocketWorkspace(socketId, workspaceId, {
          cursors: true,
          previews: true,
        });
      }
      const sockets = await io.in(getWorkspaceRoom(workspaceId)).fetchSockets();
      for (const s of sockets) {
        clearEphemeralsForSocketWorkspace(s.id, workspaceId, { cursors: true, previews: true });
        s.emit('error:event', {
          code: 'WORKSPACE_DELETED',
          message: 'This workspace has been deleted.',
          refEvent: 'workspace:deleted',
        });
        s.leave(getWorkspaceRoom(workspaceId));
        s.data.joinedWorkspaces.delete(workspaceId);
        for (const [docId, mappedWsId] of Array.from(s.data.joinedDocuments.entries())) {
          if (mappedWsId === workspaceId) {
            s.leave(getDocumentRoom(docId));
            s.data.joinedDocuments.delete(docId);
          }
        }
      }
    },

    broadcastCanvasOpsApplied(payload, excludeSocketId) {
      const docRoom = getDocumentRoom(payload.documentId);
      if (excludeSocketId) {
        io.to(docRoom).except(excludeSocketId).emit('canvas:ops_applied', payload);
      } else {
        io.to(docRoom).emit('canvas:ops_applied', payload);
      }
    },

    broadcastCanvasSyncRequired(payload) {
      io.to(getDocumentRoom(payload.documentId)).emit('canvas:sync_required', payload);
    },
  };

  registerRealtimeController(controller);

  io.on('connection', (socket) => {
    socket.join(getUserRoom(socket.data.userId));
    logger.info('Socket client authenticated', {
      socketId: socket.id,
    });

    let recheckTimer: NodeJS.Timeout | null = null;
    const scheduleNextRecheck = () => {
      if (!socket.connected) return;
      const msUntilExpiry = Math.max(0, socket.data.sessionExpiresAt - Date.now());
      const delay = Math.min(recheckIntervalMs, Math.max(50, msUntilExpiry));
      recheckTimer = setTimeout(() => {
        void (async () => {
          if (!socket.connected) return;
          try {
            const ok = await ensureSessionStillActive(socket);
            if (ok) scheduleNextRecheck();
          } catch (error) {
            logger.error('Socket session recheck failed', {
              socketId: socket.id,
              errorName: error instanceof Error ? error.name : 'UnknownError',
            });
            scheduleNextRecheck();
          }
        })();
      }, delay);
      recheckTimer.unref();
    };
    scheduleNextRecheck();

    socket.on('workspace:join', (rawPayload, ack) => {
      const reply = (res: JoinWorkspaceAck) => {
        if (typeof ack === 'function') ack(res);
      };

      if (options.drain?.isDraining()) {
        reply({ ok: false, error: 'SERVER_DRAINING' });
        return;
      }

      void (async () => {
        try {
          if (!joinLimiter.consume(socket.data.userId)) {
            reply({ ok: false, error: 'RATE_LIMITED' });
            socket.emit('error:event', {
              code: 'RATE_LIMITED',
              message: 'Too many workspace join requests. Please slow down.',
              refEvent: 'workspace:join',
            });
            return;
          }

          const parsed = workspaceJoinPayloadSchema.safeParse(rawPayload);
          if (!parsed.success) {
            reply({ ok: false, error: 'INVALID_PAYLOAD' });
            return;
          }

          const active = await ensureSessionStillActive(socket);
          if (!active) {
            reply({ ok: false, error: 'SESSION_REVOKED' });
            return;
          }

          const { workspaceId, documentId } = parsed.data;
          const joinSeq = nextWorkspaceSeq(socket.id, workspaceId);
          const access = await loadWorkspaceAccess(workspaceId, socket.data.userId);
          if (!socket.connected || !isCurrentWorkspaceSeq(socket.id, workspaceId, joinSeq)) {
            reply({ ok: false, error: 'JOIN_SUPERSEDED' });
            return;
          }
          if (!access) {
            reply({ ok: false, error: 'WORKSPACE_NOT_FOUND' });
            return;
          }

          const { workspace, role } = access;
          if (!role && (workspace.isArchived || workspace.visibility !== 'PUBLIC')) {
            reply({ ok: false, error: 'WORKSPACE_NOT_FOUND' });
            return;
          }

          if (!hasWorkspacePermission(role, 'workspace:read', workspace.visibility)) {
            reply({ ok: false, error: 'FORBIDDEN' });
            return;
          }

          const db = getPrismaClient();
          let resolvedDoc: { id: string; revision: number } | null = null;
          if (documentId) {
            resolvedDoc = await db.canvasDocument.findFirst({
              where: { id: documentId, workspaceId },
              select: { id: true, revision: true },
            });
            if (!resolvedDoc) {
              reply({ ok: false, error: 'DOCUMENT_NOT_FOUND' });
              return;
            }
          } else {
            resolvedDoc = await db.canvasDocument.findFirst({
              where: { workspaceId },
              orderBy: { createdAt: 'asc' },
              select: { id: true, revision: true },
            });
          }

          const canWrite =
            !workspace.isArchived &&
            hasWorkspacePermission(role, 'canvas:write', workspace.visibility);

          if (!socket.connected || !isCurrentWorkspaceSeq(socket.id, workspaceId, joinSeq)) {
            reply({ ok: false, error: 'JOIN_SUPERSEDED' });
            return;
          }

          // Clear cursors/previews and leave prior document room when switching documents.
          for (const [existingDocId, mappedWsId] of Array.from(
            socket.data.joinedDocuments.entries(),
          )) {
            if (mappedWsId === workspaceId && existingDocId !== documentId) {
              clearEphemeralsForSocketDoc(socket.id, existingDocId, {
                cursors: true,
                previews: true,
              });
              socket.leave(getDocumentRoom(existingDocId));
              socket.data.joinedDocuments.delete(existingDocId);
            }
          }

          await socket.join(getWorkspaceRoom(workspaceId));
          socket.data.joinedWorkspaces.add(workspaceId);
          if (documentId && resolvedDoc) {
            await socket.join(getDocumentRoom(resolvedDoc.id));
            socket.data.joinedDocuments.set(resolvedDoc.id, workspaceId);
          }

          const onlineUsers = presenceManager.join({
            workspaceId,
            socketId: socket.id,
            userId: socket.data.userId,
            name: socket.data.userName,
            avatarUrl: socket.data.avatarUrl,
            role: role ?? 'GUEST',
            canWrite,
            isArchived: workspace.isArchived,
            documentId: documentId && resolvedDoc ? resolvedDoc.id : null,
            status: 'VIEWING',
          });

          io.to(getWorkspaceRoom(workspaceId)).emit('presence:update', {
            workspaceId,
            onlineUsers,
          });

          reply({
            ok: true,
            documentId: resolvedDoc?.id,
            revision: resolvedDoc?.revision,
            onlineUsers,
          });
        } catch (error) {
          logger.error('workspace:join failed', {
            socketId: socket.id,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });
          reply({ ok: false, error: 'JOIN_FAILED' });
        }
      })();
    });

    socket.on('workspace:leave', (rawPayload) => {
      const parsed = workspaceLeavePayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit('error:event', {
          code: 'INVALID_PAYLOAD',
          message: 'Invalid workspace leave payload.',
          refEvent: 'workspace:leave',
        });
        return;
      }

      const { workspaceId } = parsed.data;
      leaveWorkspaceRooms(socket, workspaceId);
      const result = presenceManager.leave(workspaceId, socket.id);
      if (result) {
        io.to(getWorkspaceRoom(workspaceId)).emit('presence:update', {
          workspaceId,
          onlineUsers: result.onlineUsers,
        });
      }
    });

    socket.on('presence:status', (rawPayload) => {
      if (!statusLimiter.consume(socket.data.userId)) {
        socket.emit('error:event', {
          code: 'RATE_LIMITED',
          message: 'Too many presence updates. Please slow down.',
          refEvent: 'presence:status',
        });
        return;
      }

      const parsed = presenceStatusPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit('error:event', {
          code: 'INVALID_PAYLOAD',
          message: 'Invalid presence status payload.',
          refEvent: 'presence:status',
        });
        return;
      }

      const { workspaceId, status } = parsed.data;
      if (!socket.data.joinedWorkspaces.has(workspaceId)) {
        socket.emit('error:event', {
          code: 'NOT_IN_WORKSPACE',
          message: 'Join the workspace before updating presence status.',
          refEvent: 'presence:status',
        });
        return;
      }

      const updated = presenceManager.setStatus(workspaceId, socket.id, socket.data.userId, status);
      if (updated) {
        if (updated.appliedStatus === 'VIEWING') {
          clearEphemeralsForSocketWorkspace(socket.id, workspaceId, {
            cursors: false,
            previews: true,
          });
        }
        io.to(getWorkspaceRoom(workspaceId)).emit('presence:update', {
          workspaceId,
          onlineUsers: updated.onlineUsers,
        });
      }
    });

    // ---------- Phase 7B: Ephemeral Live Cursors (world coordinates, zero DB writes) ----------
    socket.on('cursor:move', (rawPayload) => {
      const parsed = cursorMovePayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit('error:event', {
          code: 'INVALID_PAYLOAD',
          message: 'Invalid cursor payload.',
          refEvent: 'cursor:move',
        });
        return;
      }

      const { documentId, x, y, tool, isDrawing } = parsed.data;
      const workspaceId = socket.data.joinedDocuments.get(documentId);
      if (!workspaceId) {
        socket.emit('error:event', {
          code: 'NOT_IN_DOCUMENT',
          message: 'Join the document before sending cursor updates.',
          refEvent: 'cursor:move',
        });
        return;
      }

      const access = presenceManager.getSocketAccess(workspaceId, socket.id);
      if (
        !access ||
        access.role === 'GUEST' ||
        !hasWorkspacePermission(access.role, 'cursor:emit')
      ) {
        socket.emit('error:event', {
          code: 'FORBIDDEN',
          message: 'You do not have permission to broadcast cursors in this document.',
          refEvent: 'cursor:move',
        });
        return;
      }

      if (
        !cursorSocketLimiter.consume(socket.id) ||
        !cursorDocLimiter.consume(documentId)
      ) {
        emitRateLimitRejected({ scope: 'cursor', transport: 'socket' });
        maybeWarnRateLimited(socket, 'cursor:move');
        return;
      }

      const entry = getOrCreateEphemeralEntry(socket.id, documentId, access.userId, workspaceId);
      entry.hasCursor = true;

      // Volatile emit prevents stale cursor frames from clogging reliable socket traffic.
      socket.volatile.to(getDocumentRoom(documentId)).emit('cursor:update', {
        documentId,
        userId: access.userId,
        socketId: socket.id,
        name: access.name,
        avatarUrl: access.avatarUrl,
        color: access.color,
        x,
        y,
        tool,
        isDrawing: access.canWrite && !access.isArchived ? isDrawing : false,
      });
    });

    // ---------- Phase 7B: Ephemeral Stroke Previews (zero DB writes) ----------
    socket.on('canvas:stroke_preview', (rawPayload) => {
      const parsed = strokePreviewPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit('error:event', {
          code: 'INVALID_PAYLOAD',
          message: 'Invalid stroke preview payload.',
          refEvent: 'canvas:stroke_preview',
        });
        return;
      }

      const data = parsed.data;
      const workspaceId = socket.data.joinedDocuments.get(data.documentId);
      if (!workspaceId) {
        socket.emit('error:event', {
          code: 'NOT_IN_DOCUMENT',
          message: 'Join the document before publishing stroke previews.',
          refEvent: 'canvas:stroke_preview',
        });
        return;
      }

      const access = presenceManager.getSocketAccess(workspaceId, socket.id);
      if (!access || access.role === 'GUEST' || !hasWorkspacePermission(access.role, 'canvas:write')) {
        socket.emit('error:event', {
          code: 'FORBIDDEN',
          message: 'You do not have permission to publish editing previews.',
          refEvent: 'canvas:stroke_preview',
        });
        return;
      }
      if (access.isArchived || !access.canWrite) {
        socket.emit('error:event', {
          code: 'WORKSPACE_ARCHIVED',
          message: 'This workspace is read-only.',
          refEvent: 'canvas:stroke_preview',
        });
        return;
      }

      const isTerminal = data.phase === 'end' || data.phase === 'cancel';
      if (isTerminal) {
        if (!terminalPreviewLimiter.consume(socket.id)) {
          emitRateLimitRejected({ scope: 'stroke', transport: 'socket' });
          maybeWarnRateLimited(socket, 'canvas:stroke_preview');
          return;
        }
      } else if (
        !strokeUserLimiter.consume(access.userId) ||
        !strokeDocLimiter.consume(data.documentId)
      ) {
        emitRateLimitRejected({ scope: 'stroke', transport: 'socket' });
        maybeWarnRateLimited(socket, 'canvas:stroke_preview');
        return;
      }

      const entry = getOrCreateEphemeralEntry(socket.id, data.documentId, access.userId, workspaceId);
      if (isTerminal) {
        entry.activeStrokes.delete(data.strokeId);
      } else {
        if (
          !entry.activeStrokes.has(data.strokeId) &&
          entry.activeStrokes.size >= MAX_TRACKED_STROKES_PER_SOCKET_DOC
        ) {
          emitRateLimitRejected({ scope: 'stroke', transport: 'socket' });
          socket.emit('error:event', {
            code: 'RATE_LIMITED',
            message: 'Too many concurrent stroke previews.',
            refEvent: 'canvas:stroke_preview',
          });
          return;
        }
        entry.activeStrokes.add(data.strokeId);
      }

      const outbound = {
        ...data,
        userId: access.userId,
        socketId: socket.id,
        name: access.name,
        color: access.color,
      };
      const docRoom = getDocumentRoom(data.documentId);
      if (data.phase === 'update') {
        socket.volatile.to(docRoom).emit('canvas:stroke_preview', outbound);
      } else {
        socket.to(docRoom).emit('canvas:stroke_preview', outbound);
      }
    });

    // ---------- Phase 7B: Ephemeral Drag & Transform Previews (zero DB writes) ----------
    socket.on('canvas:transform_preview', (rawPayload) => {
      const parsed = transformPreviewPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit('error:event', {
          code: 'INVALID_PAYLOAD',
          message: 'Invalid transform preview payload.',
          refEvent: 'canvas:transform_preview',
        });
        return;
      }

      const data = parsed.data;
      const workspaceId = socket.data.joinedDocuments.get(data.documentId);
      if (!workspaceId) {
        socket.emit('error:event', {
          code: 'NOT_IN_DOCUMENT',
          message: 'Join the document before publishing transform previews.',
          refEvent: 'canvas:transform_preview',
        });
        return;
      }

      const access = presenceManager.getSocketAccess(workspaceId, socket.id);
      if (!access || access.role === 'GUEST' || !hasWorkspacePermission(access.role, 'canvas:write')) {
        socket.emit('error:event', {
          code: 'FORBIDDEN',
          message: 'You do not have permission to publish transform previews.',
          refEvent: 'canvas:transform_preview',
        });
        return;
      }
      if (access.isArchived || !access.canWrite) {
        socket.emit('error:event', {
          code: 'WORKSPACE_ARCHIVED',
          message: 'This workspace is read-only.',
          refEvent: 'canvas:transform_preview',
        });
        return;
      }

      const isTerminal = data.phase === 'end' || data.phase === 'cancel';
      if (isTerminal) {
        if (!terminalPreviewLimiter.consume(socket.id)) {
          emitRateLimitRejected({ scope: 'transform', transport: 'socket' });
          maybeWarnRateLimited(socket, 'canvas:transform_preview');
          return;
        }
      } else if (
        !transformUserLimiter.consume(access.userId) ||
        !transformDocLimiter.consume(data.documentId)
      ) {
        emitRateLimitRejected({ scope: 'transform', transport: 'socket' });
        maybeWarnRateLimited(socket, 'canvas:transform_preview');
        return;
      }

      const entry = getOrCreateEphemeralEntry(socket.id, data.documentId, access.userId, workspaceId);
      entry.hasTransform = !isTerminal;

      const outbound = {
        ...data,
        userId: access.userId,
        socketId: socket.id,
        name: access.name,
        color: access.color,
      };
      const docRoom = getDocumentRoom(data.documentId);
      if (data.phase === 'update') {
        socket.volatile.to(docRoom).emit('canvas:transform_preview', outbound);
      } else {
        socket.to(docRoom).emit('canvas:transform_preview', outbound);
      }
    });

    // ---------- Phase 7C.2: Authoritative Persistent Canvas Operations ----------
    socket.on('canvas:ops', (rawPayload, ack) => {
      const reply = (res: CanvasOpsAck) => {
        if (typeof ack === 'function') ack(res);
      };

      const releaseOp = options.drain ? options.drain.tryEnter() : () => {};
      if (!releaseOp) {
        const rawOps =
          rawPayload && typeof rawPayload === 'object' && 'ops' in rawPayload
            ? (rawPayload as { ops?: unknown }).ops
            : undefined;
        emitCanvasOpsCompleted({
          transport: 'socket',
          outcome: 'draining',
          durationMs: 0,
          opCount: Array.isArray(rawOps) ? Math.min(rawOps.length, 1000) : 0,
          acceptedCount: 0,
          rejectedCount: 0,
          isCompact: false,
          errorCode: 'SERVER_DRAINING',
        });
        reply({
          ok: false,
          error: 'SERVER_DRAINING',
          message: 'Server is restarting. Please retry shortly.',
          retryable: true,
        });
        return;
      }

      void (async () => {
        try {
          let serializedBytes = 0;
          try {
            serializedBytes = getUtf8ByteLength(JSON.stringify(rawPayload));
          } catch {
            reply({
              ok: false,
              error: 'INVALID_PAYLOAD',
              message: 'Canvas operation payload is not serializable.',
              retryable: false,
            });
            return;
          }

          if (serializedBytes > SYNC_LIMITS.MAX_OPS_PAYLOAD_BYTES) {
            reply({
              ok: false,
              error: 'PAYLOAD_TOO_LARGE',
              message: 'Canvas operation batch exceeds the 512 KB limit.',
              retryable: false,
            });
            return;
          }

          const parsed = canvasOpsPayloadSchema.safeParse(rawPayload);
          if (!parsed.success) {
            reply({
              ok: false,
              error: 'INVALID_PAYLOAD',
              message: 'Invalid canvas operation payload.',
              retryable: false,
            });
            return;
          }

          const data = parsed.data;
          const active = await ensureSessionStillActive(socket);
          if (!active) {
            reply({
              ok: false,
              error: 'SESSION_REVOKED',
              message: 'Session is no longer active. Please sign in again.',
              retryable: false,
            });
            return;
          }

          // Resolve workspace strictly from server-verified joinedDocuments (never client-supplied).
          const workspaceId = socket.data.joinedDocuments.get(data.documentId);
          if (!workspaceId) {
            reply({
              ok: false,
              error: 'NOT_IN_DOCUMENT',
              message: 'Join the document before submitting canvas edits.',
              retryable: true,
            });
            return;
          }

          // Revalidate DB membership, role, visibility & archive status on every persistent write.
          const access = await loadWorkspaceAccess(workspaceId, socket.data.userId);
          if (!access) {
            reply({
              ok: false,
              error: 'WORKSPACE_NOT_FOUND',
              message: 'Workspace not found.',
              retryable: false,
            });
            return;
          }

          const { workspace, role } = access;
          if (!role && (workspace.isArchived || workspace.visibility !== 'PUBLIC')) {
            reply({
              ok: false,
              error: 'WORKSPACE_NOT_FOUND',
              message: 'Workspace not found.',
              retryable: false,
            });
            return;
          }

          if (!hasWorkspacePermission(role, 'canvas:write', workspace.visibility)) {
            reply({
              ok: false,
              error: 'FORBIDDEN',
              message: 'You do not have permission to edit this board.',
              retryable: false,
            });
            return;
          }

          if (workspace.isArchived) {
            reply({
              ok: false,
              error: 'WORKSPACE_ARCHIVED',
              message: 'This workspace is archived. Restore it before making changes.',
              retryable: false,
            });
            return;
          }

          // Shared per-user limit (prevents double-dipping REST + Socket) + per-document limit.
          const userLimit = consumeSharedCanvasOpsUserLimit(socket.data.userId);
          if (!userLimit.allowed) {
            emitRateLimitRejected({ scope: 'user_ops', transport: 'socket' });
            maybeWarnRateLimited(socket, 'canvas:ops');
            reply({
              ok: false,
              error: 'RATE_LIMITED',
              message: 'Too many canvas updates. Please pause briefly and try again.',
              retryable: true,
            });
            return;
          }
          if (!canvasOpsDocLimiter.consume(data.documentId)) {
            emitRateLimitRejected({ scope: 'doc_ops', transport: 'socket' });
            maybeWarnRateLimited(socket, 'canvas:ops');
            reply({
              ok: false,
              error: 'RATE_LIMITED',
              message: 'Too many canvas updates. Please pause briefly and try again.',
              retryable: true,
            });
            return;
          }

          const result = await applyCanvasOpsBatch(
            workspaceId,
            data.documentId,
            socket.data.userId,
            workspace.isArchived,
            {
              clientBatchId: data.clientBatchId,
              baseRevision: data.baseRevision,
              ops: data.ops,
            },
            {
              source: 'socket',
              excludeSocketId: socket.id,
            },
          );

          reply({ ok: true, data: result });
        } catch (error) {
          if (error instanceof AppError) {
            const mappedCode: CanvasOpsSocketErrorCode =
              error.code === 'WORKSPACE_NOT_FOUND' ||
              error.code === 'DOCUMENT_NOT_FOUND' ||
              error.code === 'WORKSPACE_ARCHIVED' ||
              error.code === 'IDEMPOTENCY_KEY_REUSED' ||
              error.code === 'FORBIDDEN'
                ? error.code
                : 'INTERNAL_ERROR';
            reply({
              ok: false,
              error: mappedCode,
              message: error.message,
              retryable: mappedCode === 'INTERNAL_ERROR',
            });
            return;
          }

          logger.error('Socket canvas:ops failed', {
            socketId: socket.id,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });
          reply({
            ok: false,
            error: 'INTERNAL_ERROR',
            message: 'Unable to save canvas operations right now.',
            retryable: true,
          });
        } finally {
          releaseOp();
        }
      })();
    });

    socket.on('disconnecting', () => {
      clearAllEphemeralsForSocket(socket.id);
      const leftResults = presenceManager.leaveAll(socket.id);
      for (const result of leftResults) {
        io.to(getWorkspaceRoom(result.workspaceId)).emit('presence:update', {
          workspaceId: result.workspaceId,
          onlineUsers: result.onlineUsers,
        });
      }
    });

    socket.on('disconnect', (reason) => {
      if (recheckTimer) {
        clearTimeout(recheckTimer);
        recheckTimer = null;
      }
      clearAllEphemeralsForSocket(socket.id);
      socket.data.joinedWorkspaces.clear();
      socket.data.joinedDocuments.clear();
      socketWorkspaceSeq.delete(socket.id);
      logger.info('Socket client disconnected', {
        socketId: socket.id,
        reason,
      });
    });
  });

  const origClose = io.close.bind(io);
  io.close = (fn?: (err?: Error) => void) => {
    clearRealtimeController(controller);
    joinLimiter.clear();
    statusLimiter.clear();
    cursorSocketLimiter.clear();
    cursorDocLimiter.clear();
    strokeUserLimiter.clear();
    strokeDocLimiter.clear();
    transformUserLimiter.clear();
    transformDocLimiter.clear();
    terminalPreviewLimiter.clear();
    canvasOpsDocLimiter.clear();
    rateWarnLimiter.clear();
    ephemeralTracker.clear();
    socketWorkspaceSeq.clear();
    return origClose(fn);
  };

  return io;
}
