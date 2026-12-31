# Go-SyncLayer

**SyncLayer** — *Work together. Stay in sync.*

A full-stack, real-time collaborative workspace and whiteboard platform built with React, TypeScript, Konva, Node.js, Express 5, Socket.IO, PostgreSQL, and Prisma 7.

![Node.js](https://img.shields.io/badge/Node.js-24%20(.nvmrc)-339933?style=flat-square&logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=111827)
![Express](https://img.shields.io/badge/Express-5-111827?style=flat-square&logo=express&logoColor=white)
![Socket.IO](https://img.shields.io/badge/Socket.IO-4-010101?style=flat-square&logo=socket.io&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-7-2D3748?style=flat-square&logo=prisma&logoColor=white)
![Deployment](https://img.shields.io/badge/Production%20Deploy-Blocked%20on%20Prod%20Migrations-F59E0B?style=flat-square)

> **Project Status:** Application implementation, real-time collaboration engine (including Socket.IO HTTP polling fix `707b1a6`), Render Free `20s`/`25s` shutdown alignment (`96784ab`), local Windows launcher (`go-syncLayer.bat`, `92f450d`), and deployment runbook are **committed and published** on the private repository `MANOOOOOOJ/Go-SyncLayer` (`feat/phase-6-whiteboard`). Standalone Neon production project **`synclayer-prod`** (`ap-southeast-1`, Postgres 18, Managed Better Auth disabled) is created with **`0` tables** awaiting migration execution, and the Render Blueprint preview **passed validation** with zero errors or warnings. **Live Render deployment (Phase 8E) has not yet been executed.**

---

## Feature Overview

### Implemented & Operational (`feat/phase-6-whiteboard` @ `96784ab`)

- **Marketing Landing & Design System:** Responsive landing page, token-driven pastel UI primitives, accessible `MotionConfig` animations, route-level lazy loading, and custom 404 view.
- **Authentication & Session Security:** Registration, login, logout, profile editing, password change (revokes all sessions), `bcryptjs` password hashing, HTTP-only JWT access cookies + SHA-256 hashed rotating refresh sessions (`familyId` reuse detection), strict JWT claim validation, Origin/CSRF protection, Helmet CSP, and rate limiting.
- **Workspaces, RBAC, Invitations, Templates & Explore:**
  - Full workspace CRUD, archiving, atomic ownership transfer, and `OWNER` / `EDITOR` / `VIEWER` authorization enforced identically across REST, Socket.IO, and UI via `hasWorkspacePermission()`.
  - Secure invitation links delivered via URL hash fragments (`/invite#token=...`, posted in request body — never logged or sent in query strings), expiry, revocation, `maxUses` concurrency safety, and member role management.
  - 7 starter workspace templates (Brainstorming Board, Project Planning, Mind Map, Study Planner, Team Meeting, Design Thinking, Flowchart) with previews.
  - Public read-only `/explore` gallery exposing only `PUBLIC`, non-archived workspaces.
- **Collaborative Whiteboard Engine (Konva):**
  - Tools: Select (`V`), Pan (`P` / `H`), Freehand (`F`), Eraser (`E`), Rectangle (`R`), Circle (`O`), Line (`L`), Arrow (`A`), Text (`T`), Sticky Note (`N`), and Image (`IMAGE`).
  - Zoom/pan viewport persistence, fit-to-screen, dot grid toggle, multi-selection & marquee selection, grouping/ungrouping, clipboard copy/paste/duplicate, keyboard shortcut help modal, and read-only Presentation Mode.
  - Viewport culling, freehand simplification, and reproducible 1,000-object engine benchmarking (`WhiteboardBenchmark.test.ts`).
- **Persistence, History & Export:**
  - Debounced (`750ms` / `2000ms` max wait) single-flight `AutosaveQueue` with UTF-8 byte-aware 100-op batching, stable `clientBatchId` retry safety, PostgreSQL `canvas_op_batches` idempotency receipts (24h TTL), `VERSION_CONFLICT` / `ID_CONFLICT` protection, and 100-entry undo/redo history.
  - Board version history (`MANUAL`, `AUTO`, `PRE_RESTORE`, `RESTORE`), read-only preview overlay, and revision-checked restore (`board_versions`).
  - Threaded comments, object-linked and board-pinned markers, resolve/reopen, and allowlisted emoji reactions (`board_comments`, `comment_reactions`).
  - Full-board **PNG** and lazy-loaded **PDF** export (`jspdf`, fit-to-page and multi-page up to 24 pages, transparent/white backgrounds, optional comment markers).
- **Real-Time Collaboration & Resilience (Socket.IO):**
  - Dynamically loaded `socket.io-client` authenticated via HTTP-only session cookie, Origin validation, room-scoped RBAC, and live collaborator presence (`EDITING` / `VIEWING`).
  - Throttled ephemeral live cursors (`cursor:move`), freehand stroke previews, drag previews, and transform previews bypassing PostgreSQL.
  - Authoritative operation broadcasting, revision-ordered reconciliation (`highestObservedRevision` vs contiguous `lastSyncedRevision`), bounded out-of-order buffering, `35s` ack timeouts, explicit `SERVER_DRAINING` handling, offline/refocus recovery, recovery snapshot export, and advisory `BroadcastChannel` cross-tab sync.
  - Graceful server drain tracking (`httpDrain`), `/api/health` + `/api/health/ready`, structured JSON sync telemetry, lock-order consistency (`workspaces → canvas_documents → workspace_assets`), and fail-closed `testTargetGuard.ts` isolation for live DB tests.
- **Production Hosting Readiness (Phase 8A–8D.3.1):**
  - Single-origin Express static SPA serving (`SERVE_STATIC_SPA`), strict production environment validation (`TRUST_PROXY`, `COOKIE_SECURE`, HTTPS `CLIENT_ORIGIN`, distinct JWT secrets, production `dotenv` guard), case-insensitive API/Socket.IO path guards, tightened production CSP (`wss:` only), Socket.IO HTTP polling + WebSocket attachment-order fix, Render Free `20s`/`25s` graceful shutdown alignment, [render.yaml](render.yaml), [go-syncLayer.bat](go-syncLayer.bat), and [docs/production-deployment.md](docs/production-deployment.md).

### Implemented — Requires Configuration (Disabled Until Configured)
- **Cloudflare R2 Image Storage (`workspace_assets` / `IMAGE`):** The upload API (`multer`), structural header validator, concurrency cap, `R2AssetStorage` / `InMemoryAssetStorage` adapters, and canvas `IMAGE` object support are implemented in code and schema, but **disabled** until all 5 server-only `R2_*` production credentials are configured (upload requests return `503 STORAGE_NOT_CONFIGURED`).

### Pending Production Launch (Phase 8D.4–8F)
- **Database Migrations & Live Render Deploy:** Standalone Neon project `synclayer-prod` is provisioned (`ap-southeast-1`, Postgres 18, `neondb`, Managed Better Auth disabled, `0` tables) and Render Blueprint preview passed with zero errors/warnings. Applying the 5 committed migrations via `DIRECT_URL`, configuring the 5 `sync: false` dashboard variables, deploying the Render service, and running post-deploy smoke tests have **not** been executed yet.

### Sample / Placeholder UI Currently Retained
- `NotificationsPage` (`/notifications`) and the dashboard collaborator/activity side panels currently render **explicitly labeled sample data**. Backend `ActivityLog` records are written for workspace mutations, while persisted notification feeds, unread badges, and live Socket.IO notification pushes remain on the roadmap.

---

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19.3, Vite 8.4, TypeScript 5.9, Tailwind CSS v4.3, Konva 10 + `react-konva` 19, Framer Motion 15, Lucide React, React Router 7, `jsPDF` 4.2 (lazy-loaded), `socket.io-client` 4.8 (lazy-loaded), Zod 4 |
| **Backend** | Node.js 24 (`.nvmrc`; engines `^22.22.2 \|\| ^24.15.0 \|\| >=26.0.0`), Express 5.3, TypeScript 5.9, Socket.IO 4.8, Zod 4, `multer` 2.5, `@aws-sdk/client-s3` (optional R2) |
| **Database** | PostgreSQL, Prisma 7.10 (`@prisma/adapter-pg` + `pg` 8.23), 5 committed migrations (14 tables in `public`) |
| **Auth & Security** | `bcryptjs` 3, `jsonwebtoken` 9, HTTP-only cookies, Helmet 9, CORS allowlist, `express-rate-limit` 8 |
| **Shared** | `@synclayer/shared` — TypeScript DTOs, Zod validation schemas, RBAC permission matrix, canonical canvas utils, sync constants, starter templates |
| **Testing & CI** | Vitest 5.1, Testing Library, Supertest 7.3, jsdom 31, GitHub Actions ([.github/workflows/ci.yml](.github/workflows/ci.yml)) |

---

## Architecture Overview

Go-SyncLayer uses an **Option A single-origin deployment model** in production: one Node.js process serves the built React SPA (`client/dist`), REST API (`/api/*`), and Socket.IO (`/socket.io/*`) over a single HTTPS origin, avoiding cross-origin cookie complexity.

```text
Go-SyncLayer/
├── .github/workflows/ci.yml    # CI checks (main branch trigger: env guard, validate, typecheck, test, build)
├── shared/src/                 # @synclayer/shared — types, constants, templates, Zod schemas, canonical utils
├── server/src/
│   ├── config/                 # env validation (prod guardrails), CORS, Prisma/pg client
│   ├── controllers/            # auth, workspace, invitation, document, comment, version, asset
│   ├── middleware/             # auth, workspaceAuth, csrfOrigin, rateLimiter, uploadConcurrency, validate, errorHandler
│   ├── routes/                 # health, auth, explore, templates, workspaces, invitations, documents, comments, versions, assets
│   ├── services/               # transactional business logic & lock-ordered DB mutations
│   ├── socket/                 # cookie handshake auth, presence manager, realtime bus, Socket.IO handlers
│   ├── storage/                # AssetStorage interface, R2AssetStorage, InMemoryAssetStorage
│   ├── utils/                  # graceful drain, structured sync telemetry, image validation, crypto/cookies/tokens
│   └── __tests__/              # 13 unit/HTTP smoke suites + 9 guarded DB integration/chaos suites
├── client/src/
│   ├── components/             # UI primitives, auth guards, dashboard panels, whiteboard & engine modules
│   ├── context/                # AuthContext, RealtimeContext (lazy socket.io-client)
│   ├── layouts/                # AppShellLayout
│   ├── pages/                  # Landing, Login/Signup, Dashboard, Workspaces, Detail, Templates, Explore, Invite, Whiteboard, Profile, Settings, Notifications
│   ├── services/               # REST & Socket service clients
│   ├── utils/                  # cn helper, BroadcastChannel cross-tab coordinator
│   └── __tests__/              # 21 Vitest suites (incl. 1,000-object benchmark)
├── prisma/
│   ├── schema.prisma           # 14 PostgreSQL models & enums
│   ├── migrations/             # 5 committed additive migrations
│   └── seed.ts                 # Placeholder dev-only seed skeleton (no production seeding)
├── docs/
│   └── production-deployment.md # Render + production Neon provisioning & migration runbook
├── prisma.config.ts            # Prisma 7 datasource config (prefers DIRECT_URL for migrations)
├── render.yaml                 # Render Blueprint (singapore, free, 1 instance, /api/health/ready, 50s drain)
└── .env.example                # Environment variable template (placeholders only)
```

---

## Project Status Summary

| Category | Status | Scope |
| :--- | :--- | :--- |
| **Implemented Locally** | Complete | Full-stack application across monorepo (`shared`, `server`, `client`), 5 Prisma migrations, and automated test suites (`shared`: 1, `client`: 21, `server`: 13 unit/smoke + 9 guarded integration/chaos suites). |
| **Committed & Published** | Complete (`96784ab`) | Private GitHub repo `MANOOOOOOJ/Go-SyncLayer`, branch `feat/phase-6-whiteboard` (`17` commits: `ef47641` → `96784ab`), including Socket.IO polling fix, `go-syncLayer.bat`, updated `README.md`, and Render Free shutdown alignment. |
| **Neon Production Project** | Provisioned (`0` tables) | Standalone org `synclayer-production` → `synclayer-prod` (`ap-southeast-1`, Postgres 18, `neondb`, Managed Better Auth disabled). Awaiting clean-shell `prisma migrate deploy`. |
| **Production Deployment** | Blocked on Migrations | Render Blueprint preview passed (zero errors/warnings; no service created yet). Pending 5 migrations, 5 `sync: false` dashboard vars, live Render deploy, and smoke verification. |
| **Live Object Storage** | Optional / Disabled | Cloudflare R2 adapters are implemented; all 5 `R2_*` variables remain intentionally unset (uploads return `503 STORAGE_NOT_CONFIGURED`). |

### Verified Milestone History (`feat/phase-6-whiteboard`)

| Milestone | Commit | Summary |
| :--- | :--- | :--- |
| Foundation | `ef47641` | Monorepo scaffolding, `@synclayer/shared`, Prisma schema, health check, CI workflow |
| Design & Landing | `1023b5b` | Pastel design system, illustrations, responsive landing page |
| Dashboard Shell | `eb39fe8` | Responsive dashboard, sidebar/navigation shell, route skeleton |
| Auth & Core DB | `53c5e8a` | Initial Neon migrations, JWT cookie + rotating session auth, protected routes |
| Workspaces & Discovery | `3b02a47` | Workspace CRUD, RBAC, hash-fragment invitations, templates, public `/explore` |
| Collaborative Whiteboard | `454470a`, `24a8074` | Konva engine, drawing tools, autosave/history, grouping, comments, image pipeline, PNG/PDF export, version history, presentation mode, 1,000-object benchmark |
| Real-Time Sockets & Presence | `9b9eaf3` | Cookie-authenticated Socket.IO, room RBAC, live presence, lazy `socket.io-client` |
| Live Cursors & Previews | `c0d8739` | Ephemeral cursors, freehand/drag/transform previews, presence hydration hardening |
| Authoritative Canvas Sync | `be436d4` | DB-backed `canvas_op_batches` idempotency, real-time op broadcast, revision reconciliation |
| Reliability & Hardening | `c6de637` | Graceful drain, lock-order consistency, offline/timeout recovery, sync telemetry, `testTargetGuard.ts` isolation |
| Production Hosting Prep | `c1112e1`, `884e6e1` | Same-origin SPA hosting, strict prod env/CSP guardrails, `render.yaml`, deterministic retry test, Neon/Render deployment runbook |
| Polling Fix, Launcher & Free Shutdown | `707b1a6`, `92f450d`, `833b1de`, `96784ab` | Express-before-Engine.IO listener order (restores Socket.IO HTTP polling), `go-syncLayer.bat` Windows launcher, README refresh, Render Free `20s`/`25s` shutdown alignment |

---

## Development Setup

### Prerequisites
- **Node.js** `24` (matches `.nvmrc`; supported range in `package.json`: `^22.22.2 || ^24.15.0 || >=26.0.0`)
- **PostgreSQL** 16+ (local instance or dedicated development Neon project)

> **Windows PowerShell:** If `npm.ps1` is blocked by execution policy, use `npm.cmd` and `npx.cmd`.

### 1. Install dependencies
```bash
npm install
```

### 2. Configure environment variables
```bash
cp .env.example .env
```
Populate the local values in `.env` (never commit `.env` or real credentials):
- `DATABASE_URL` (and optional `DIRECT_URL` for unpooled migrations on PgBouncer/Neon)
- `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` (two distinct random values, ≥ 32 chars each):
  ```bash
  node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
  ```
- Keep `TRUST_PROXY=false`, `SERVE_STATIC_SPA=false`, and `COOKIE_SECURE=false` for local HTTP development.
- Leave all 5 `R2_*` variables blank to run with image uploads disabled (`503 STORAGE_NOT_CONFIGURED`).
- Keep `VITE_API_URL=http://localhost:4000/api` and `VITE_WS_URL=http://localhost:4000` locally (leave blank in Option A same-origin production builds).

See [.env.example](.env.example) for the complete list of server and client variables.

### 3. Generate Prisma client & apply development migrations
```bash
npm run prisma:validate
npm run prisma:generate
npm run prisma:migrate
```
*(Note: `prisma/seed.ts` is currently a skeleton stub that logs a readiness message without inserting demo data. Never run seed scripts against production.)*

### 4. Start development servers
On Windows, launch both backend and frontend in separate windows with safety checks, `/api/health/ready`, Socket.IO, and Vite proxy verification via:
```bat
go-syncLayer.bat
go-syncLayer.bat check
go-syncLayer.bat stop
```
Or start cross-platform with npm:
```bash
# Shared watch build, Express/Socket.IO server (port 4000), and Vite dev server (port 5173)
npm run dev

# Or run separately:
npm run dev:server
npm run dev:client
```

---

## Testing, Typecheck & Build

```bash
# Typecheck all workspaces (@synclayer/shared, @synclayer/server, @synclayer/client)
npm run typecheck

# Run all workspace test suites
npm test

# Run individual workspaces
npm test -w @synclayer/shared
npm test -w @synclayer/server
npm test -w @synclayer/client

# Production build (shared -> prisma generate -> server -> client)
npm run build
```

> **Live DB integration guard:** The 9 server `*.integration.test.ts` suites skip when database/auth env vars are unset (as in CI) and fail closed via `testTargetGuard.ts` if a database URL is set without an explicit non-production `SYNCLAYER_ALLOWED_TEST_DB_HOSTS` allowlist.

**Verification baseline (Phase 8A commit `c1112e1`):** monorepo `typecheck`, production `build` (main client chunk `492.87 kB`, lazy whiteboard chunk `476.17 kB`), `@synclayer/client` (`21/21` suites, `87/87` tests), and server routing/config suites (`health.test.ts` + `prodConfig.unit.test.ts`: `19/19` tests). No new full application test run has been executed for docs-only commit `884e6e1` or this local `README.md` revision.

---

## Production Deployment

Production deployment follows **Option A (single-origin Node.js service on Render + separate Singapore Neon PostgreSQL database)**. See the complete checklist, environment variable matrix, migration ordering, explicit `prisma migrate deploy` commands, and post-deploy smoke-test plan in:

- [docs/production-deployment.md](docs/production-deployment.md)
- [render.yaml](render.yaml)

*Note: Production provisioning of `synclayer-prod` and Render Blueprint preview are complete; production migrations, live secrets, and Render deployment have not been executed yet.*

### Known Limitations & Security Notes
- **Render Free & Neon Free:** Single instance (`numInstances: 1`), `0.1 CPU` / `512 MB RAM`, 15-min idle sleep + cold-start latency, `30s` `SIGTERM` window (server drains `20s` / forced exit `25s`), Neon scale-to-zero (`6h` history).
- **Single-node Socket.IO:** Presence, cursors/previews, and canvas op rate limits are process-local (never scale past 1 instance without Redis Pub/Sub).
- **Dependency audit (`npm audit`):** `0` vulnerabilities in runtime Express/Socket.IO/React/Konva/pg/auth/Zod/jsPDF/multer/AWS SDK packages; `4` high advisories trace solely to root CLI `prisma@7.10.1` (`mysql2` — unused on PostgreSQL — and `@prisma/config` → `effect`, fix requires semver-major `prisma@8.0.1`, deferred post-launch).
- **Local offline mode:** `go-syncLayer.bat` runs full-stack local dev against the development `.env` database (refusing production configs); standalone offline DB/storage architecture is deferred to Phase 10.

---

## Screenshots

The Landing Page, Dashboard, Workspaces, Templates, Explore, and Collaborative Whiteboard (including comments, version history, export modal, presentation mode, live cursors, and presence) are implemented and verified locally. Repository-tracked screenshots are not yet committed; curated screenshots from the live deployment will be added after Phase 8D goes live.

---

## Future Roadmap (Unimplemented)

- **Production Launch (Phase 8D):** Provision separate Singapore production Neon database, apply the 5 committed migrations, configure Render dashboard secrets, deploy live service, and run smoke checks.
- **Live Notifications & Activity UI:** Wire persisted `Notification` records, backend `ActivityLog` feeds, unread badge counts, and real-time Socket.IO notification pushes (replacing sample UI on `/notifications` and dashboard side panels).
- **Live Object Storage:** Provision a Cloudflare R2 bucket and configure the 5 server-only `R2_*` credentials to enable persisted image uploads in production.
- **Multi-Board Management UI:** Create, rename, switch, and delete multiple boards within a workspace.
- **SVG Export:** Add vector export alongside the existing PNG and PDF exporters.
- **Horizontal Scaling:** Add `@socket.io/redis-adapter` (and a durable outbox / event bus if moving beyond single-node Option A1).
- **CI Integration & E2E Coverage:** Add an isolated PostgreSQL service container for live DB integration tests and Playwright multi-context collaboration tests in GitHub Actions.
