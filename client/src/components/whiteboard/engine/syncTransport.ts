import {
  SYNC_LIMITS,
  type ApplyCanvasOpsRequestDTO,
  type ApplyCanvasOpsResponseDTO,
  type CanvasOpsAck,
  type CanvasOpsSocketPayload,
} from '@synclayer/shared';
import {
  createRestCanvasTransport,
  type CanvasTransport,
} from '../../../services/documentService';

export class CanvasTransportError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly outcomeUnknown: boolean;

  constructor(
    message: string,
    opts: { code: string; retryable: boolean; outcomeUnknown?: boolean },
  ) {
    super(message);
    this.name = 'CanvasTransportError';
    this.code = opts.code;
    this.retryable = opts.retryable;
    this.outcomeUnknown = opts.outcomeUnknown ?? false;
  }
}

export interface HybridCanvasTransportOptions {
  workspaceId: string;
  documentId: string;
  /** Must return true only when Socket.IO is connected AND server-acknowledged joined to `documentId`. */
  isSocketReady: () => boolean;
  emitCanvasOps: (payload: CanvasOpsSocketPayload, timeoutMs?: number) => Promise<CanvasOpsAck>;
  ackTimeoutMs?: number;
  restTransport?: CanvasTransport;
}

/**
 * Composes Socket.IO low-latency `canvas:ops` delivery with the authoritative REST `/ops` transport:
 * - Disconnected / unjoined -> sends directly over REST `/ops`.
 * - Socket `NOT_CONNECTED` before emit -> falls back cleanly to REST `/ops`.
 * - Socket `ACK_TIMEOUT` -> throws retryable `CanvasTransportError` with `outcomeUnknown: true`
 *   so `AutosaveQueue` NEVER fires a concurrent REST fallback and instead retries sequentially
 *   after backoff with the exact same `clientBatchId` and payload.
 * - Socket `SERVER_DRAINING` -> throws retryable `CanvasTransportError` with `outcomeUnknown: false`
 *   (server explicitly declined admission) and NEVER falls back blindly to the draining REST node.
 * - Non-retryable socket errors (auth, RBAC, archive, validation, payload cap, reused idempotency key)
 *   NEVER fall back silently to REST.
 */
export function createHybridCanvasTransport(
  options: HybridCanvasTransportOptions,
): CanvasTransport {
  const rest =
    options.restTransport ?? createRestCanvasTransport(options.workspaceId, options.documentId);
  const timeoutMs = options.ackTimeoutMs ?? SYNC_LIMITS.CANVAS_OPS_ACK_TIMEOUT_MS;

  return {
    loadSnapshot: (sinceRevision, signal) => rest.loadSnapshot(sinceRevision, signal),
    sendOpsKeepalive: rest.sendOpsKeepalive
      ? (payload) => rest.sendOpsKeepalive!(payload)
      : undefined,
    updateDocumentMeta: (patch) => rest.updateDocumentMeta(patch),

    async sendOps(batch: ApplyCanvasOpsRequestDTO): Promise<ApplyCanvasOpsResponseDTO> {
      if (!options.isSocketReady()) {
        return rest.sendOps(batch);
      }

      const ack = await options.emitCanvasOps(
        {
          documentId: options.documentId,
          clientBatchId: batch.clientBatchId,
          baseRevision: batch.baseRevision,
          ops: batch.ops,
        },
        timeoutMs,
      );

      if (ack.ok) {
        return ack.data;
      }

      // Socket disconnected before emit reached server -> safe immediate REST fallback.
      if (ack.error === 'NOT_CONNECTED') {
        return rest.sendOps(batch);
      }

      // Server explicitly rejected before processing during graceful shutdown -> NOT unknown!
      if (ack.error === 'SERVER_DRAINING') {
        throw new CanvasTransportError(ack.message, {
          code: 'SERVER_DRAINING',
          retryable: true,
          outcomeUnknown: false,
        });
      }

      // Unknown server outcome: MUST NOT fire REST concurrently in parallel!
      if (ack.error === 'ACK_TIMEOUT') {
        throw new CanvasTransportError(ack.message, {
          code: 'ACK_TIMEOUT',
          retryable: true,
          outcomeUnknown: true,
        });
      }

      throw new CanvasTransportError(ack.message, {
        code: ack.error,
        retryable: ack.retryable,
        outcomeUnknown: false,
      });
    },
  };
}
