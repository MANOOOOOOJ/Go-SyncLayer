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

class SocketService {
  private socket: TypedClientSocket | null = null;
  private initPromise: Promise<TypedClientSocket | null> | null = null;
  private connectAttemptId = 0;
  private state: RealtimeConnectionState = 'disconnected';
  private lastError: string | null = null;
  private hasAttemptedRefresh = false;
  private intentionalDisconnect = false;
  private readonly stateListeners = new Set<
    (state: RealtimeConnectionState, lastError: string | null) => void
  >();
  private readonly eventHandlers = new Map<
    keyof ServerToClientEvents,
    Set<(...args: unknown[]) => void>
  >();
  private onAuthInvalidated: ((code: string) => void) | null = null;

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
          reconnectionAttempts: 8,
          reconnectionDelay: 1000,
          reconnectionDelayMax: 15_000,
        });

        socket.on('connect', () => {
          this.hasAttemptedRefresh = false;
          this.setState('connected', null);
        });

        socket.on('disconnect', (reason) => {
          if (this.intentionalDisconnect || this.state === 'auth_error') {
            if (this.state !== 'auth_error') {
              this.setState('disconnected', null);
            }
            return;
          }
          if (reason === 'io server disconnect') {
            this.setState('disconnected', 'Disconnected by server');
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

          this.setState('error', readable);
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
    if (this.socket) {
      this.socket.disconnect();
    }
    this.setState('disconnected', null);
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

  emitCanvasOps(payload: CanvasOpsSocketPayload, timeoutMs = 8_000): Promise<CanvasOpsAck> {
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
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({
          ok: false,
          error: 'ACK_TIMEOUT',
          message: 'Timed out waiting for server confirmation.',
          retryable: true,
        });
      }, timeoutMs);

      socket.emit('canvas:ops', payload, (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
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
