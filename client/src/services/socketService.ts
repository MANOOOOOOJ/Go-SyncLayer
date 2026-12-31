import type {
  CanvasOpsAck,
  CanvasOpsSocketPayload,
  ClientToServerEvents,
  JoinWorkspaceAck,
  PresenceStatus,
  ServerToClientEvents,
  StrokePreviewPayload,
  TransformPreviewPayload,
} from '@synclayer/shared';
import type { Socket } from 'socket.io-client';
import { runSingleFlightRefresh } from './api';

// Kept local (type-only import from @synclayer/shared) so eager RealtimeContext does not pull
// Zod validation schemas (~101 kB) into the initial entry bundle. Parity is asserted in SocketResilience.test.tsx.
const DEFAULT_CANVAS_OPS_ACK_TIMEOUT_MS = 35_000;
const DEFAULT_OFFLINE_REFRESH_THRESHOLD_MS = 10 * 60 * 1000;
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 8;

export type RealtimeConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'auth_error'
  | 'error';

export type TypedClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const WS_URL = (import.meta.env.VITE_WS_URL as string | undefined)?.trim() || undefined;

const NON_RETRYABLE_AUTH_CODES = new Set([
  'SESSION_REVOKED',
  'SESSION_EXPIRED',
  'INVALID_ACCESS_TOKEN',
  'ORIGIN_DENIED',
]);

const REFRESHABLE_AUTH_CODES = new Set(['ACCESS_TOKEN_EXPIRED', 'UNAUTHORIZED']);

export interface SocketConnectErrorLike extends Error {
  data?: { code?: string; message?: string };
}

export class SocketService {
  private socket: TypedClientSocket | null = null;
  private initPromise: Promise<TypedClientSocket | null> | null = null;
  private connectAttemptId = 0;
  private state: RealtimeConnectionState = 'disconnected';
  private lastError: string | null = null;
  private lastDisconnectedAt: number | null = null;
  private reconnectExhausted = false;
  private refreshInFlight = false;
  private hasAttemptedRefresh = false;
  private intentionalDisconnect = false;
  private readonly pendingOpsSettlers = new Set<() => void>();
  private readonly stateListeners = new Set<
    (state: RealtimeConnectionState, lastError: string | null) => void
  >();
  private readonly eventHandlers = new Map<
    keyof ServerToClientEvents,
    Set<(...args: unknown[]) => void>
  >();
  private onAuthInvalidated: ((code: string) => void) | null = null;

  private settlePendingOpsAsUnknown(): void {
    for (const settle of Array.from(this.pendingOpsSettlers)) {
      settle();
    }
  }

  private setState(next: RealtimeConnectionState, error: string | null = null): void {
    this.state = next;
    this.lastError = error;
    for (const listener of this.stateListeners) {
      listener(next, error);
    }
  }

  /**
   * Lazily imports `socket.io-client` only when an authenticated connection is requested,
   * keeping the landing/unauthenticated main entry chunk below Vite's 500 KB warning threshold.
   * Deduplicates concurrent initialization and never rejects unhandled.
   */
  private async ensureSocket(): Promise<TypedClientSocket | null> {
    if (this.socket) return this.socket;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const { io } = await import('socket.io-client');
        if (this.socket) return this.socket;

        const socket: TypedClientSocket = io(WS_URL, {
          autoConnect: false,
          withCredentials: true,
          transports: ['websocket', 'polling'],
          reconnection: true,
          reconnectionAttempts: DEFAULT_MAX_RECONNECT_ATTEMPTS,
          reconnectionDelay: 1000,
          reconnectionDelayMax: 15_000,
          randomizationFactor: 0.5,
        });

        socket.on('connect', () => {
          this.hasAttemptedRefresh = false;
          this.reconnectExhausted = false;
          this.lastDisconnectedAt = null;
          this.setState('connected', null);
        });

        socket.on('disconnect', (reason) => {
          // Settle any in-flight canvas:ops ack immediately as ACK_TIMEOUT (outcomeUnknown: true)
          // so the user does not stall waiting 35s after a drop; AutosaveQueue retries with same batch ID.
          this.settlePendingOpsAsUnknown();

          if (this.intentionalDisconnect || this.state === 'auth_error') {
            if (this.state !== 'auth_error') {
              this.setState('disconnected', null);
            }
            return;
          }
          if (this.lastDisconnectedAt === null) {
            this.lastDisconnectedAt = Date.now();
          }
          if (reason === 'io server disconnect') {
            // Rolling restart / server-initiated close: remain resumable on online/visibility or retry.
            this.reconnectExhausted = true;
            this.setState('reconnecting', 'Server closed connection — waiting to reconnect.');
            return;
          }
          this.setState('reconnecting', null);
        });

        socket.io.on('reconnect_attempt', () => {
          if (!this.intentionalDisconnect && this.state !== 'auth_error') {
            this.setState('reconnecting', null);
          }
        });

        socket.io.on('reconnect_failed', () => {
          if (!this.intentionalDisconnect && this.state !== 'auth_error') {
            this.reconnectExhausted = true;
            this.setState('error', 'Unable to reconnect to realtime server');
          }
        });

        socket.on('connect_error', (err: SocketConnectErrorLike) => {
          const code = err.data?.code ?? err.message;
          const readable = err.data?.message ?? err.message ?? 'Connection failed';

          if (REFRESHABLE_AUTH_CODES.has(code) && !this.hasAttemptedRefresh) {
            this.hasAttemptedRefresh = true;
            this.setState('connecting', null);
            void runSingleFlightRefresh().then((ok) => {
              if (this.intentionalDisconnect) return;
              if (ok) {
                socket.connect();
              } else {
                socket.disconnect();
                this.setState('auth_error', readable);
                this.onAuthInvalidated?.(code);
              }
            });
            return;
          }

          if (NON_RETRYABLE_AUTH_CODES.has(code) || REFRESHABLE_AUTH_CODES.has(code)) {
            this.intentionalDisconnect = true;
            socket.disconnect();
            this.setState('auth_error', readable);
            if (code !== 'ORIGIN_DENIED') {
              this.onAuthInvalidated?.(code);
            }
            return;
          }

          if (this.reconnectExhausted) {
            this.setState('error', readable);
          } else {
            this.setState('reconnecting', readable);
          }
        });

        socket.on('session:revoked', (payload) => {
          this.intentionalDisconnect = true;
          socket.disconnect();
          this.setState('auth_error', payload.message);
          this.onAuthInvalidated?.(payload.code);
        });

        // Attach any listeners registered before the dynamic import completed.
        for (const [event, handlers] of this.eventHandlers.entries()) {
          for (const handler of handlers) {
            socket.on(event, handler as never);
          }
        }

        this.socket = socket;
        return socket;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to load realtime client';
        this.setState('error', message);
        return null;
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  setAuthInvalidatedHandler(handler: ((code: string) => void) | null): void {
    this.onAuthInvalidated = handler;
  }

  getState(): RealtimeConnectionState {
    return this.state;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  subscribeState(
    listener: (state: RealtimeConnectionState, lastError: string | null) => void,
  ): () => void {
    this.stateListeners.add(listener);
    listener(this.state, this.lastError);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  connect(): void {
    this.intentionalDisconnect = false;
    this.hasAttemptedRefresh = false;

    if (this.socket?.connected) {
      this.setState('connected', null);
      return;
    }

    const attemptId = ++this.connectAttemptId;
    this.setState('connecting', null);

    if (this.socket) {
      this.socket.connect();
      return;
    }

    void this.ensureSocket().then((socket) => {
      if (!socket) return;
      // Abort if disconnect() or a newer connect() occurred while the chunk was loading.
      if (this.intentionalDisconnect || attemptId !== this.connectAttemptId) {
        return;
      }
      if (socket.connected) {
        this.setState('connected', null);
      } else {
        socket.connect();
      }
    });
  }

  disconnect(): void {
    this.intentionalDisconnect = true;
    this.connectAttemptId += 1;
    this.hasAttemptedRefresh = false;
    this.reconnectExhausted = false;
    this.lastDisconnectedAt = null;
    this.settlePendingOpsAsUnknown();
    if (this.socket) {
      this.socket.disconnect();
    }
    this.setState('disconnected', null);
  }

  /**
   * Resumes connection after `io server disconnect`, exhausted reconnect attempts, or returning
   * online / visible. Refreshes auth cookies first when offline longer than 10 minutes.
   */
  resumeIfNeeded(): void {
    if (this.intentionalDisconnect || this.state === 'auth_error' || this.refreshInFlight) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (this.socket?.connected) return;

    const offlineDurationMs =
      this.lastDisconnectedAt !== null ? Date.now() - this.lastDisconnectedAt : 0;
    const needsRefresh = offlineDurationMs >= DEFAULT_OFFLINE_REFRESH_THRESHOLD_MS;

    if (needsRefresh) {
      this.refreshInFlight = true;
      this.setState('connecting', null);
      void runSingleFlightRefresh()
        .then((ok) => {
          this.refreshInFlight = false;
          if (this.intentionalDisconnect || this.state === 'auth_error') return;
          if (!ok) {
            this.intentionalDisconnect = true;
            this.socket?.disconnect();
            this.setState('auth_error', 'Your session expired while offline. Please sign in again.');
            this.onAuthInvalidated?.('ACCESS_TOKEN_EXPIRED');
            return;
          }
          this.reconnectExhausted = false;
          this.connect();
        })
        .catch(() => {
          this.refreshInFlight = false;
        });
      return;
    }

    if (this.reconnectExhausted || this.state === 'error' || this.state === 'disconnected') {
      this.reconnectExhausted = false;
      this.connect();
    } else if (this.socket && !this.socket.active) {
      this.socket.connect();
    }
  }

  joinWorkspace(workspaceId: string, documentId?: string): Promise<JoinWorkspaceAck> {
    if (!this.socket || !this.socket.connected) {
      return Promise.resolve({ ok: false, error: 'NOT_CONNECTED' });
    }
    return new Promise<JoinWorkspaceAck>((resolve) => {
      this.socket!.emit(
        'workspace:join',
        documentId ? { workspaceId, documentId } : { workspaceId },
        (res) => resolve(res),
      );
    });
  }

  leaveWorkspace(workspaceId: string): void {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit('workspace:leave', { workspaceId });
  }

  setPresenceStatus(workspaceId: string, status: PresenceStatus): void {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit('presence:status', { workspaceId, status });
  }

  emitCursorMove(payload: {
    documentId: string;
    x: number;
    y: number;
    tool: string;
    isDrawing: boolean;
  }): void {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit('cursor:move', payload);
  }

  emitStrokePreview(payload: StrokePreviewPayload): void {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit('canvas:stroke_preview', payload);
  }

  emitTransformPreview(payload: TransformPreviewPayload): void {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit('canvas:transform_preview', payload);
  }

  emitCanvasOps(
    payload: CanvasOpsSocketPayload,
    timeoutMs: number = DEFAULT_CANVAS_OPS_ACK_TIMEOUT_MS,
  ): Promise<CanvasOpsAck> {
    if (!this.socket || !this.socket.connected) {
      return Promise.resolve({
        ok: false,
        error: 'NOT_CONNECTED',
        message: 'Realtime socket is not connected.',
        retryable: true,
      });
    }

    const socket = this.socket;
    return new Promise<CanvasOpsAck>((resolve) => {
      let settled = false;
      const settle = (ack: CanvasOpsAck) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.pendingOpsSettlers.delete(onDisconnectSettle);
        resolve(ack);
      };
      const onDisconnectSettle = () => {
        settle({
          ok: false,
          error: 'ACK_TIMEOUT',
          message: 'Connection lost while awaiting server confirmation.',
          retryable: true,
        });
      };
      const timer = setTimeout(() => {
        settle({
          ok: false,
          error: 'ACK_TIMEOUT',
          message: 'Timed out waiting for server confirmation.',
          retryable: true,
        });
      }, timeoutMs);

      this.pendingOpsSettlers.add(onDisconnectSettle);
      socket.emit('canvas:ops', payload, (res) => {
        settle(res);
      });
    });
  }

  on<E extends keyof ServerToClientEvents>(event: E, handler: ServerToClientEvents[E]): void {
    let handlers = this.eventHandlers.get(event);
    if (!handlers) {
      handlers = new Set();
      this.eventHandlers.set(event, handlers);
    }
    const fn = handler as unknown as (...args: unknown[]) => void;
    if (handlers.has(fn)) return;
    handlers.add(fn);
    // Attach immediately only if the client chunk is already initialized; otherwise deferred.
    if (this.socket) {
      this.socket.on(event, handler as never);
    }
  }

  off<E extends keyof ServerToClientEvents>(event: E, handler: ServerToClientEvents[E]): void {
    const fn = handler as unknown as (...args: unknown[]) => void;
    const handlers = this.eventHandlers.get(event);
    if (handlers) {
      handlers.delete(fn);
      if (handlers.size === 0) {
        this.eventHandlers.delete(event);
      }
    }
    if (this.socket) {
      this.socket.off(event, handler as never);
    }
  }
}

export const socketService = new SocketService();
