# Go-SyncLayer — Production Deployment Runbook (Option A: Single-Origin)

Baseline: `feat/phase-6-whiteboard` (`c1112e1`, Phase 8A committed).  
Architecture: **one** Node.js service serving the built React SPA (`client/dist`), Express 5 API (`/api/*`), and Socket.IO (`/socket.io/*`) from a single HTTPS origin, backed by a **separate** Neon PostgreSQL production database in Singapore (`sin1`).

> **Strict boundary:** This document prepares Phase 8B.1 (Render) and 8B.2 (Neon). Do **not** provision databases, configure live secrets, push branches, run production migrations, or deploy services until explicitly approved.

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

## 4. GitHub Repository Connection Requirements

Current local state:
- `git remote -v` is **empty** (no GitHub remote attached yet).
- Target repository name: **`Go-SyncLayer`** (private or public per owner choice).
- Intended working branch: **`feat/phase-6-whiteboard`**.
- [ci.yml](../.github/workflows/ci.yml) currently triggers on `main` (`push` / `pull_request` to `main`).

Before publishing / connecting Render (when authorized):
1. Verify no `.env` or secret files are tracked (`git ls-files .env .env.*` must return only `.env.example`).
2. Confirm clean working tree and expected commit history on `feat/phase-6-whiteboard`.
3. Create the `Go-SyncLayer` GitHub repository and attach `origin`.
4. Choose branch strategy:
   - **Option 1 (direct deploy from working branch):** Push `feat/phase-6-whiteboard` and select `feat/phase-6-whiteboard` in Render Blueprint / Web Service settings.
   - **Option 2 (CI-gated `main`):** Push `feat/phase-6-whiteboard`, open PR into `main` so [ci.yml](../.github/workflows/ci.yml) runs `typecheck`, unit tests, `prisma:validate`, and `build`, then merge and deploy `main`.
5. Grant Render GitHub App access only to `Go-SyncLayer`.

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
- [ ] Opening a board establishes a same-origin Socket.IO WebSocket upgrade (`101` over `wss://`) and receives live presence.
- [ ] Attempting an image upload fails gracefully with `503 STORAGE_NOT_CONFIGURED` (R2 disabled).
- [ ] Verify no secrets appear in Render build/runtime logs.
- [ ] Note cold-start behavior after Render Free idle sleep (15 min) and confirm `DATABASE_URL` pooler reconnects cleanly.
