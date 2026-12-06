# Wordbook 11+ — Documentation

Welcome to the **Wordbook 11+** documentation. This folder is structured so both **humans** and **AI coding agents** can understand what the app does, how it is built, where its current risks/trade-offs live, and where it can go next.

## Document Index

| Document | Audience | What's inside |
| :--- | :--- | :--- |
| [**Functional Guide (`functionality.md`)**](./functionality.md) | Users, parents, designers, agents | Complete specification of every user role, screen, practice mode, spaced-repetition rule, word lifecycle, and customisation setting. |
| [**Technical Design (`technical-design.md`)**](./technical-design.md) | Developers & AI agents | System architecture, module map, database schema (SQLite & D1), REST API contract, audio & Gemini AI pipelines, deployment topology, and repo conventions. |
| [**Architecture & Security Review (`architecture-and-security-review.md`)**](./architecture-and-security-review.md) | Maintainers & reviewers | Candid audit of security, code duplication/drift, scalability limits, operational/cost risks, testing gaps, and a prioritised remediation roadmap. |
| [**Future Feature Ideas (`future-ideas.md`)**](./future-ideas.md) | Product planning | Curated backlog of high-value features for 11+ spelling & vocabulary study, parent/admin tooling, offline PWA, and learning science. |
| [Multi-User & Common Wordbook Design (`users-and-common-wordbook-design.md`)](./users-and-common-wordbook-design.md) | Historical reference | Original design proposal written before implementing multi-user accounts, Admin preview mode, and the shared word database. |

## Quick Orientation (For AI Agents & New Contributors)

- **Stack**: React 19 + TypeScript + Vite PWA (`src/`), shared pure TypeScript logic (`shared/`), Cloudflare Worker + D1 + R2 (`worker/`), and a zero-dependency Node 22 + `node:sqlite` local server (`server/`).
- **Runtime requirement**: Node.js **22.14.0+** (pinned in [`.tool-versions`](../.tool-versions)).
- **Key commands**:
  - `npm run dev` — local Vite dev server (`http://localhost:5173`)
  - `npm test` — Vitest unit test suite (`tests/core.test.ts`)
  - `npm run build` — TypeScript check (`tsc -b`) + production bundle (`dist/`)
  - `npm run server` — local Node 22 API + static server on port `8787`
  - `cd worker && npm run typecheck` — typecheck Cloudflare Worker
  - `cd worker && npx wrangler deploy` — deploy Worker to Cloudflare
- **Golden rules when modifying the repo**:
  1. Never delete or overwrite `/data/` (holds local SQLite DB + cached audio) or `.env`.
  2. Any API or schema change must currently be kept in sync across **both** `worker/src/index.ts` (+ `worker/schema.sql`) and `server/index.mjs` (+ `server/db.mjs`).
  3. Never break the **Read-Only Admin Preview** guarantee (`session.readOnly === true` must perform zero DB writes).
  4. Never bypass `ai-limits.json` / backend usage caps or expose secrets (`GEMINI_API_KEY`, `ADMIN_PIN`, `SESSION_SECRET`, `FAMILY_INVITE_CODE`) to the frontend.
