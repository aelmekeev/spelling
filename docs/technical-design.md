# Wordbook 11+ — Technical Design

This document describes the architecture, repository structure, database schema, REST API, AI & audio pipelines, and deployment setup of **Wordbook 11+**.

---

## 1. High-Level Architecture

Wordbook 11+ is a static React 19 / TypeScript single-page app hosted on **GitHub Pages** and backed by a **Cloudflare Worker** (with D1 SQLite and R2 audio cache). A browser-only `IndexedDB` fallback mode is also supported via the storage adapter (`src/lib/storage/adapter.ts`).

```mermaid
flowchart LR
    subgraph Client["Browser / iPad / Phone (GitHub Pages)"]
        UI["React 19 SPA<br/>(src/components/*)"]
        Adapter["Storage & AI Adapter<br/>(src/lib/storage/adapter.ts)"]
        Audio["Web Audio / TTS Engine<br/>(src/lib/audio.ts)"]
        IDB[("IndexedDB<br/>words + audio_cache")]
        LS[("localStorage<br/>settings + session token")]
        UI --> Adapter
        UI --> Audio
        Audio --> IDB
        Audio --> Adapter
        Adapter --> IDB
        Adapter --> LS
    end

    subgraph Cloud["Cloudflare Worker (worker/src/*)"]
        Router["index.ts + routes/*"]
        D1[("Cloudflare D1<br/>SQLite")]
        R2[("Cloudflare R2<br/>AUDIO_CACHE")]
        Router --> D1
        Router --> R2
    end

    Gemini["Google Gemini API<br/>gemini-3.5-flash-lite<br/>gemini-3.8-flash-lite-tts"]

    Adapter -- "Shared Server (HTTPS + Bearer)" --> Router
    Adapter -- "Browser-only fallback" --> Gemini
    Router -- "x-goog-api-key" --> Gemini
```

---

## 2. Repository Layout

```text
.
├── index.html                  # SPA entry point (en-GB, viewport-fit=cover, PWA metadata)
├── ai-limits.json              # Source-of-truth Gemini rate/daily/monthly/cost caps & signup cap
├── public/                     # Static PWA assets (icon.svg, manifest.webmanifest)
├── shared/                     # Isomorphic TypeScript shared by frontend & Cloudflare Worker
│   ├── aiLimits.ts             # Usage bucket math, token extraction, cost estimation, budget check
│   ├── auth.ts                 # Username/PIN validation, Web Crypto PBKDF2, HMAC-SHA256 tokens
│   ├── csp.ts                  # Production Content-Security-Policy meta tag builder
│   ├── geminiPrompts.ts        # Prompt templates, JSON schemas, response extractors, default models
│   ├── spacedRepetition.ts     # Shared Leitner box transitions (authoritative on Worker & browser mode)
│   ├── stats.ts                # Single computeUserStats aggregator (used by Worker & local mode)
│   ├── validation.ts           # Input sanitisation, word/progress/TTS/explain/enrichment validators
│   └── wav.ts                  # Base64 decoding & 44-byte RIFF/WAVE header wrapping for PCM16 TTS
├── src/                        # React 19 + TypeScript frontend
│   ├── main.tsx                # Entry mount + global CSS imports
│   ├── App.tsx                 # Top-level state machine (auth, admin, tabs, active practice session)
│   ├── types/word.ts           # TypeScript domain models & DEFAULT_SETTINGS
│   ├── styles/
│   │   ├── tokens.css          # Theme CSS custom properties (paper, crisp, evening)
│   │   └── app.css             # Layout, components, mobile breakpoints, fixed keyboard dock
│   ├── lib/
│   │   ├── audio.ts            # iPadOS-safe AudioContext playback, 2-tier caching, browser fallback
│   │   ├── bulkImport.ts       # Bulk list parser/normaliser & 2-retry helper
│   │   ├── clozeOptions.ts     # Cloze sentence picker & 4-word distractor builder
│   │   ├── diff.ts             # Levenshtein spelling diff & sentence masking
│   │   ├── meaningOptions.ts   # 4-choice Meaning option builder (unmastered peers + distractors)
│   │   ├── recorder.ts         # MediaRecorder + Web Audio analyser mic capture (30s auto-stop)
│   │   ├── spacedRepetition.ts # Leitner box progression & session card scheduler
│   │   ├── starterWords.ts     # 6 built-in UK 11+ starter words
│   │   ├── synonymAntonymOptions.ts # 11+ Verbal Reasoning synonym/antonym 4-choice builder
│   │   └── storage/
│   │       ├── adapter.ts      # Facade routing between remote-server and local-browser modes
│   │       ├── remoteApi.ts    # Typed fetch client for the Cloudflare Worker API
│   │       ├── directGemini.ts # Direct browser -> Gemini calls with localStorage ai-limits enforcement
│   │       ├── indexedDb.ts    # IndexedDB wrapper (words store + audio_cache store)
│   │       └── session.ts      # localStorage persistence for signed Bearer token & adminBackup
│   └── components/             # UI components (Header, HomeDashboard, NewWordIntroCard, Spelling/Meaning/Cloze/SynonymAntonym/Explain,
│                               # CustomKeyboard, WordLibrary, WordEditorDialog, AddByTagDialog,
│                               # StatsView, StudyRhythmCard, AdminDashboard, AdminBulkAddDialog, AuthScreen,
│                               # SettingsDialog, SessionSummary, ModalDialog)
├── worker/                     # Cloudflare Worker backend
│   ├── wrangler.toml           # Worker bindings (DB D1, AUDIO_CACHE R2) & env vars
│   ├── .dev.vars.example       # Template for local `wrangler dev` secrets
│   ├── migrations/             # Versioned Wrangler D1 SQLite migrations (0001_initial.sql, ...)
│   ├── src/
│   │   ├── index.ts            # Top-level fetch entrypoint, CORS, session auth, global error handler
│   │   ├── types.ts            # Env, RequestContext, AuthedRequestContext, D1 row types
│   │   ├── http.ts             # CORS/security headers, bounded JSON reader, ID & SHA-256 helpers
│   │   ├── dbHelpers.ts        # Row mappers, signup counter, Bearer token verification
│   │   ├── limits.ts           # Config override resolution, D1 AI usage tracking, per-IP burst limiter
│   │   └── routes/
│   │       ├── auth.ts         # /api/health, /api/auth/config, /register, /login, /me
│   │       ├── commonWords.ts  # /api/common-words/* (lookup, tags, by-tag, flag, Admin CRUD)
│   │       ├── admin.ts        # /api/admin/users/*, /api/admin/preview
│   │       ├── words.ts        # /api/stats, /api/words/* (CRUD, progress, bulk-from-tag)
│   │       └── ai.ts           # /api/ai/usage, /tts (R2 cached), /tts/regenerate, /enrich, /explain
│   └── tests/                  # SQLite-backed (node:sqlite) HTTP integration tests per route file
│       ├── helpers/testEnv.ts  # In-memory D1 (runs worker/migrations/*.sql) + R2 harness
│       └── *.test.ts           # auth, words, admin, commonWords, ai, migrations tests
├── tests/                      # Module-matched Vitest unit tests (*.test.ts) & React UI tests (*.test.tsx)
└── .github/workflows/
    └── deploy-pages.yml        # CI: install -> test -> Worker typecheck -> build -> Pages deploy
```

---

## 3. Database Schema (Cloudflare D1)

Defined via versioned Wrangler D1 migrations in [`worker/migrations/`](../worker/migrations/0001_initial.sql) (`migrations_dir = "migrations"` in `worker/wrangler.toml`, applied via `npm run worker:migrate:local` / `npm run worker:migrate:remote`):

| Table | Purpose | Key Columns & Indexes |
| :--- | :--- | :--- |
| `users` | Registered student accounts (Admin is NOT stored here) | `id` (PK), `username`, `username_lower` (UNIQUE), `pin_salt`, `pin_hash`, `token_version`, `created_at`, `last_login_at`. Index on `created_at DESC`. |
| `common_words` | Shared dictionary curated by Admin & contributed by students | `id` (PK), `word`, `word_lower`, `part_of_speech`, `syllables`, `definition`, `definitions_json`, `example_sentences_json`, `distractors_json`, `synonyms_json`, `antonyms_json`, `spelling_tip`, `tags_json`, `curated_by_admin`, `created_by`, `flagged`, `flag_reason`, `flagged_by`, `flagged_at`, `audio_version`, timestamps. Index: `(word_lower, curated_by_admin DESC, flagged ASC, updated_at DESC)`. |
| `common_word_tags` | Indexed normalized tag mapping for `common_words` | `(common_word_id, tag_lower)` (PK), `tag`, FK → `common_words(id)` CASCADE. Index: `idx_common_word_tags_lower (tag_lower, common_word_id)`. |
| `user_words` | Per-user personal word cards & Leitner progress | `id` (PK), `user_id` (FK → `users` CASCADE), `common_word_id`, word fields + `definitions_json`, `tags_json`, `progress_json`, `flagged`, `flagged_at`, timestamps. Index: `(user_id, created_at DESC)`. |
| `practice_events` | Append-only history of completed practice cards | `id` (PK), `user_id` (FK → `users` CASCADE), `user_word_id`, `word`, `mode`, `outcome`, `created_at`. Index: `(user_id, created_at DESC)`. |
| `auth_attempts` | Persistent login brute-force counters (15-min window) | `bucket_key` (PK), `failures`, `window_start`. |
| `rate_limits` | Per-IP burst rate-limit buckets for AI endpoints | `bucket_key` (PK), `count`, `window_start`. |
| `ai_usage` | Daily (`day:YYYY-MM-DD`) and monthly (`month:YYYY-MM`) Gemini counters & cost | `period_key` (PK), `total_requests`, `enrich_requests`, `tts_requests`, `explain_requests`, `input_tokens`, `output_tokens`, `estimated_cost_usd`, `updated_at`. |

### JSON Shapes Inside D1 Columns
- `definitions_json`: `string[]` (up to 4 items; `definition` column mirrors `definitions[0]`).
- `progress_json`:
  ```json
  {
    "spelling": { "box": 0, "streak": 0, "attempts": 0, "correct": 0, "nextReviewAt": "ISO", "lastPracticedAt": "ISO" },
    "meaning":  { "box": 0, "streak": 0, "attempts": 0, "correct": 0, "nextReviewAt": "ISO", "lastPracticedAt": "ISO" },
    "explain":  { "attempts": 0, "lastVerdict": "spot_on", "lastPracticedAt": "ISO" }
  }
  ```

---

## 4. Authentication & Session Design

- **Admin auth**: `ADMIN_USERNAME` and `ADMIN_PIN` live exclusively in Cloudflare Worker secrets and are checked with constant-time SHA-256 digest comparison (`timingSafeEqualStrings`).
- **Student auth**: 5-digit PINs are hashed with a random 16-byte salt + **PBKDF2-SHA256 (100,000 iterations)** via Web Crypto (`crypto.subtle`).
- **Session token format**: `wb1.<base64url(JSON payload)>.<base64url(HMAC-SHA256)>` signed with `SESSION_SECRET`.
  - Payload fields: `{ sub, username, role: 'user' | 'admin' | 'admin_preview', readOnly, adminUsername?, tv?, exp }`.
  - Lifetimes: **90 days** (`user`), **12 hours** (`admin`), **2 hours** (`admin_preview`).
  - **Session revocation**: Each student row stores `token_version` (starting at `1`), embedded as `tv` in issued tokens and checked in `getSession`. Resetting a student's PIN increments `token_version`, immediately revoking all previously issued tokens on every device.
  - Sent via `Authorization: Bearer <token>`.
- **Admin Preview safety**:
  - `POST /api/admin/preview` mints a 2-hour `admin_preview` token with `readOnly: true`.
  - The browser saves the admin's original `{ token, user }` inside `session.adminBackup` so **Exit preview** restores the Admin session seamlessly.
  - Every mutating route checks `if (session.readOnly)` **before** executing any D1 write and returns `200 { previewOnly: true, saved: false, ... }`.

---

## 5. REST API Reference

All routes except `/api/health`, `/api/auth/config`, `/api/auth/register`, and `/api/auth/login` require a valid `Authorization: Bearer <token>` header. CORS is strictly allowlisted via `ALLOWED_ORIGINS`.

### Public & Auth (`worker/src/routes/auth.ts`)
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /api/health` | Public | Health + capability flags (`aiConfigured`, `audioCacheEnabled`, `adminConfigured`, `inviteRequired`). |
| `GET /api/auth/config` | Public | Returns `{ inviteRequired, maxNewUsersPerDay, remainingSignupsToday }`. |
| `POST /api/auth/register` | Public | Creates a student account (enforces invite code if set with 15-min throttling of 10 failures/IP and 30 global, 3 signups/UTC day cap, username & 5-digit PIN rules). |
| `POST /api/auth/login` | Public | Authenticates Admin or Student; enforces atomic 15-min lockout (5 failures per user+IP, 15 per username globally, 15 per IP). |
| `GET /api/auth/me` | Auth | Verifies current Bearer token and returns active user metadata. |

### Student Notebook & Statistics (`worker/src/routes/words.ts`)
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /api/words` | User / Preview | Lists user's words (`ORDER BY created_at DESC LIMIT 2000`). |
| `POST /api/words` | User (dry-run in Preview) | Adds a word to `user_words`; if not linked to an existing common word and none exists, inserts into `common_words`. |
| `PUT /api/words/:id` | User (dry-run in Preview) | Updates a user's own word (`WHERE id = ? AND user_id = ?`) and clears `flagged`. |
| `DELETE /api/words/:id` | User (dry-run in Preview) | Deletes a user's own word. |
| `PATCH /api/words/:id/progress` | User (dry-run in Preview) | Validates and updates `progress_json` and appends a `practice_events` row if `event` is provided. |
| `POST /api/words/:id/flag` | User (dry-run in Preview) | Flags the student's word (`flagged = 1`) and also flags the linked `common_words` entry for Admin review. |
| `POST /api/words/:id/unflag` | User (dry-run in Preview) | Clears `flagged = 0` on the student's word. |
| `POST /api/words/bulk-from-tag` | User (dry-run in Preview) | Copies all `common_words` with a given tag into `user_words`, and appends the tag onto already-owned words without touching `progress_json`. |
| `GET /api/stats` | User / Preview | Computes mastery breakdown, exact 7d/30d and all-time per-mode SQL aggregates (no event cap), top 12 tricky words, and last 25 events via `loadUserStatsFromD1` + `shared/stats.ts`. |

### Shared Common Word Database (`worker/src/routes/commonWords.ts`)
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /api/common-words/lookup?word=…` | Auth | Returns best match (`curated_by_admin DESC, flagged ASC, updated_at DESC`). |
| `GET /api/common-words/tags` | Auth | Aggregates tags directly via the indexed `common_word_tags` table with `totalCount` and `alreadyInUserList`. |
| `GET /api/common-words/by-tag?tag=…` | Auth | Queries `common_word_tags` by `tag_lower` to return deduplicated common words matching `tag` for Bulk Add preview. |
| `POST /api/common-words/:id/flag` | Auth (dry-run in Preview) | Marks a common word `flagged = 1` with reason & reporter username. |
| `GET /api/common-words` | Admin | Lists up to 2,000 common words (flagged first, then newest). |
| `POST /api/common-words` | Admin | Creates an Admin-curated common word. |
| `PUT /api/common-words/:id` | Admin | Updates a common word, clears flags, marks `curated_by_admin = 1`, syncs `common_word_tags`, and automatically propagates content updates (and clears student flags) across linked/matching `user_words` while strictly preserving each student's `progress_json` and `tags_json`. |
| `DELETE /api/common-words/:id` | Admin | Deletes a common word (does not remove existing users' personal copies). |

### Admin User Management (`worker/src/routes/admin.ts`)
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /api/admin/users` | Admin | Lists all students with word count, mastery counts, 7d attempts, plus flagged count & signup quota. |
| `GET /api/admin/users/:id/stats` | Admin | Full stats payload for a specific student. |
| `POST /api/admin/users/:id/reset-pin` | Admin | Sets a new salted PBKDF2-hashed 5-digit PIN and increments `token_version` to revoke all existing sessions for that student. |
| `DELETE /api/admin/users/:id` | Admin | Deletes a student along with their `user_words` and `practice_events`. |
| `POST /api/admin/preview` | Admin | Mints a 2-hour read-only `admin_preview` token for `{ userId }`. |

### Gemini AI Proxy & Usage (`worker/src/routes/ai.ts`)
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /api/ai/usage` | Auth | Returns today's & this month's request/token/cost totals alongside active limits. |
| `POST /api/ai/enrich` | Auth | Generates structured UK 11+ word card JSON via `gemini-3.5-flash-lite`; returns `422` for gibberish/typos. |
| `POST /api/ai/tts` | Auth | Serves cached British English WAV audio from R2 or synthesises via `gemini-3.8-flash-lite-tts`, wrapping PCM16 in a 44-byte WAV header. |
| `POST /api/ai/tts/regenerate` | Admin | Purges cached R2 audio for the text, generates a fresh WAV clip via the configured default Gemini TTS voice/model, increments `common_words.audio_version`, and returns the fresh audio with `X-Audio-Version`. |
| `POST /api/ai/explain` | Auth | Sends base64 audio (max 2.5 MB decoded, MIME allowlisted) to `gemini-3.5-flash-lite` for grading. |

---

## 6. Gemini AI & Audio Pipelines

### Prompt Injection & Output Hardening (`shared/geminiPrompts.ts` + `shared/validation.ts`)
- User text is wrapped in explicit XML-like data tags (`<target_word>`, `<parent_note>`, `<reference_definition>`) with system instructions treating those tags strictly as inert data.
- Gemini calls enforce `responseMimeType: 'application/json'` and strict `responseSchema`.
- Enrichment requires `isValidWord`, `suggestedCorrection`, and `invalidReason`; responses failing validation or matching `NONSENSE_DEF_PATTERN` are rejected with HTTP `422` (which `AdminBulkAddDialog` does not retry).
- All returned strings pass through `sanitizePlainText` (strips control chars and `<`/`>`, collapses whitespace, caps length).

### Multi-Tier Audio Caching & iPadOS Playback (`src/lib/audio.ts`)
1. **Tier 1 (Device IndexedDB)**: Keyed purely by content (`v3:${kind}:${text.toLowerCase()}`, plus `:r${audioVersion}` when `audioVersion > 1`) — independent of voice or model so future voice/model changes never invalidate cached audio. Bounded automatically to 500 clips and 180-day TTL (oldest-first eviction in `src/lib/storage/indexedDb.ts`), with instant replay and automatic cache busting across student devices whenever Admin regenerates audio.
2. **Tier 2 (Cloudflare R2)**: `tts/v3/<sha256>.wav` in `AUDIO_CACHE` (voice- and model-agnostic, shared across all users; supports optional 365-day R2 lifecycle expiry on `tts/`). Cache hits return immediately and do **not** consume Gemini quota.
3. **Tier 3 (Gemini TTS)**: Configured via `GEMINI_TTS_MODEL` and `GEMINI_TTS_VOICE` in `worker/wrangler.toml` (default `gemini-3.8-flash-lite-tts` + `Kore`) with verbatim transcript in `contents` and `speechConfig.languageCode: 'en-GB'`. Raw PCM16 (`audio/L16`) is wrapped into WAV via `shared/wav.ts`.
4. **Tier 4 (Fallback)**: Browser `speechSynthesis` (`en-GB` voice preference list) with a non-blocking `audioNotice` banner on timeout/quota/offline errors.
5. **Zero-lag word audio pre-warming & iPadOS Safari/WebKit resilience**: During active sessions, `App.tsx` silently pre-warms **word-only** audio for the next 2 upcoming cards (250ms after each card opens, cancelled cleanly on card change/exit) via `prewarmWordListAudio()`, sharing an in-flight fetch map with `speakText()` so live playback never triggers duplicate requests. Users can also pre-download word audio for any filtered tag/list from the Words tab. `unlockAudio()` synchronously resumes a single shared `AudioContext` and plays a 1-sample silent buffer inside the tap handler before any `await fetch(...)`; audio decoding slices the `ArrayBuffer` (preventing Safari detachment), falls back to `<audio playsinline>`, and guards every playback path with safety timeouts and a monotonic `playbackGen` counter.

---

## 7. Build, CI/CD & Local Development

- **CI/CD ([`.github/workflows/deploy-pages.yml`](../.github/workflows/deploy-pages.yml))**:
  - On push to `main`: `npm ci` (root & `worker/`) → `npm test` → `npm run typecheck` (Worker) → `npm run build` (injecting `VITE_DEFAULT_SERVER_URL`) → deploys `dist/` to GitHub Pages.
  - `vite.config.ts` uses `base: './'` (for GitHub Pages subpaths) and injects a strict `<meta http-equiv="Content-Security-Policy">` into `dist/index.html` at build time (`script-src 'self'`, `object-src 'none'`, pinning `connect-src` to the configured `VITE_DEFAULT_SERVER_URL` origin plus `https://generativelanguage.googleapis.com`).
- **Cloudflare Worker ([`worker/wrangler.toml`](../worker/wrangler.toml))**:
  - Local backend dev: copy `worker/.dev.vars.example` to `worker/.dev.vars`, run `npm run worker:migrate:local`, then run `npm run worker:dev` alongside `npm run dev`.
  - Production deploy: run `npm run worker:migrate:remote` (when new SQL files are added under `worker/migrations/`), then `npm run worker:deploy`.
  - Secrets (`GEMINI_API_KEY`, `ADMIN_USERNAME`, `ADMIN_PIN`, `SESSION_SECRET`, optional `FAMILY_INVITE_CODE`) are stored via `wrangler secret put`.
  - Budget & signup caps default to root [`ai-limits.json`](../ai-limits.json) and can be overridden via `[vars]` in `worker/wrangler.toml`.
