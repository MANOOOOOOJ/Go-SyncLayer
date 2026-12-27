# Go-SyncLayer

**SyncLayer** — *Work together. Stay in sync.*

A full-stack, real-time collaborative workspace and whiteboard platform built with React, TypeScript, Konva, Node.js, Express, Socket.IO, PostgreSQL, and Prisma.

> **Current Status:** Phase 1 complete (project architecture, monorepo scaffolding, shared contracts, Prisma schema, and runnable health-check foundation). Feature phases 2–10 are built sequentially and documented below.

---

## Features (Planned & Phased)

- **Marketing & Onboarding:** Pastel SaaS landing page, sign-up, login, protected routes, user profile, settings
- **Workspace Management:** Create, rename, archive/delete workspaces, pastel covers, shareable invitation links, `OWNER` / `EDITOR` / `VIEWER` permissions
- **Collaborative Whiteboard:** Infinite-feeling Konva canvas with mouse & touch support, pencil, rectangle, circle, line, arrow, text, sticky note, select, resize, drag, eraser, undo/redo, zoom, fit-to-screen, grid toggle
- **Real-Time Collaboration:** Room-based Socket.IO synchronization, live drawing previews, live multi-user cursors, online collaborator presence, Editing/Viewing status, auto-reconnection catch-up
- **Notifications & Activity:** Persisted activity log, invitation alerts, unread badge counts, live pushes
- **Starter Templates:** Brainstorming Board, Project Planning, Mind Map, Study Planner, Team Meeting, Design Thinking, Flowchart

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, Vite 8, TypeScript 5.9, Tailwind CSS v4, Framer Motion, Lucide React, Konva + `react-konva`, React Router 7 |
| **Backend** | Node.js 24, Express 5, TypeScript 5.9, Socket.IO 4, Zod 4 |
| **Database** | PostgreSQL, Prisma 7 (`@prisma/adapter-pg` + `pg`) |
| **Auth & Security** | `bcryptjs`, JWT access cookies + SHA-256 hashed rotating refresh sessions, Helmet, CORS allowlist, rate limiting |
| **Shared** | `@synclayer/shared` workspace package (TypeScript types, Zod schemas, RBAC matrix, templates) |

## Architecture

```text
Go-SyncLayer/
├── shared/             # @synclayer/shared — types, Zod schemas, RBAC matrix, templates
├── client/             # @synclayer/client — React + Vite + Tailwind v4 + Konva frontend
│   └── src/
│       ├── assets/ components/ context/ hooks/ layouts/ pages/ services/ styles/ types/
├── server/             # @synclayer/server — Express 5 + Socket.IO + Prisma 7 backend
│   └── src/
│       ├── config/ controllers/ middleware/ routes/ services/ socket/ types/ utils/
├── prisma/
│   ├── schema.prisma   # PostgreSQL models & relations
│   └── seed.ts         # Explicit idempotent seed script
├── prisma.config.ts    # Prisma 7 datasource & migrations config
├── .env.example
└── package.json        # npm workspaces root
```

### Canvas Sync & Authorization Model
- **Server Authority & RBAC:** Every REST route and Socket.IO mutation checks workspace membership and role via `hasWorkspacePermission()` from `@synclayer/shared`.
- **Smooth Live Drawing:** Ephemeral stroke previews (`canvas:stroke_preview`) and volatile cursor updates (`cursor:move`, 25Hz throttled) bypass PostgreSQL; committed ops (`canvas:ops`) increment monotonic document revisions and coalesce into batched Prisma writes.

## Installation & Local Setup

### Prerequisites
- Node.js `>= 20.19.0` (tested on `v24.16.0`)
- PostgreSQL 16+ (local or managed provider such as Neon, Supabase, or Railway Postgres) — *required starting Phase 4*

> **Windows PowerShell note:** If `npm.ps1` is blocked by execution policy, use `npm.cmd` and `npx.cmd`.

### 1. Install dependencies
```bash
npm install
```

### 2. Configure environment variables
```bash
cp .env.example .env
```
Update `DATABASE_URL`, `JWT_ACCESS_SECRET`, and `JWT_REFRESH_SECRET` with real local values.

### 3. Database setup (Phase 4+)
```bash
npm run prisma:generate
npm run prisma:migrate
npm run prisma:seed
```

### 4. Run frontend & backend
```bash
# Run shared watcher, API/Socket.IO server (port 4000), and Vite client (port 5173)
npm run dev

# Or individually:
npm run dev:server
npm run dev:client
```

### 5. Typecheck & build
```bash
npm run typecheck
npm run build
```

## Screenshots

*Screenshots of the Landing Page, Dashboard, and Live Collaborative Whiteboard will be added upon completion of Phases 2, 3, and 7.*

## Phase Status

- [x] Phase 1: Project setup, architecture, shared contracts, Prisma schema, runnable shell
- [ ] Phase 2: Design system and landing page
- [ ] Phase 3: Dashboard and navigation shell
- [ ] Phase 4: Authentication and database migrations
- [ ] Phase 5: Workspace management, invitations, templates, and explore
- [ ] Phase 6: Collaborative whiteboard (Konva)
- [ ] Phase 7: Socket.IO real-time synchronization & persistence
- [ ] Phase 8: Live cursors and presence
- [ ] Phase 9: Notifications and activity feed
- [ ] Phase 10: Security hardening, testing, and deployment preparation

## Future Improvements

- Redis Pub/Sub adapter (`@socket.io/redis-adapter`) for multi-instance horizontal scaling
- CRDT-backed rich text notes & embedded document editing
- Export canvas boards to PNG/SVG/PDF
- Version history snapshots & timeline restore
- End-to-end Playwright collaboration tests across concurrent browser contexts
