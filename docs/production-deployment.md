# Go-SyncLayer — Production Deployment Runbook (Option A: Single-Origin)

Baseline: `feat/phase-6-whiteboard` (`96784ab`, Phase 8D.3.1 committed).

Architecture: **one** Node.js service serving the built React SPA (`client/dist`), Express 5 API (`/api/*`), and Socket.IO (`/socket.io/*`) from a single HTTPS origin, backed by standalone Neon production project **`synclayer-prod`** (`synclayer-production` org, `ap-southeast-1`, Postgres 18, `neondb`, Managed Better Auth disabled).

> **Current live state:** `synclayer-prod` is provisioned (`0` tables in `public`, awaiting `prisma migrate deploy`) and the Render Blueprint preview passed validation with zero errors or warnings. Live Render deployment, secrets, and smoke tests have **not** been executed yet.

---

## 1. Render Hosting Configuration (`render.yaml`)

Reuses the existing [render.yaml](../render.yaml) Blueprint without redesign:

| Setting | Value | Notes |
| --- | --- | --- |
| `type` / `runtime` | `web` / `node` | Single Express + Socket.IO process |
| `region` | `singapore` | Co-located with Neon `sin1` |
| `plan` | `free` | Sleeps after ~15 min idle; cold start on first request |
| `numInstances` | `1` | Required for single-node Socket.IO (no Redis adapter) |
| `NODE_VERSION` | `"24.16.0"` | Matches local verified `v24.16.0`, `.nvmrc` (`24`), and `engines.node` (`^22.22.2 \|\| ^24.15.0 \|\| >=26.0.0`) |
| `buildCommand` | `npm ci --include=dev && npm run build` | Ensures `prisma`, `typescript`, `vite`, and `@types/*` install even though `NODE_ENV=production` is set on the service |
| `startCommand` | `npm run start -w @synclayer/server` | Starts `node dist/index.js` only — **never** runs migrations or seeds |
| `healthCheckPath` | `/api/health/ready` | Readiness probe stays accessible during drain |
| `Shutdown window` | `30s` platform default | Render Free does not support `maxShutdownDelaySeconds`; server drain / forced-exit defaults are tuned to `20s` / `25s` to finish within Render Free's `30s` `SIGTERM` window |

### Blueprint Compatibility Verification (before live cutover)
- Confirm during Render Blueprint preview that `region: singapore`, `plan: free`, `numInstances: 1`, and `NODE_VERSION: "24.16.0"` are accepted without warnings (and `maxShutdownDelaySeconds` is omitted on Free).
- Confirm `dist/index.js` and `client/dist/index.html` are produced by `npm run build` (`server/src/index.ts` resolves `client/dist` relative to `import.meta.url` and fails fast when `SERVE_STATIC_SPA=true` without `index.html`).
- Confirm **no** Redis service, **no** Cloudflare R2 bucket, and **no** `VITE_*` variables are declared or added.

---

## 2. Production Environment Variable Checklist

Set secret and environment-specific values **only** in the Render Dashboard (`sync: false` in `render.yaml`). Never commit real values or print them in logs.

### Blueprint-Managed (non-secret, committed in `render.yaml`)
| Variable | Value | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `production` | Enables strict validation, skips `.env` loading, tightens CSP (`wss:` only) |
| `NODE_VERSION` | `24.16.0` | Matches `.nvmrc` and `package.json` `engines.node` |
| `TRUST_PROXY` | `1` | Single Render proxy hop (unbounded `true` is rejected in production) |
| `SERVE_STATIC_SPA` | `true` | Express serves `client/dist` on the same origin |
| `COOKIE_SECURE` | `true` | Required in production over HTTPS |
| `COOKIE_SAME_SITE` | `lax` | Required for same-origin SPA (`none` is rejected when `SERVE_STATIC_SPA=true`) |
| `ASSET_MAX_CONCURRENT_UPLOADS` | `2` | Bounded in-memory multipart concurrency (inactive while R2 is disabled) |

### Dashboard-Managed Secrets & Environment-Specific (`sync: false`)
| Variable | Requirement |
| --- | --- |
| `CLIENT_ORIGIN` | **Exact HTTPS origin** of the Render service (e.g. `https://<service>.onrender.com`). No wildcard `*`, no trailing slash, no path/query/credentials, no `localhost` or loopback. |
| `DATABASE_URL` | **Pooled** production Neon PostgreSQL connection string (`-pooler` hostname, `sslmode=require`). Used at runtime by Express/Prisma. |
| `DIRECT_URL` | **Direct (unpooled)** production Neon PostgreSQL connection string (no `-pooler`, `sslmode=require`). Used **only** for explicit `prisma migrate deploy` runs. |
| `JWT_ACCESS_SECRET` | Cryptographically random secret, **>= 32 characters**, **distinct** from `JWT_REFRESH_SECRET`. |
| `JWT_REFRESH_SECRET` | Cryptographically random secret, **>= 32 characters**, **distinct** from `JWT_ACCESS_SECRET`. |

Secret generation command (run locally only when authorized — never paste output into Git, issues, or chat):
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```
Run twice to produce two independent secrets.

### Intentionally Unset / Disabled in Phase 8B
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT` — leave **all 5** unset/blank (image upload endpoint returns `503 STORAGE_NOT_CONFIGURED`). Partial configuration fails server startup.
- Redis / `REDIS_URL` — not used in Option A single-instance mode.
- `VITE_API_URL`, `VITE_WS_URL` — leave **unset/blank** during Render builds so the SPA uses relative `/api` and current-origin Socket.IO.
- `TEST_DATABASE_URL`, `SYNCLAYER_ALLOWED_TEST_DB_HOSTS`, `SEED_DEMO_PASSWORD` — **never** set in production.

### Optional Tuning (defaults already safe in `server/src/config/env.ts`)
- `PORT` — injected automatically by Render (default `4000` locally).
- `ACCESS_TOKEN_TTL` (`15m`), `REFRESH_TOKEN_TTL_DAYS` (`7`), `BCRYPT_ROUNDS` (`12`, production minimum `10`).
- `RATE_LIMIT_WINDOW_MS` (`900000`), `RATE_LIMIT_MAX_REQUESTS` (`100`).
- `COOKIE_DOMAIN` — leave blank for single-origin Render hostname.

---

## 3. Production Neon Provisioning & Migration Runbook (8B.2)

### 3.1 Provision Separate Production Project (when authorized)
1. Create a **new, dedicated** Neon project (do **not** reuse the development `synclayer` project or credentials).
2. Select region **Singapore (`aws-ap-southeast-1` / `sin1`)** to match Render `singapore`.
3. Do **not** enable Managed Better Auth; SyncLayer uses its own Prisma-backed session authentication. Never modify or delete `neon_auth` tables if present.
4. Copy the **pooled** connection string (`-pooler`) → `DATABASE_URL` and **unpooled** connection string → `DIRECT_URL`, both keeping `sslmode=require` (and `channel_binding=require` if provided by Neon).
5. Confirm `public` schema starts with `0` tables before applying migrations.

### 3.2 Verified Committed Migrations (in exact chronological order)
Provider lock: [migration_lock.toml](../prisma/migrations/migration_lock.toml) (`provider = "postgresql"`).

| # | Migration Directory | Scope (`public` schema only) | Destructive Ops |
| --- | --- | --- | --- |
| 1 | `20261227160717_init_auth_and_core_schema` | Core enums (`PlanTier`, `WorkspaceVisibility`, `WorkspaceRole`, `InvitationRole`, `CanvasObjectType`, `ActivityAction`, `NotificationType`) and 9 tables (`users`, `sessions`, `workspaces`, `workspace_members`, `invitations`, `canvas_documents`, `canvas_objects`, `activity_logs`, `notifications`) | None |
| 2 | `20261228061048_add_board_comments_and_reactions` | `board_comments`, `comment_reactions`, indexes, FKs | None |
| 3 | `20261228142347_add_workspace_assets_and_image_object_type` | `ALTER TYPE "CanvasObjectType" ADD VALUE 'IMAGE'`, `workspace_assets`, indexes, FKs | None |
| 4 | `20261228153008_add_board_versions` | `BoardVersionReason` enum, `board_versions`, indexes, FKs | None |
| 5 | `20261230035350_add_canvas_op_batches` | `canvas_op_batches`, PK, `expires_at` index, FKs | None |

Resulting application tables: **14** tables in `public` (+ `_prisma_migrations`).

### 3.3 Exact Production Migration Command (explicit operator step)
`prisma.config.ts` imports `dotenv/config` unconditionally and prefers `DIRECT_URL`. To guarantee local dev `.env` credentials are **never** picked up accidentally, run `prisma migrate deploy` from a clean directory/shell (or CI runner without a `.env` file) with the production `DIRECT_URL` exported solely for that command:

**PowerShell (clean session, no `.env` in env override):**
```powershell
$env:DIRECT_URL = '<PROD_NEON_DIRECT_URL>'
$env:DATABASE_URL = $env:DIRECT_URL
npx.cmd prisma migrate deploy
npx.cmd prisma migrate status
Remove-Item Env:DIRECT_URL, Env:DATABASE_URL
```

**POSIX shell (Linux / macOS / CI runner without `.env`):**
```bash
DIRECT_URL='<PROD_NEON_DIRECT_URL>' DATABASE_URL='<PROD_NEON_DIRECT_URL>' npx prisma migrate deploy
DIRECT_URL='<PROD_NEON_DIRECT_URL>' DATABASE_URL='<PROD_NEON_DIRECT_URL>' npx prisma migrate status
```

Safety rules:
- Confirm target hostname is the **production** Neon project (never dev) before running `migrate deploy`.
- **Never** add `prisma migrate deploy`, `prisma migrate dev`, `prisma db push`, or `prisma/seed.ts` to Render's `startCommand` or `buildCommand`.
- **Never** run `npm run prisma:seed` against production.
- **Never** run integration tests against production (guarded by `testTargetGuard.ts`).

---

## 4. GitHub Repository Connection State

Verified live state:
- Repository: **`MANOOOOOOJ/Go-SyncLayer`** (**Private**, `isPrivate: true`).
- Remote `origin`: `https://github.com/MANOOOOOOJ/Go-SyncLayer.git`.
- Published branch: **`feat/phase-6-whiteboard` only** (Render GitHub App connected and scoped to `Go-SyncLayer` and `sunbun`).
- [ci.yml](../.github/workflows/ci.yml) currently triggers on `main` (`push` / `pull_request` to `main`). Open/merge a PR to `main` later if you want GitHub Actions running automatically on default merges.

Pre-push checklist:
1. Verify `git ls-files .env .env.*` returns only `.env.example`.
2. Confirm clean working tree and expected commit history before pushing.
3. Keep repository visibility **private** unless separately approved.

---

## 5. Deployment Sequence & Post-Deploy Smoke Checklist

### Sequence (all steps require separate approval)
1. Publish `Go-SyncLayer` to GitHub (Section 4).
2. Provision separate production Neon project in Singapore (`sin1`) (Section 3.1).
3. Run explicit `npx prisma migrate deploy` and `npx prisma migrate status` against production `DIRECT_URL` (Section 3.3). Verify `5` applied migrations and `0` pending.
4. Create Render Web Service via Blueprint (`render.yaml`), verifying `singapore`, `free`, `numInstances: 1`, `NODE_VERSION: "24.16.0"`, and Render Free's `30s` platform shutdown window (server drain `20s` / forced exit `25s`).
5. Populate the 5 `sync: false` dashboard variables (`CLIENT_ORIGIN`, `DATABASE_URL`, `DIRECT_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`). Keep R2, Redis, and `VITE_*` unset.
6. Trigger first deploy (note: if Render assigns the hostname on first create, update `CLIENT_ORIGIN` to the exact `https://<service>.onrender.com` URL and redeploy).
7. Execute the smoke-test checklist below.

### Post-Deploy Smoke-Test Checklist
- [ ] `GET /api/health` returns `200` JSON.
- [ ] `GET /api/health/ready` returns `200` JSON with DB connectivity ready.
- [ ] `GET /` and deep links (e.g., `/login`, `/explore`) serve `200 text/html` SPA shell on hard refresh.
- [ ] `GET /API/missing` returns `404 application/json` (never SPA HTML).
- [ ] `GET /assets/<missing>.js` returns `404` (never SPA HTML); existing `/assets/*` returns `200` with immutable `Cache-Control`.
- [ ] Response headers include Helmet CSP with `connect-src 'self' wss:` (no `ws:` in production).
- [ ] Sign up / sign in sets cookies with `HttpOnly; Secure; SameSite=Lax` (verify in browser DevTools, then clean up test account or use a dedicated smoke account).
- [ ] Socket.IO HTTP polling (`GET /socket.io/?EIO=4&transport=polling`) returns `200` starting with `0{"sid":...}` and follow-up POST `40` + GET returns `44` + `UNAUTHORIZED` (never Express `404`).
- [ ] Opening a board establishes a same-origin Socket.IO WebSocket upgrade (`101` over `wss://`) and receives live presence.
- [ ] Attempting an image upload fails gracefully with `503 STORAGE_NOT_CONFIGURED` (R2 disabled).
- [ ] Verify no secrets appear in Render build/runtime logs.
- [ ] Note cold-start behavior after Render Free idle sleep (15 min) and confirm `DATABASE_URL` pooler reconnects cleanly.

---

## 6. Operational Limits, Recovery & Troubleshooting

- **Render Free limits:** `0.1 CPU`, `512 MB RAM`, single instance only (`numInstances: 1`), spins down after ~15 minutes of inactivity (first request wakes the container), `30s` `SIGTERM` shutdown window (server drains for `20s`, forces exit at `25s`).
- **Neon Free limits:** Serverless scale-to-zero (`0.25 ↔ 2 CU`, `6h` point-in-time history retention). Cold wake latency is mitigated by `connect_timeout=30` in `prisma.config.ts` and `connectionTimeoutMillis: 30_000` in `server/src/config/db.ts`.
- **Single-node Socket.IO:** Presence, ephemeral cursors/previews, and per-user/doc op rate counters are process-local. Never raise `numInstances` above `1` without adding a Redis Pub/Sub adapter and shared limiter store.
- **Node build failure on Render:** If Render's builder rejects exact patch `NODE_VERSION: "24.16.0"`, change it to `"24"` in `render.yaml` (matches `.nvmrc` and `engines.node`) and re-sync.
- **Failed migration recovery:** Do **not** run `prisma migrate reset` or manual DDL against production. Inspect `npx prisma migrate status` against `DIRECT_URL` and resolve forward using Neon's `6h` history / backup restore if necessary.
- **Failed startup due to env validation:** `server/src/config/env.ts` rejects missing `DATABASE_URL`, HTTP/wildcard/trailing-slash `CLIENT_ORIGIN`, `TRUST_PROXY=true`, `COOKIE_SECURE=false`, `COOKIE_SAME_SITE=none` with `SERVE_STATIC_SPA=true`, short/identical JWT secrets, or partial `R2_*` config — fix the variable in Render Dashboard and redeploy.
- **Client retry safety on restart:** During restarts, new writes return `503 SERVER_DRAINING` (`outcomeUnknown: false`, retryable). Any in-flight op interrupted before commit rolls back atomically in PostgreSQL, and `AutosaveQueue` retries with the same `clientBatchId` backed by `canvas_op_batches` idempotency receipts (24h TTL).
