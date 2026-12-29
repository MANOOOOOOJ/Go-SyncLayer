import type { Server as HttpServer } from 'node:http';
import {
  getDocumentRoom,
  getUserRoom,
  getWorkspaceRoom,
  hasWorkspacePermission,
  presenceStatusPayloadSchema,
  workspaceJoinPayloadSchema,
  workspaceLeavePayloadSchema,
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
import { loadWorkspaceAccess } from '../middleware/workspaceAuth.js';
import { logger } from '../utils/logger.js';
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
const RATE_LIMIT_WINDOW_MS = 60_000;

export interface CreateSocketServerOptions {
  /** Overrides periodic DB session re-check interval (used by automated expiry tests). */
  sessionRecheckIntervalMs?: number;
}

/**
 * Phase 7A Socket.IO server:
 * - Strict Origin verification on both HTTP polling (`allowRequest`) and handshake middleware.
 * - Authenticated HTTP-only cookie JWT + DB session revocation verification.
 * - Server-authorized `workspace:<id>` and `document:<id>` rooms (zero arbitrary room joins).
 * - Ephemeral multi-tab presence (`EDITING` / `VIEWING`) with server-controlled identity.
 * - Explicit refusal of Phase 7B/7C reserved events (`cursor:move`, `canvas:stroke_preview`, `canvas:ops`).
 */
export function createSocketServer(
  httpServer: HttpServer,
  options: CreateSocketServerOptions = {},
): TypedSocketIOServer {
  const presenceManager = new PresenceManager();
  const joinLimiter = new SocketRateLimiter(JOIN_RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);
  const statusLimiter = new SocketRateLimiter(STATUS_RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);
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
      const originCheck = checkSocketOrigin(req.headers);
      if (!originCheck.allowed) {
        callback(originCheck.reason ?? 'Origin not allowed.', false);
        return;
      }
      callback(null, true);
    },
  });

  io.use(createSocketAuthMiddleware());

  function leaveWorkspaceRooms(socket: TypedSocket, workspaceId: string): void {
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
      revokeAndDisconnect(socket, 'SESSION_EXPIRED', 'Your session has expired. Please sign in again.');
      return false;
    }
    const active = await validateActiveSession(socket.data.sessionId, socket.data.userId);
    if (!active) {
      revokeAndDisconnect(socket, 'SESSION_REVOKED', 'Session is no longer active. Please sign in again.');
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
      const evictedSet = new Set(evictedSocketIds);
      const sockets = await io.in(getUserRoom(userId)).fetchSockets();
      for (const s of sockets) {
        const shouldEvict = evictedSet.has(s.id) || s.data.joinedWorkspaces.has(workspaceId);
        if (!shouldEvict) continue;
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
      io.to(getWorkspaceRoom(workspaceId)).emit('workspace:member_changed', {
        workspaceId,
        action: 'ROLE_CHANGED',
        userId,
        role,
      });
      // Notify user's personal room as well in case they are viewing workspace details.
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
      } else if (summary.visibility !== 'PUBLIC') {
        const restricted = presenceManager.evictGuests(workspaceId);
        evictedSocketIds = restricted.evictedSocketIds;
      } else {
        presenceManager.applyWorkspaceUnarchived(workspaceId, (role) =>
          role === 'GUEST' ? false : hasWorkspacePermission(role, 'canvas:write'),
        );
      }

      if (evictedSocketIds.length > 0) {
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
      presenceManager.clearWorkspace(workspaceId);
      const sockets = await io.in(getWorkspaceRoom(workspaceId)).fetchSockets();
      for (const s of sockets) {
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
  };

  registerRealtimeController(controller);

  io.on('connection', (socket) => {
    socket.join(getUserRoom(socket.data.userId));
    logger.info('Socket client authenticated', {
      socketId: socket.id,
      userId: socket.data.userId,
    });

    // Periodic & expiry-bounded session revalidation so naturally expired or externally revoked
    // sessions cannot keep live rooms open indefinitely.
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
              message: error instanceof Error ? error.message : 'Unknown error',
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
          const access = await loadWorkspaceAccess(workspaceId, socket.data.userId);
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

          // If switching documents inside the same workspace, leave the old document room first.
          for (const [existingDocId, mappedWsId] of Array.from(socket.data.joinedDocuments.entries())) {
            if (mappedWsId === workspaceId && existingDocId !== documentId) {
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

          // Server assigns identity, role, color, and initial safe VIEWING status.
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
            userId: socket.data.userId,
            message: error instanceof Error ? error.message : 'Unknown error',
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
        io.to(getWorkspaceRoom(workspaceId)).emit('presence:update', {
          workspaceId,
          onlineUsers: updated.onlineUsers,
        });
      }
    });

    // Explicitly reject reserved Phase 7B / 7C events during Phase 7A.
    socket.on('cursor:move', () => {
      socket.emit('error:event', {
        code: 'EVENT_NOT_ENABLED',
        message: 'Live cursor broadcasting is not enabled in Phase 7A.',
        refEvent: 'cursor:move',
      });
    });

    socket.on('canvas:stroke_preview', () => {
      socket.emit('error:event', {
        code: 'EVENT_NOT_ENABLED',
        message: 'Live stroke previews are not enabled in Phase 7A.',
        refEvent: 'canvas:stroke_preview',
      });
    });

    socket.on('canvas:ops', (_payload, ack) => {
      if (typeof ack === 'function') {
        ack({ ok: false, error: 'EVENT_NOT_ENABLED' });
      }
      socket.emit('error:event', {
        code: 'EVENT_NOT_ENABLED',
        message: 'Canvas operation broadcasting is not enabled in Phase 7A.',
        refEvent: 'canvas:ops',
      });
    });

    socket.on('disconnecting', () => {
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
      socket.data.joinedWorkspaces.clear();
      socket.data.joinedDocuments.clear();
      logger.info('Socket client disconnected', {
        socketId: socket.id,
        userId: socket.data.userId,
        reason,
      });
    });
  });

  // Ensure shutdown/close unregisters the single-instance bus cleanly.
  const origClose = io.close.bind(io);
  io.close = (fn?: (err?: Error) => void) => {
    clearRealtimeController(controller);
    joinLimiter.clear();
    statusLimiter.clear();
    return origClose(fn);
  };

  return io;
}
