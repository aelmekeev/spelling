# Wordbook 11+ — Documentation

This folder documents the current state of **Wordbook 11+** so both **humans** and **AI coding agents** can understand what the app does, how it is structured, what risks remain, and what features could be built next.

## Document Index

| Document | Audience | What's inside |
| :--- | :--- | :--- |
| [**Functional Guide (`functionality.md`)**](./functionality.md) | Users, parents, designers, agents | Complete specification of every user role, screen, practice mode, spaced-repetition rule, word lifecycle, and customisation setting. |
| [**Technical Design (`technical-design.md`)**](./technical-design.md) | Developers & AI agents | System architecture, module map, D1 database schema, REST API contract, audio & Gemini AI pipelines, and deployment setup. |
| [**Architecture & Security Review (`architecture-and-security-review.md`)**](./architecture-and-security-review.md) | Maintainers & reviewers | Audit of security, scalability limits, operational/cost considerations, and a prioritised action plan. |
| [**Future Feature Ideas (`future-ideas.md`)**](./future-ideas.md) | Product planning | Curated backlog of features for 11+ spelling & vocabulary study, parent/admin tooling, and offline PWA support. |

## Quick Orientation (For AI Agents & Contributors)

- **Stack**: React 19 + TypeScript + Vite PWA (`src/`), shared TypeScript domain/validation/prompt/stats modules (`shared/`), and a modular Cloudflare Worker + D1 SQLite + R2 audio cache (`worker/`).
- **Runtime requirement**: Node.js **22.14.0+** (pinned in [`.tool-versions`](../.tool-versions)).
- **Key commands**:
  - `npm run dev` — local Vite frontend dev server (`http://localhost:5173`)
  - `npm run worker:dev` — local Cloudflare Worker dev server (local D1 + R2 via Wrangler)
  - `npm test` — Vitest suite (`tests/*.test.ts(x)` unit & React UI tests + `worker/tests/*.test.ts` SQLite-backed HTTP route integration tests)
  - `npm run build` — frontend TypeScript check (`tsc -b`) + production bundle (`dist/`)
  - `npm run worker:typecheck` — TypeScript check for Cloudflare Worker + `shared/`
  - `npm run worker:migrate:local` — apply pending D1 migrations (`worker/migrations/*.sql`) to local Wrangler D1
  - `npm run worker:migrate:remote` — apply pending D1 migrations (`worker/migrations/*.sql`) to remote Cloudflare D1
  - `npm run worker:deploy` — deploy Worker to Cloudflare
- **Key invariants**:
  1. Never break the **Read-Only Admin Preview** guarantee (`session.readOnly === true` must perform zero D1 writes).
  2. Never bypass `ai-limits.json` / backend usage caps or expose secrets (`GEMINI_API_KEY`, `ADMIN_PIN`, `SESSION_SECRET`, `FAMILY_INVITE_CODE`) to the frontend.
  3. Keep pure validation, auth, stats, prompt, and WAV logic in `shared/` so frontend and Worker stay consistent.
