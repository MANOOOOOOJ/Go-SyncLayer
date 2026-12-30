import { SYNC_LIMITS } from '../constants/index.js';
import type {
  ApplyCanvasOpsResponseDTO,
  CanvasObjectDTO,
  CanvasOp,
  CompactCanvasOpReceiptDTO,
} from '../types/index.js';

const utf8Encoder = new TextEncoder();

export function getUtf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function normalizeNumber(value: number): number {
  if (!Number.isFinite(value)) {
    throw new TypeError(`Cannot canonically serialize non-finite number: ${String(value)}`);
  }
  return value === 0 ? 0 : value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareUtf16Keys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Recursive deterministic JSON serializer used for idempotency `request_hash`
 * and normalized CREATE intent equivalence checks:
 * - Sorts plain object keys lexicographically (UTF-16 code units).
 * - Omits object properties whose value is `undefined` (matching JSONB persistence).
 * - Preserves explicit `null` values.
 * - Preserves array element order (critical for coordinate arrays); maps `undefined` items to `null`.
 * - Normalizes `-0` to `0`, rejects non-finite numbers, and performs zero rounding/trimming/case-folding.
 */
export function canonicalJSON(value: unknown): string {
  if (value === null) return 'null';

  const t = typeof value;
  if (t === 'number') return JSON.stringify(normalizeNumber(value as number));
  if (t === 'boolean' || t === 'string') return JSON.stringify(value);
  if (t === 'undefined') return 'null';

  if (Array.isArray(value)) {
    const items = value.map((item) => (item === undefined ? 'null' : canonicalJSON(item)));
    return `[${items.join(',')}]`;
  }

  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(compareUtf16Keys);
    const entries: string[] = [];
    for (const key of keys) {
      const propVal = value[key];
      if (propVal === undefined) continue;
      entries.push(`${JSON.stringify(key)}:${canonicalJSON(propVal)}`);
    }
    return `{${entries.join(',')}}`;
  }

  throw new TypeError(`Unsupported value type in canonicalJSON: ${t}`);
}

/**
 * Canonical serialization of a CanvasOp batch for `request_hash` generation.
 * Explicitly excludes `baseRevision` (advisory metadata unused by optimistic per-object checks;
 * per-op `baseVersion` values remain included inside `ops`).
 */
export function canonicalizeBatchOpsPayload(ops: readonly CanvasOp[]): string {
  return canonicalJSON({ ops });
}

function exactNormalizedNumberEqual(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Object.is(a === 0 ? 0 : a, b === 0 ? 0 : b);
}

/**
 * Proves strict normalized intent equivalence for duplicate-safe CREATE UUID replay (D1).
 * Quiet adoption is permitted ONLY when:
 * - Same documentId
 * - Server row is still version === 1
 * - Server row createdById === actorId
 * - Both op.object.deletedAt and existing.deletedAt are strictly null
 * - Exact equality on type, x, y, width, height, rotation (-0 -> 0, NO rounding/epsilon),
 *   integer zIndex, and canonicalJSON(props) (omitting undefined, preserving null & array order).
 */
export function areNormalizedCreateIntentsEqual(
  op: Extract<CanvasOp, { kind: 'CREATE' }>,
  existing: Pick<
    CanvasObjectDTO,
    | 'documentId'
    | 'type'
    | 'x'
    | 'y'
    | 'width'
    | 'height'
    | 'rotation'
    | 'zIndex'
    | 'props'
    | 'version'
    | 'createdById'
    | 'deletedAt'
  >,
  expectedDocumentId: string,
  actorId: string,
): boolean {
  const candidate = op.object;
  if (candidate.documentId !== expectedDocumentId) return false;
  if (existing.documentId !== expectedDocumentId) return false;
  if (existing.version !== 1) return false;
  if (existing.createdById !== actorId) return false;
  if (existing.deletedAt !== null || candidate.deletedAt !== null) return false;
  if (existing.type !== candidate.type) return false;
  if (!exactNormalizedNumberEqual(existing.x, candidate.x)) return false;
  if (!exactNormalizedNumberEqual(existing.y, candidate.y)) return false;
  if (!exactNormalizedNumberEqual(existing.width, candidate.width)) return false;
  if (!exactNormalizedNumberEqual(existing.height, candidate.height)) return false;
  if (!exactNormalizedNumberEqual(existing.rotation, candidate.rotation)) return false;
  if (!Object.is(existing.zIndex, candidate.zIndex)) return false;
  return canonicalJSON(existing.props) === canonicalJSON(candidate.props);
}

export function isCompactReceipt(value: unknown): value is CompactCanvasOpReceiptDTO {
  if (!isPlainObject(value)) return false;
  return (
    value.compact === true &&
    typeof value.clientBatchId === 'string' &&
    typeof value.documentRevision === 'number' &&
    Array.isArray(value.appliedObjectIds) &&
    Array.isArray(value.rejected)
  );
}

export function buildCompactReceipt(
  response: ApplyCanvasOpsResponseDTO,
): CompactCanvasOpReceiptDTO {
  return {
    compact: true,
    clientBatchId: response.clientBatchId,
    documentRevision: response.documentRevision,
    appliedObjectIds: response.appliedObjects.map((obj) => obj.id),
    rejected: response.rejected.map(({ objectId, reason, message }) => ({
      objectId,
      reason,
      message,
    })),
  };
}

/**
 * Enforces `MAX_RECEIPT_RESPONSE_BYTES` (600_000 UTF-8 bytes) before inserting a durable
 * `canvas_op_batches.response_json` receipt. Oversized responses downgrade to a compact
 * receipt referencing object IDs (re-hydrated on replay with `receiptHydratedFromCurrent: true`).
 */
export function serializeReceiptWithBound(
  response: ApplyCanvasOpsResponseDTO,
  maxBytes = SYNC_LIMITS.MAX_RECEIPT_RESPONSE_BYTES,
): { json: string; byteLength: number; compact: boolean } {
  const fullJson = JSON.stringify(response);
  const fullBytes = getUtf8ByteLength(fullJson);
  if (fullBytes <= maxBytes) {
    return { json: fullJson, byteLength: fullBytes, compact: false };
  }

  const compactJson = JSON.stringify(buildCompactReceipt(response));
  const compactBytes = getUtf8ByteLength(compactJson);
  if (compactBytes > maxBytes) {
    throw new Error(
      `Compact canvas op receipt (${compactBytes} bytes) exceeds limit (${maxBytes} bytes).`,
    );
  }
  return { json: compactJson, byteLength: compactBytes, compact: true };
}
