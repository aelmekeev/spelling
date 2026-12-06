# Wordbook 11+ — Technical Design

This document describes the current technical architecture, file structure, data model, API surface, AI/audio pipelines, and deployment setup of **Wordbook 11+**.

---

## 1. High-Level Architecture

Wordbook 11+ is a static single-page React/TypeScript application that talks to a pluggable storage & AI adapter (`src/lib/storage/adapter.ts`), supporting three deployment topologies:

```mermaid
flowchart LR
    subgraph Client["Browser / iPad / Phone (GitHub Pages or Local Static)"]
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

    subgraph Cloud["Production Backend (Cloudflare Worker)"]
        Worker["worker/src/index.ts"]
        D1[("Cloudflare D1<br/>SQLite")]
        R2[("Cloudflare R2<br/>AUDIO_CACHE")]
        Worker --> D1
        Worker --> R2
    end

    subgraph Local["Optional Local Backend (Node 22)"]
        NodeSrv["server/index.mjs"]
        SQLite[("data/wordbook.sqlite")]
        Disk[("data/audio-cache/*.wav")]
        NodeSrv --> SQLite
        NodeSrv --> Disk
    end

    Gemini["Google Gemini API<br/>gemini-3.5-flash-lite<br/>gemini-3.8-flash-lite-tts"]

    Adapter -- "Shared Server (HTTPS + Bearer)" --> Worker
    Adapter -- "Local LAN (HTTP/Tailscale)" --> NodeSrv
    Adapter -- "Browser-only fallback" --> Gemini
    Worker -- "x-goog-api-key" --> Gemini
    NodeSrv -- "x-goog-api-key" --> Gemini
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
│   ├── geminiPrompts.ts        # Prompt templates, JSON schemas, response extractors, default models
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
│   │   ├── diff.ts             # Levenshtein spelling diff & sentence masking
│   │   ├── meaningOptions.ts   # 4-choice Meaning option builder (unmastered peers + distractors)
│   │   ├── recorder.ts         # MediaRecorder + Web Audio analyser mic capture (30s auto-stop)
│   │   ├── spacedRepetition.ts # Leitner box progression & session card scheduler
│   │   ├── starterWords.ts     # 6 built-in UK 11+ starter words
│   │   └── storage/
│   │       ├── adapter.ts      # Facade routing between remote-server and local-browser modes
│   │       ├── remoteApi.ts    # Typed fetch client for Worker / Node server APIs
│   │       ├── directGemini.ts # Direct browser -> Gemini calls (local-browser mode only)
│   │       ├── indexedDb.ts    # IndexedDB wrapper (words store + audio_cache store)
│   │       └── session.ts      # localStorage persistence for signed Bearer token & adminBackup
│   └── components/             # UI components (Header, HomeDashboard, Spelling/Meaning/Explain,
│                               # CustomKeyboard, WordLibrary, WordEditorDialog, AddByTagDialog,
│                               # StatsView, AdminDashboard, AdminBulkAddDialog, AuthScreen,
│                               # SettingsDialog, SessionSummary, ModalDialog)
├── worker/                     # Cloudflare Worker deployment
│   ├── wrangler.toml           # Worker bindings (DB D1, AUDIO_CACHE R2) & env vars
│   ├── schema.sql              # D1 SQLite DDL
│   └── src/index.ts            # Complete Worker HTTP router, auth, DB queries, R2 cache, Gemini proxy
├── server/                     # Zero-dependency Node 22 local server (node:http + node:sqlite)
│   ├── index.mjs               # HTTP API router + static dist/ server + disk TTS cache
│   ├── db.mjs                  # SQLite init, WAL mode, inline schema migrations, row mappers
│   ├── auth.mjs                # Node crypto PBKDF2 + HMAC-SHA256 token signing/verification
│   ├── aiLimits.mjs            # SQLite-backed AI usage tracking & env overrides
│   └── stats.mjs               # User statistics aggregator
├── tests/core.test.ts          # 22 Vitest unit tests covering shared & lib logic
└── .github/workflows/
    └── deploy-pages.yml        # CI: npm ci -> npm test -> npm run build -> GitHub Pages deploy
```

---

## 3. Data Model & Database Schema

Both Cloudflare D1 ([`worker/schema.sql`](../worker/schema.sql)) and local SQLite ([`server/db.mjs`](../server/db.mjs)) share the same relational tables:

| Table | Purpose | Key Columns & Indexes |
| :--- | :--- | :--- |
| `users` | Registered student accounts (Admin is NOT stored here) | `id` (PK), `username`, `username_lower` (UNIQUE), `pin_salt`, `pin_hash`, `created_at`, `last_login_at`. Index on `created_at DESC`. |
| `common_words` | Shared dictionary curated by Admin & contributed by students | `id` (PK), `word`, `word_lower`, `part_of_speech`, `syllables`, `definition`, `definitions_json`, `example_sentences_json`, `distractors_json`, `synonyms_json`, `antonyms_json`, `spelling_tip`, `tags_json`, `curated_by_admin`, `created_by`, `flagged`, `flag_reason`, `flagged_by`, `flagged_at`, timestamps. Index: `(word_lower, curated_by_admin DESC, flagged ASC, updated_at DESC)`. |
| `user_words` | Per-user personal word cards & Leitner progress | `id` (PK), `user_id` (FK → `users` CASCADE), `common_word_id`, word fields + `definitions_json`, `tags_json`, `progress_json`, timestamps. Index: `(user_id, created_at DESC)`. |
| `practice_events` | Append-only history of completed practice cards | `id` (PK), `user_id` (FK → `users` CASCADE), `user_word_id`, `word`, `mode`, `outcome`, `created_at`. Index: `(user_id, created_at DESC)`. |
| `auth_attempts` | Persistent login brute-force counters (15-min window) | `bucket_key` (PK), `failures`, `window_start`. |
| `rate_limits` | Worker-only per-IP burst rate limit buckets | `bucket_key` (PK), `count`, `window_start`. |
| `ai_usage` | Daily (`day:YYYY-MM-DD`) and monthly (`month:YYYY-MM`) Gemini counters & cost | `period_key` (PK), `total_requests`, `enrich_requests`, `tts_requests`, `explain_requests`, `input_tokens`, `output_tokens`, `estimated_cost_usd`, `updated_at`. |

### JSON Shapes Inside SQLite Columns
- `definitions_json`: `string[]` (up to 4 items; `definition` column mirrors `definitions[0]` for backwards compatibility).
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

- **Admin auth**: `ADMIN_USERNAME` and `ADMIN_PIN` live exclusively in backend environment/secrets and are checked with constant-time SHA-256 digest comparison (`timingSafeEqualStrings`).
- **Student auth**: 5-digit PINs are hashed with a random 16-byte salt + **PBKDF2-SHA256 (100,000 iterations)**.
- **Session token format**: `wb1.<base64url(JSON payload)>.<base64url(HMAC-SHA256)>` signed with `SESSION_SECRET`.
  - Payload fields: `{ sub, username, role: 'user' | 'admin' | 'admin_preview', readOnly, adminUsername?, exp }`.
  - Lifetimes: **90 days** (`user`), **12 hours** (`admin`), **2 hours** (`admin_preview`).
  - Sent via `Authorization: Bearer <token>`.
- **Admin Preview safety**:
  - `POST /api/admin/preview` mints a short-lived `admin_preview` token with `readOnly: true`.
  - The browser saves the admin's original `{ token, user }` inside `session.adminBackup` so **Exit preview** restores the Admin session seamlessly.
  - Every mutating backend route checks `if (session.readOnly)` **before** executing any SQL write and returns `200 { previewOnly: true, saved: false, ... }`.

---

## 5. REST API Reference

All routes except `/api/health`, `/api/auth/config`, `/api/auth/register`, and `/api/auth/login` require a valid `Authorization: Bearer <token>` header. CORS is strictly allowlisted via `ALLOWED_ORIGINS`.

### Public & Auth
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /api/health` | Public | Health + capability flags (`aiConfigured`, `audioCacheEnabled`, `adminConfigured`, `inviteRequired`). |
| `GET /api/auth/config` | Public | Returns `{ inviteRequired, maxNewUsersPerDay, remainingSignupsToday }`. |
| `POST /api/auth/register` | Public | Creates a student account (enforces invite code if set, 3 signups/UTC day cap, username & 5-digit PIN rules). |
| `POST /api/auth/login` | Public | Authenticates Admin or Student; enforces 15-min lockout (5 failures per user+IP, 15 per IP). |
| `GET /api/auth/me` | Auth | Verifies current Bearer token and returns active user metadata. |

### Student Notebook & Statistics
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /api/words` | User / Preview | Lists user's words (`ORDER BY created_at DESC LIMIT 2000`). |
| `POST /api/words` | User (dry-run in Preview) | Adds a word to `user_words`; if not linked to an existing common word and none exists, inserts into `common_words`. |
| `PUT /api/words/:id` | User (dry-run in Preview) | Updates a user's own word (`WHERE id = ? AND user_id = ?`). |
| `DELETE /api/words/:id` | User (dry-run in Preview) | Deletes a user's own word. |
| `PATCH /api/words/:id/progress` | User (dry-run in Preview) | Updates `progress_json` and appends a `practice_events` row if `event` is provided. |
| `POST /api/words/bulk-from-tag` | User (dry-run in Preview) | Copies all `common_words` with a given tag into `user_words`, and appends the tag onto already-owned words without touching `progress_json`. |
| `GET /api/stats` | User / Preview | Computes mastery breakdown, 7d/30d counts, per-mode outcomes, top 12 tricky words, and last 25 events. |

### Shared Common Word Database
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /api/common-words/lookup?word=…` | Auth | Returns best match (`curated_by_admin DESC, flagged ASC, updated_at DESC`). |
| `GET /api/common-words/tags` | Auth | Returns all tags in `common_words` with `totalCount` and `alreadyInUserList`. |
| `GET /api/common-words/by-tag?tag=…` | Auth | Returns deduplicated common words matching `tag` for Bulk Add preview. |
| `POST /api/common-words/:id/flag` | Auth (dry-run in Preview) | Marks a common word `flagged = 1` with reason & reporter username. |
| `GET /api/common-words` | Admin | Lists up to 2,000 common words (flagged first, then newest). |
| `POST /api/common-words` | Admin | Creates an Admin-curated common word. |
| `PUT /api/common-words/:id` | Admin | Updates a common word, clears flags, marks `curated_by_admin = 1`. |
| `DELETE /api/common-words/:id` | Admin | Deletes a common word (does not remove existing users' personal copies). |

### Admin User Management
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /api/admin/users` | Admin | Lists all students with word count, mastery counts, 7d attempts, plus flagged count & signup quota. |
| `GET /api/admin/users/:id/stats` | Admin | Full stats payload for a specific student. |
| `POST /api/admin/users/:id/reset-pin` | Admin | Sets a new salted PBKDF2-hashed 5-digit PIN for a student. |
| `DELETE /api/admin/users/:id` | Admin | Deletes a student along with their `user_words` and `practice_events`. |
| `POST /api/admin/preview` | Admin | Mints a 2-hour read-only `admin_preview` token for `{ userId }`. |

### Gemini AI Proxy & Usage
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /api/ai/usage` | Auth | Returns today's & this month's request/token/cost totals alongside active limits. |
| `POST /api/ai/enrich` | Auth | Generates structured UK 11+ word card JSON via `gemini-3.5-flash-lite`; returns `422` for gibberish/typos. |
| `POST /api/ai/tts` | Auth | Serves cached British English WAV audio (R2 / local disk) or synthesises via `gemini-3.8-flash-lite-tts`, wrapping PCM16 in a 44-byte WAV header. |
| `POST /api/ai/explain` | Auth | Sends base64 audio (max 2.5 MB decoded, MIME allowlisted) to `gemini-3.5-flash-lite` for grading. |

---

## 6. Gemini AI & Audio Pipelines

### Prompt Injection & Output Hardening (`shared/geminiPrompts.ts` + `shared/validation.ts`)
- User text is wrapped in explicit XML-like data tags (`<target_word>`, `<parent_note>`, `<reference_definition>`) with system instructions treating those tags strictly as inert data.
- Gemini calls enforce `responseMimeType: 'application/json'` and strict `responseSchema`.
- Enrichment requires `isValidWord`, `suggestedCorrection`, and `invalidReason`; responses failing validation or matching `NONSENSE_DEF_PATTERN` are rejected with HTTP `422` (which `AdminBulkAddDialog` does not retry).
- All returned strings pass through `sanitizePlainText` (strips control chars and `<`/`>`, collapses whitespace, caps length).

### Multi-Tier Audio Caching & iPadOS Playback (`src/lib/audio.ts`)
1. **Tier 1 (Device IndexedDB)**: Keyed by `v2:${model}:${kind}:${voice}:${text.toLowerCase()}`. Instant replay with zero network calls.
2. **Tier 2 (Backend Cache)**: Cloudflare R2 (`tts/<sha256>.wav`) or local `data/audio-cache/<sha256>.wav`. Cache hits do **not** consume Gemini quota.
3. **Tier 3 (Gemini TTS)**: `gemini-3.8-flash-lite-tts` with verbatim transcript in `contents` and `speechConfig.languageCode: 'en-GB'`. Raw PCM16 (`audio/L16`) is wrapped into WAV via `shared/wav.ts`.
4. **Tier 4 (Fallback)**: Browser `speechSynthesis` (`en-GB` voice preference list) with a non-blocking `audioNotice` banner on timeout/quota/offline errors.
5. **iPadOS Safari/WebKit resilience**: `unlockAudio()` synchronously resumes a single shared `AudioContext` and plays a 1-sample silent buffer inside the tap handler before any `await fetch(...)`; audio decoding slices the `ArrayBuffer` (preventing Safari detachment), falls back to `<audio playsinline>`, and guards every playback path with safety timeouts and a monotonic `playbackGen` counter so interrupted audio never stalls the UI.

---

## 7. Build, CI/CD & Configuration

- **Frontend CI/CD ([`.github/workflows/deploy-pages.yml`](../.github/workflows/deploy-pages.yml))**:
  - On push to `main`: `npm ci` → `npm test` → `npm run build` (injecting optional `VITE_DEFAULT_SERVER_URL`) → deploys `dist/` to GitHub Pages.
  - `vite.config.ts` uses `base: './'` so the bundle works both at root (`/`) and under a GitHub Pages subpath (`/spelling/`).
- **Cloudflare Worker ([`worker/wrangler.toml`](../worker/wrangler.toml))**:
  - Deployed manually via `cd worker && npx wrangler deploy`.
  - Secrets (`GEMINI_API_KEY`, `ADMIN_USERNAME`, `ADMIN_PIN`, `SESSION_SECRET`, optional `FAMILY_INVITE_CODE`) are stored via `wrangler secret put`.
  - Budget & signup caps default to root [`ai-limits.json`](../ai-limits.json) and can be overridden via `[vars]` (`AI_DISABLED`, `MAX_NEW_USERS_PER_DAY`, `AI_RATE_LIMIT_PER_10M`, `AI_MAX_DAILY_REQUESTS`, `AI_MAX_MONTHLY_REQUESTS`, `AI_MAX_MONTHLY_COST_USD`).
- **Local Node Server (`server/index.mjs`)**:
  - Reads `.env` on startup, auto-generates `data/.session-secret` (`0600`) if `SESSION_SECRET` is omitted, opens `data/wordbook.sqlite` in WAL mode, and serves built static files from `dist/`.
