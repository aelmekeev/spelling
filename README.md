# Wordbook 11+ — Spelling & Vocabulary

A calm, distraction-free British English (`en-GB`) spelling and vocabulary web app built for 11+ exam preparation. Designed for phone, iPad, and desktop with zero ads, zero noisy gamification, and full customisation.

## Features

- **Spelling Mode with Bottom-Anchored Anti-Hint Keyboard**: Custom touch-first QWERTY (or ABC) keyboard docked to the bottom of the screen with non-editable letter tiles so iPadOS/iOS never opens QuickType predictions, autocorrect, or red spellcheck underlines. Includes character-by-character diff feedback, optional "type it cleanly once" reinforcement, and optional hints.
- **Read-Aloud (British English)**: Reads the word aloud (normal or slow) and reads an example sentence on demand. Uses cached **Gemini British Neural TTS** (device IndexedDB + Cloudflare R2) with automatic fallback to the device's `en-GB` voice.
- **Meaning Mode (4-Option Multiple Choice)**: Gemini generates ~3 varied British definitions and 4 plausible, confusing 11+-style distractors per word, mixed dynamically with definitions from the student's other unmastered words.
- **Explain Mode (Beta)**: Records a short voice explanation on iPad/desktop and sends it to Gemini (`gemini-3.5-flash-lite` native audio) for warm, encouraging tutor feedback. Audio is discarded immediately after grading.
- **Multi-User Accounts & Shared Common Wordbook**: Self-service student accounts (username + 5-digit PIN), Admin console (user progress, PIN reset, Common Word curation & bulk AI import, Read-Only Preview-as-User debug mode), and shared tagged word packs.
- **Spaced Repetition**: Independent Leitner review tracks for Spelling and Meaning per word.
- **High Customisation**: Edit every field of any word; switch between Warm Paper, Crisp Light, and Evening Dark themes; customise session size, reading speed, keyboard layout, and hints.

## Documentation

Full documentation for contributors and AI agents lives under [`docs/`](./docs/README.md):

- [Functional Guide](./docs/functionality.md) — user roles, screens, practice modes, spaced repetition, and admin workflows
- [Technical Design](./docs/technical-design.md) — architecture, module map, D1 schema, REST API, Gemini & audio pipelines, deployment
- [Architecture & Security Review](./docs/architecture-and-security-review.md) — security audit, scaling limits, testing gaps, and action plan
- [Future Feature Ideas](./docs/future-ideas.md) — prioritised roadmap for 11+ study modes, parent tooling, and offline PWA support

---

## Quick Start (Local Development)

Requires **Node.js 22+** (`.tool-versions` is included for `asdf`).

```bash
npm install
npm --prefix worker install
```

Run the frontend:

```bash
npm run dev
```

To run the Cloudflare Worker backend locally (local D1 SQLite + local R2 via Wrangler):

```bash
cp worker/.dev.vars.example worker/.dev.vars
# Edit worker/.dev.vars with GEMINI_API_KEY, ADMIN_USERNAME, ADMIN_PIN, SESSION_SECRET

npm run worker:dev
```

Run tests, production build, and Worker typecheck:

```bash
npm test
npm run build
npm run worker:typecheck
```

---

## Hosting

### Option 1: GitHub Pages + Cloudflare Worker (Recommended)

Provides automatic HTTPS (required by iPad Safari for the microphone in *Explain* mode), cross-device word sync, shared R2 audio caching, and keeps your Gemini API key strictly off the browser.

#### A. Deploy the Cloudflare Worker (Free Tier)

1. **Install Worker dependencies**:
   ```bash
   cd worker
   npm install
   ```

2. **Create the D1 SQLite database & paste its UUID into `worker/wrangler.toml`**:
   ```bash
   npx wrangler d1 create wordbook-11plus
   ```
   - Copy the returned `database_id` UUID (or run `npx wrangler d1 list`) and set `database_id = "<uuid>"` in [`worker/wrangler.toml`](./worker/wrangler.toml).
   - Apply the versioned D1 migrations (`worker/migrations/`):
     ```bash
     npm run migrate:remote
     ```

3. **Enable R2 & create the shared TTS audio cache bucket** *(10 GB/month free, $0 egress)*:
   - First time only: enable **R2 Object Storage** in the [Cloudflare Dashboard](https://dash.cloudflare.com/).
   - Create the bucket (and optionally add a 365-day expiration rule to keep storage bounded):
     ```bash
     npx wrangler r2 bucket create wordbook-11plus-audio
     npx wrangler r2 bucket lifecycle add wordbook-11plus-audio expire-old-tts --expire-days 365 --prefix tts/
     ```
   - *(Optional)* If you prefer not to enable R2 yet, comment out the `[[r2_buckets]]` block in [`worker/wrangler.toml`](./worker/wrangler.toml) — each device still caches audio in its own IndexedDB.

4. **Set `ALLOWED_ORIGINS` in [`worker/wrangler.toml`](./worker/wrangler.toml)**:
   - Use **only `scheme://host`** (comma-separated, never include a subpath like `/spelling`):
     ```toml
     ALLOWED_ORIGINS = "http://localhost:5173,https://<your-github-username>.github.io"
     ```

5. **Store secrets securely via Wrangler** *(never committed to git)*:
   - Generate a strong session signing secret first: `openssl rand -hex 32`
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put ADMIN_USERNAME
   npx wrangler secret put ADMIN_PIN
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put FAMILY_INVITE_CODE   # optional, recommended to protect public signups
   ```

6. **Deploy the Worker**:
   ```bash
   npx wrangler deploy
   ```
   Note the deployed URL (e.g. `https://wordbook-11plus-worker.<your-subdomain>.workers.dev`) for Step B below.

#### B. Host the Frontend on GitHub Pages (Automated via GitHub Actions)

[`.github/workflows/deploy-pages.yml`](./.github/workflows/deploy-pages.yml) runs tests, typechecks the Worker, builds `dist/`, and deploys automatically on every push to `main`:

1. In your GitHub repo, go to **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
2. In **Settings → Secrets and variables → Actions → Variables**, add a repository variable:
   - Name: `VITE_DEFAULT_SERVER_URL`
   - Value: your deployed Worker URL (e.g. `https://wordbook-11plus-worker.<your-subdomain>.workers.dev`)
3. Push to `main` (or trigger **Deploy to GitHub Pages** manually from the **Actions** tab).

#### Quick Troubleshooting
- **`Invalid uuid [code: 7400]` on `d1 execute`**: Replace `database_id` in `worker/wrangler.toml` with the UUID from `npx wrangler d1 list`.
- **`Please enable R2 through the Cloudflare Dashboard [code: 10042]`**: Enable **R2 Object Storage** once in the Cloudflare Dashboard, or comment out `[[r2_buckets]]` in `worker/wrangler.toml`.
- **`Gemini returned status 402` (Payment Required)**: Verify `GEMINI_API_KEY` belongs to a funded Google AI Studio project in [Google AI Studio](https://ai.studio/projects).
- **CORS `403 Origin not permitted`**: Confirm `ALLOWED_ORIGINS` in `worker/wrangler.toml` uses only `https://<username>.github.io` (without `/spelling`) and re-run `npx wrangler deploy`.

---

### Option 2: Static GitHub Pages Only (Single-Device Fallback)

Publish `dist/` to GitHub Pages, open **Settings** → **This device only**, and enter your Gemini API key (stored only in that browser's `localStorage`). Use **Export** in Words whenever you want a JSON backup.

---

## Gemini Usage Limits & Cost Protection

Gemini API usage caps are configured in config files (never editable from the app UI) and enforced before every Gemini request across both **Shared Server (Cloudflare Worker)** and **Browser-Only (`local-browser`)** modes:

- **Primary config file**: [`ai-limits.json`](./ai-limits.json)
  - `enabled`: Master kill-switch (`false` blocks all Gemini calls immediately).
  - `burstWindowMinutes` / `maxRequestsPerBurstWindow`: Short-term burst cap (`80` calls / `10` min).
  - `perDay`: Daily caps on `totalRequests` (`450`), `enrichRequests` (`80`), `ttsRequests` (`320`), `explainRequests` (`80`), and `estimatedTokens` (`600,000`).
  - `perMonth`: Monthly caps on `totalRequests` (`4,000`), `estimatedTokens` (`6,000,000`), and `estimatedCostUsd` (`$5.00`).
- **Cached audio is free**: Replaying previously generated TTS clips (from browser IndexedDB or Cloudflare R2 `AUDIO_CACHE`) never counts against your Gemini limits.
- **Persistence**: Cloudflare Worker persists counters in D1 (`ai_usage` table); browser-only mode persists counters in `localStorage`.
- **Deployment overrides** (`worker/wrangler.toml` `[vars]`): `AI_DISABLED`, `MAX_NEW_USERS_PER_DAY`, `AI_RATE_LIMIT_PER_10M`, `AI_MAX_DAILY_REQUESTS`, `AI_MAX_MONTHLY_REQUESTS`, `AI_MAX_MONTHLY_COST_USD`.
- **Read-only usage check**: `GET /api/ai/usage` returns today's and this month's request/token/cost totals alongside active limits.

---

## Security Notes

- **User & Admin Auth**: Admin credentials (`ADMIN_USERNAME` + `ADMIN_PIN`) live strictly in Worker secrets; normal users register with a username + 5-digit PIN hashed with per-user salted PBKDF2-SHA256 (100,000 iterations), capped at **3 new users per UTC day**, with optional `FAMILY_INVITE_CODE` and 15-minute login brute-force throttling.
- **Read-Only Admin Preview**: Admin impersonation tokens carry `role: 'admin_preview', readOnly: true`; the Worker enforces zero D1 writes on every mutating endpoint while letting Admin test sessions end-to-end.
- **Strict Content-Security-Policy**: Production builds inject a `<meta http-equiv="Content-Security-Policy">` (`script-src 'self'`, `object-src 'none'`, pinned `connect-src` to your configured Worker origin and Gemini API).
- **Strict CORS allowlist**: Only exact origins listed in `ALLOWED_ORIGINS` are permitted (never `*`).
- **Input & payload limits**: Strict character/length validation on words, tags, and JSON fields; bounded body sizes (64 KB JSON, 2.5 MB audio) enforced while streaming; MIME allowlist for voice uploads.
- **Prompt-injection defence**: User inputs are wrapped in explicit data delimiters, Gemini is constrained to strict JSON Schemas, and all AI outputs are re-validated before storage or display.
- **Rate limiting**: Per-IP burst limit on `/api/ai/*` endpoints protects Gemini credits.
- **Parameterized SQL**: All D1 queries use bound parameters only.
