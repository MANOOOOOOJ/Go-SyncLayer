# Go-SyncLayer — Phase 7 Real-Time Collaboration Integration Plan

> **Status:** Planning document only — **no Phase 7 runtime code, Redis, migrations, or Socket.IO event handlers are implemented in Phase 6E.7.**
> **Baseline:** Branch `feat/phase-6-whiteboard` (HEAD `3b02a47` + uncommitted Phases 6A–6E.7).

---

## 1. Clear Separation: Already Implemented (Phase 6) vs. Proposed (Phase 7)

| Capability | Implemented Today (Phases 1–6E.7) | Proposed in Phase 7 |
| --- | --- | --- |
| **HTTP / WS Server** | Express 5 REST API + `createSocketServer()` shell in `server/src/socket/index.ts` (CORS, transports `['websocket', 'polling']`, connect/disconnect logging only). | Cookie/JWT handshake auth middleware, session revocation checks, room authorization, and typed event handlers. |
| **Shared Contracts** | `ClientToServerEvents`, `ServerToClientEvents`, `InterServerEvents`, `SocketData`, `getWorkspaceRoom()`, `getDocumentRoom()`, `getUserRoom()`, `SYNC_LIMITS` in `shared/src/`. | Add live comment/reaction/version notification event payloads (`comment:*`, `version:*`) and per-socket rate/ack schemas. |
| **Canvas Engine & Sync Seam** | Normalized `documentReducer`, `AutosaveQueue` (`750ms` debounce / `2000ms` max wait / `100` ops), `conflictReconcile`, `historyManager`, and `CanvasTransport` (`createRestCanvasTransport`). | `createHybridSocketCanvasTransport()` subscribing to room broadcasts with automatic REST fallback when disconnected. |
| **Persistence & Conflicts** | PostgreSQL/Prisma `applyCanvasOpsBatch` (`FOR UPDATE` on `canvas_documents`, ascending UUID `FOR SHARE` on `workspace_assets`, monotonic `revision`/`version`, `sinceRevision` delta API, process-local `BatchIdempotencyCache`). | Reuse `applyCanvasOpsBatch` as single source of truth; broadcast accepted `appliedObjects` + `revision`; evaluate durable idempotency table for multi-instance. |
| **Presence & Cursors** | Static sample right-panel UI on Dashboard only (`DashboardPage`). | Ephemeral Socket.IO room presence map (`EDITING`/`VIEWING`), live cursor broadcast (`40 ms` / 25Hz), ephemeral stroke/drag previews (`35 ms` / `50 ms`). |
| **Comments & Reactions** | REST CRUD + PostgreSQL `board_comments` / `comment_reactions` (6E.2); syncs on manual delta refresh. | Real-time broadcast of comment/reply/edit/delete/resolve/reaction events to authorized document rooms. |
| **Image Assets** | Server-side `AssetStorage` (`R2AssetStorage` / `InMemoryAssetStorage`), magic-byte validation, authenticated streaming `/api/workspaces/:id/assets/:assetId` (6E.3). | Keep binary transfer strictly over HTTP; broadcast only `IMAGE` `CanvasOp` JSON referencing `assetId`. |
| **Versions & Presentation** | Member-only `board_versions` (6E.5) with `expectedRevision` restore guard; strictly local read-only Presentation Mode (6E.6). | Broadcast `version:created` / `canvas:sync_required` after restore so open collaborators resync cleanly without silently overwriting edits. |

---

## 2. Socket.IO Architecture & Authentication

Reuse the exact existing Phase 4 authentication invariants — **never** accept unverified `userId` values from client payloads or query strings:

1. **Handshake auth middleware (`io.use(...)`):**
   - Parse the HTTP-only access-token cookie from `socket.handshake.headers.cookie` (matching `auth.ts` cookie name; never put JWTs in URLs or `localStorage`).
   - Validate `Origin` header against `env.allowedOrigins` (CSRF protection matching REST middleware).
   - Verify JWT signature, expiry, `issuer`, `audience`, and allowed algorithm (`HS256`) using existing token utilities.
   - Check PostgreSQL `public.sessions` row (`revokedAt IS NULL && expiresAt > NOW()`) on handshake **and** periodically / on `workspace:join` (and disconnect active sockets immediately on logout or `changePassword`!).
   - Attach verified `{ userId, sessionId, userName, avatarUrl, joinedWorkspaces: new Set() }` to `socket.data`.
2. **Optional signed-out `PUBLIC` viewers:**
   - Decide explicitly at Phase 7 start whether signed-out guests may connect read-only to `PUBLIC` boards (`socket.data.role = 'GUEST'`, allowed ONLY `workspace:join` on active `PUBLIC` workspaces, **never** allowed `canvas:ops`, `cursor:emit`, `comment:*`, or `version:*`). Reject all other unauthenticated handshakes with `UNAUTHORIZED`.

---

## 3. Workspace & Document Room Authorization

Reuse existing helpers `loadWorkspaceAccess()` and `hasWorkspacePermission()` from `server/src/middleware/workspaceAuth.ts` and room helpers from `shared/src/constants/index.ts`:

- **`workspace:<workspaceId>`:** joined after `workspace:join` verifies workspace exists, user has `workspace:read` (non-members on `PRIVATE`/`TEAM`/archived → `{ ok: false, error: 'WORKSPACE_NOT_FOUND' }`).
- **`document:<documentId>`:** verified `canvasDocument.findFirst({ where: { id: documentId, workspaceId } })` so a member of Workspace A can never subscribe to Document B (IDOR guard!).
- **`user:<userId>`:** joined automatically on authenticated connection for personal notifications (`notification:new`, membership revocations).
- **Live revocation & downgrade handling:**
  - When a member is removed, downgraded (`EDITOR → VIEWER`), or workspace is archived/deleted via REST:
    - Immediately emit `workspace:member_changed` / `workspace:updated` and call `socket.leave(room)` for revoked users (using `io.in(getUserRoom(userId)).fetchSockets()`).
    - Re-verify `hasWorkspacePermission(role, 'canvas:write', visibility)` and `!workspace.isArchived` on **every** `canvas:ops` event — never trust cached handshake roles alone!

---

## 4. Presence & Live Cursor Design

All presence/cursor/preview data is **strictly ephemeral** (in-memory only; zero PostgreSQL writes!):

- **Presence (`presence:update`):**
  - Track `Map<workspaceId, Map<userId, PresenceUserDTO>>` keyed by `(workspaceId, userId)` with `connectionCount` so multi-tab users appear once and remain online until their last socket disconnects.
  - Assign deterministic pastel cursor colors from `COLLABORATOR_CURSOR_COLORS` (`shared/src/constants/index.ts`).
  - Status (`EDITING` / `VIEWING`) validated against `PRESENCE_STATUSES`; auto-downgrade viewers/guests to `VIEWING`.
  - Clean up on `workspace:leave` and `disconnect` (with optional 3–5s reconnect grace window to avoid flicker on brief network blips).
- **Cursors (`cursor:move` → `cursor:update`):**
  - Client throttles to `SYNC_LIMITS.CURSOR_THROTTLE_MS` (`40 ms` / 25Hz max); server drops excess packets per socket.
  - Broadcast `volatile.to(documentRoom).emit(...)` so slow clients never queue stale cursor frames or block reliable `canvas:ops` traffic.
  - Server overwrites `userId`, `name`, `avatarUrl`, and `color` from verified `socket.data` (never trusting client identity fields).
- **Ephemeral previews (`canvas:stroke_preview`):**
  - Client throttles freehand (`35 ms`) and drag (`50 ms`) previews; validated with `strokePreviewPayloadSchema` (`MAX_FREEHAND_POINTS = 2000`).
  - Rendered on `ActivePreviewLayer` outside persistent `docState` so live remote drawing never pollutes undo/redo history or triggers React full-document re-renders.

---

## 5. `CanvasOp` Broadcast, Ordering, Acknowledgements, Retries & Deduplication

- **Single write path:** `socket.on('canvas:ops', payload, ack)` validates `canvasOpsPayloadSchema`, re-checks `canvas:write` + `!isArchived`, and delegates directly to the **exact existing `applyCanvasOpsBatch()`** service!
- **Ordering & consistency:**
  - `SELECT ... FROM canvas_documents ... FOR UPDATE` inside `applyCanvasOpsBatch()` already serializes every concurrent REST and Socket.IO batch onto one monotonic `documentRevision` timeline.
  - Immediately after the DB transaction commits:
    - Sender receives `ack({ ok: true, revision: response.documentRevision, rejectedObjectIds, ... })` (full `ApplyCanvasOpsResponseDTO` semantics preserved for `reconcileBatchAck()`!).
    - Server broadcasts `canvas:ops_applied` (`socket.to(documentRoom).emit(...)`) containing `revision`, `actorId`, `clientBatchId`, and the canonical **accepted** `appliedObjects` (never unvalidated incoming ops!).
- **Retries & deduplication (distinguishing retry-safe processing vs. durable replay):**
  - Client reuses the exact same `AutosaveQueue` + stable `clientBatchId` across ack timeouts and disconnects.
  - **Retry-safe DB processing (implemented today):** Stable client-generated `CREATE` UUIDs prevent duplicate object creation, and per-object `baseVersion` checks reject stale overwrites without bumping `documentRevision`.
  - **NOT durable exactly-once acknowledgement replay (limitation):** The current process-local `BatchIdempotencyCache(500, 10 min)` is lost on restart/deploy, expires after 10 minutes / 500 entries, and is NOT shared across server replicas. Therefore, a previously committed `UPDATE`/`DELETE` whose response was lost may return `VERSION_CONFLICT` rather than replaying the original `200` ack. **Do not claim cross-replica or restart-safe exactly-once replay until durable transactional idempotency storage (e.g., `processed_op_batches` committed inside the same PostgreSQL transaction — §11 Option A) is implemented.**

---

## 6. Revision Conflict & Reconnect / Resynchronization

- **Never assume `1 revision == 1 operation batch`:** Future merges, version restores, system updates, or coalesced server mutations may jump revisions non-linearly. Always enforce **monotonic** revision checks rather than strict `+1` adjacency:
  - **Duplicate (`payload.revision <= localRevision`):** ignore safely (never regress local revision or reapply stale object versions).
  - **Strictly newer (`payload.revision > localRevision`):** apply canonical objects via `APPLY_SERVER_OBJECTS` (passing `protectedIds = queue.getPendingObjectIds()` so unacknowledged local edits are never clobbered!) only when authoritative continuity is confirmed — otherwise run authoritative delta sync (`GET .../documents/:docId?sinceRevision=<localRevision>`) so skipped, delayed, or out-of-order frames can never silently drop intermediate object changes or tombstones!
  - **Large gap / restore (`payload.revision - localRevision > SYNC_LIMITS.RECONNECT_FULL_SYNC_GAP` [250] or `canvas:sync_required`):** fetch a full snapshot (`GET .../documents/:docId` without `sinceRevision`).
- **On Socket.IO reconnect:**
  1. Re-join `workspace:<id>` and `document:<docId>` rooms.
  2. Run authoritative delta sync (`?sinceRevision=`) before marking live sync healthy.
  3. Resume `AutosaveQueue.handleOnline()` using preserved `clientBatchId`s (never spawning a competing duplicate batch for an already-in-flight request).
  4. Rebasing pending local edits against newer remote versions reuses `conflictReconcile.ts` (`VERSION_CONFLICT` surfaces notice banner + keeps newer server state).
- **Version restore interaction (Phase 6E.5):**
  - After `restoreBoardVersion()` commits, emit `canvas:sync_required` (`{ documentId, serverRevision }`) and `version:created` so collaborators reload cleanly instead of sending stale pre-restore versions.

---

## 7. Integration with the Existing `CanvasTransport` Abstraction

Phase 6D already isolated persistence behind `CanvasTransport` (`client/src/services/documentService.ts`):

- **Keep `createRestCanvasTransport()` intact** as the default and fallback transport.
- **Add `createHybridSocketCanvasTransport(socket, restTransport)`:**
  - `loadSnapshot` / `updateDocumentMeta` continue using REST (clean HTTP caching, error handling, auth refresh).
  - `sendOps(batch)` — **safe Socket timeout & REST fallback semantics:**
    - If `socket.connected` is **false** before emitting, send via `restTransport.sendOps(batch)`.
    - If `socket.connected` is **true**, emit `canvas:ops` with an ack timeout (`8,000 ms`).
    - **CRITICAL — do NOT fire a concurrent duplicate REST fallback immediately on ack timeout:** A timed-out Socket.IO request may still be executing or already committed on the server. On timeout:
      1. Keep the batch marked **in-flight with the exact same `clientBatchId`** (no second overlapping mutation!).
      2. Perform bounded backoff retry/reconciliation: first run `loadSnapshot(localRevision)` (`?sinceRevision=`) to inspect canonical server state, and retry with the **same `clientBatchId`** only after timeout/disconnect settlement.
      3. Reconcile any committed `CREATE`s (idempotent UUIDs) and `UPDATE`/`DELETE`s (per-object `baseVersion` conflict check) against canonical server objects — never blindly overwrite newer server state.
    - `sendOpsKeepalive` always stays REST `fetch(..., { keepalive: true })`.
  - Zero rewrite required for `WhiteboardCanvas`, `documentReducer`, `historyManager`, `AutosaveQueue`, `ExportModal`, `VersionPreviewOverlay`, or `PresentationBar`!

---

## 8. Multi-User Comments & Reaction Synchronization

- Keep REST as the authoritative mutation path in Phase 7D (reusing `comment.service.ts` validation, ownership checks, rate limits, and race-free `createMany({ skipDuplicates: true })`).
- After each committed mutation in `comment.service.ts`, emit to `getDocumentRoom(documentId)`:
  - `comment:created` (new thread or reply DTO)
  - `comment:updated` (`id`, `body`, `updatedAt`)
  - `comment:deleted` (`deletedId`, `parentId`)
  - `comment:resolved` (`id`, `resolvedAt`, `resolvedBy`)
  - `comment:reaction_updated` (`commentId`, aggregated `reactions[]`)
- Clients merge updates idempotently by `comment.id` (deduplicating sender's own HTTP response vs. broadcast echo).

---

## 9. Image Asset Lifecycle & Authorization

- **Zero binary images over Socket.IO:** Uploads and downloads continue exclusively through authenticated Express routes (`POST /api/workspaces/:id/assets`, `GET /api/workspaces/:id/assets/:assetId`) with existing magic-byte validation, concurrency semaphore (`ASSET_MAX_CONCURRENT_UPLOADS`), and private R2 storage.
- **Live sync:** Only the small `IMAGE` `CanvasOp` JSON (`{ assetId, naturalWidth, naturalHeight, alt, opacity, groupId }`) travels over Socket.IO. Remote clients fetch the binary via `imageCache.ts`, which already deduplicates concurrent fetches and enforces RBAC on the HTTP route.
- **Asset deletion:** Existing `DELETE /assets/:assetId` `FOR UPDATE` vs `/ops` `FOR SHARE` deadlock-free lock order already protects concurrent multi-user REST/WS edits!
- **Prerequisite for live multi-user images in production:** Configure `R2_*` credentials (and verify CORS if API/client origins differ) before enabling live image uploads in production.

---

## 10. Rate Limits, Payload Limits, Abuse Protection & Observability

- **Socket.IO server options:**
  - `maxHttpBufferSize`: `1_000_000` (`1 MB` hard cap; `MAX_OPS_PER_BATCH = 100`, `MAX_BATCH_BYTES = 512 KB`).
  - `pingInterval`: `25_000`, `pingTimeout`: `20_000`, `connectionStateRecovery`: optional (keep REST delta sync authoritative even if recovery skips!).
- **Per-socket sliding-window rate limits (single-instance vs. multi-instance):**
  - **Single-instance limitation:** Today's `express-rate-limit` instances (default in-memory store) and any per-socket JS sliding-window `Map` are **process-local** — behind `N` replicas, an attacker gets up to `N×` the configured budget (and reconnects shift across instances).
  - **Multi-instance shared strategy (required before scaling > 1 replica):** Back REST limiters with a shared store (e.g. Redis via `rate-limit-redis`), back Socket.IO event limits (`canvas:ops`, `workspace:join`) with an atomic Redis counter/sliding-window keyed by `user:<id>` (sharing budget across REST `/ops` and Socket.IO `canvas:ops`), and pair with edge/WAF limits for unauthenticated handshake floods.
  - Per-event budgets:
    - `workspace:join`: `20 / min` per user.
    - `canvas:ops`: `120 / min` per user (shared budget with REST `canvasOpsRateLimiter`!).
    - `cursor:move`: `30 / sec` per socket (drop silently over budget).
    - `canvas:stroke_preview`: `35 / sec` per socket (drop silently over budget).
    - Disconnect abusive sockets sending repeated malformed payloads (`error:event` + counter cap).
- **Observability:**
  - Structured JSON logs with `socketId`, `userId`, `workspaceId`, `documentId`, `clientBatchId`, `revision`, `latencyMs` (never log raw tokens, cookies, or full freehand point arrays!).
  - Track counters/histograms: connected sockets, active rooms, `canvas:ops` ack latency, conflict count, delta-sync fallback count, `BatchIdempotencyCache` hit rate, and dropped cursor/preview frames.

---

## 11. Scaling Limitations of Process-Local `BatchIdempotencyCache`

Current `BatchIdempotencyCache(500, 10 min)` in `server/src/services/document.service.ts` is **process-local memory**:
- **Single-instance only:** Behind multiple Node processes/replicas, a retry routed to Instance B misses Instance A's cache.
- **Lost on restart/deploy:** A committed `UPDATE` whose response was lost before restart replays as `VERSION_CONFLICT` rather than returning the original `200` ack.
- **Fixed eviction:** More than 500 concurrent batches within 10 minutes evict warm entries.

**Recommended upgrade path (only when moving to multi-instance / Phase 7E):**
- **Option A — Durable PostgreSQL table `processed_op_batches` (preferred if already on Postgres without Redis):**
  - `(document_id, actor_id, client_batch_id)` unique PK, `response_json` JSONB, `created_at` indexed for TTL pruning (24h cleanup job). Inserted inside the **same transaction** as `applyCanvasOpsBatch` → true atomic exactly-once replay even across restarts and replicas!
  - *Trade-off:* small extra write/storage per batch; requires a Phase 7 migration approval.
- **Option B — Redis (`SET NX PX` + stored response JSON):**
  - Sub-millisecond shared cache across instances, zero Postgres growth.
  - *Trade-off:* non-atomic with Postgres commit (small crash window between DB commit & Redis write) + extra managed dependency.

---

## 12. Redis / Shared Coordination (Only Where Justified)

- **Single Node instance (MVP / early beta, ~100–500 concurrent users):** Do **not** add Redis yet — in-memory Socket.IO rooms + `Map` presence + PostgreSQL `FOR UPDATE` serialization keep operational cost and complexity near zero.
- **Horizontal scaling (2+ Node instances):** Add `@socket.io/redis-adapter` (pub/sub room broadcasts + cross-instance `fetchSockets()` eviction) and shared rate-limiter store. Note that cursor/presence ephemerals still stay out of PostgreSQL.

---

## 13. Deployment Topology & Environment Variables

- **Host requirement:** Persistent WebSocket-capable Node.js service (e.g., Railway / Render / Fly.io / container host). **Do not** deploy the Socket.IO server on stateless serverless functions (Vercel Functions do not hold long-lived WS rooms).
- **Split topology & required env vars:**
  - Frontend static SPA on Vercel/Netlify/CDN (`VITE_API_URL`, `VITE_WS_URL`).
  - Node/Express + Socket.IO server on persistent container host (`PORT`, `CLIENT_ORIGIN`, `DATABASE_URL` pooled with `sslmode=verify-full`, `DIRECT_URL` direct for migrations, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `COOKIE_DOMAIN`, `COOKIE_SECURE`, `COOKIE_SAME_SITE`, optional `REDIS_URL` when >1 WS replica, optional `R2_*` for live image assets).
- **Cookie, CORS & Origin validation matrix (do NOT assume one config works for every topology):**

  | Topology | `COOKIE_DOMAIN` | `COOKIE_SAME_SITE` | `COOKIE_SECURE` | CORS `credentials` & `CLIENT_ORIGIN` | CSRF / `Origin` Check |
  | --- | --- | --- | --- | --- | --- |
  | **Local dev** (Vite proxy `/api` & `/socket.io` on `localhost:5173`) | Unset (host-only) | `lax` | `false` (HTTP) | Exact `http://localhost:5173` + `credentials: true` | Allow `http://localhost:5173` on REST & WS handshake |
  | **Same root domain** (`app.example.com` + `api.example.com`, recommended prod) | `.example.com` (or host-only if proxied) | `lax` (same-site) | `true` (HTTPS) | Exact `https://app.example.com` + `credentials: true` (never `*`) | Strictly require exact `https://app.example.com` |
  | **Cross-site separate domains** (`synclayer.vercel.app` + `api.otherhost.com`) | Unset (host-only on API) | **`none`** *(mandatory for cross-site cookies!)* | **`true`** *(mandatory with `None`!)* | Exact frontend origin + `credentials: true` (never `*`) | Strictly enforce `Origin` allowlist + note browser third-party cookie restrictions |

  - Always keep `HttpOnly: true` on session cookies, never expose tokens to JavaScript or query strings, and verify both REST and Socket.IO handshake CORS/Origin rules match the chosen topology verbatim.
- **Reverse proxy:** Configure `trust proxy` explicitly (`app.set('trust proxy', 1)`), WebSocket `Upgrade`/`Connection` forwarding, and sticky sessions (required if Socket.IO HTTP long-polling fallback is enabled across multiple instances).

---

## 14. Testing Strategy, Rollout Stages, Failure Modes & Recovery

### Staged Rollout
- **7A:** Handshake auth, room authorization, revocation disconnect, multi-tab presence (`OWNER`/`EDITOR`/`VIEWER` matrix).
- **7B:** Ephemeral live cursors & stroke/drag previews (zero DB writes, strict throttling, `ActivePreviewLayer` isolation).
- **7C:** Hybrid `CanvasTransport`, live `canvas:ops` broadcast, delta/full reconnect catch-up, `canvas:sync_required` after version restore.
- **7D:** Live comments, threaded replies, resolve/reopen, reactions, and `ActivityLog` broadcasts.
- **7E:** Multi-instance durability (`processed_op_batches` migration or Redis adapter), load/soak testing (10+ concurrent editors on a 1,000-object board), and canary rollout behind a feature flag (`ENABLE_REALTIME_SYNC`).

### Verification Matrix
- **Unit:** Handshake cookie parser, per-socket rate limiter, cursor/preview throttle, room-auth matrix, gap detector & reconnect state machine.
- **Integration (real Neon + `socket.io-client`):** Unauthorized/revoked cookie rejection, IDOR cross-workspace join rejection, role downgrade live eviction, 2-client `CREATE`/`UPDATE`/`DELETE`/`RESTORE` convergence, concurrent edits producing consistent `VERSION_CONFLICT`, missed-packet `sinceRevision` recovery, version restore broadcast resync, and live comments/reactions dedupe.
- **Failure Modes & Recovery:**
  - *WS blocked by corporate firewall:* Socket.IO falls back to HTTP long-polling; `CanvasTransport` falls back to REST seamlessly.
  - *Server crash mid-edit:* Clients preserve pending ops in `AutosaveQueue`, auto-reconnect, run `sinceRevision` delta catch-up, and retry using stable `clientBatchId`.
  - *Duplicate delivery / echo:* Ignored cleanly via `clientBatchId` / canonical object `version` check.
  - *Neon cold-start / transient timeout:* Exponential backoff retries (`1s → 2s → 4s → 8s → 15s`) with clear `Retrying…` badge; zero silent data loss.
