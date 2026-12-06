# Wordbook 11+ — Spelling & Vocabulary

A calm, distraction-free British English (`en-GB`) spelling and vocabulary web app built for 11+ exam preparation. Designed for iPad and desktop with zero ads, zero noisy gamification, and full customisation.

## Features

- **Spelling Mode with Anti-Hint Keyboard**: Custom touch-first QWERTY (or ABC) keyboard with non-editable letter tiles so iPadOS never opens QuickType predictions, autocorrect, or red spellcheck underlines. Includes character-by-character diff feedback, optional "type it cleanly once" reinforcement, and optional hints.
- **Read-Aloud (British English)**: Reads the word aloud (normal or slow) and reads a ~10yo-friendly example sentence on demand. Uses cached **Gemini British Neural TTS** with automatic fallback to the device's `en-GB` voice.
- **Meaning Mode (4-Option Multiple Choice)**: Gemini generates 10yo-friendly British definitions and 4 plausible, confusing 11+-style distractors (matching grammar/length, near-misses, antonym traps, and look-alike confusions) — all fully editable.
- **Explain Mode (Experimental)**: Records a short voice explanation on iPad/desktop and sends it directly to Gemini (`gemini-3.5-flash-lite` native audio) for warm, encouraging tutor feedback. Audio is discarded immediately after grading.
- **Spaced Repetition**: Independent Leitner review tracks for Spelling and Meaning per word.
- **High Customisation**: Edit every field of any word; switch between Warm Paper, Crisp Light, and Evening Dark themes; customise session size, reading speed, keyboard layout, and hints.

## Documentation

Full documentation for contributors and AI agents lives under [`docs/`](./docs/README.md):

- [Functional Guide](./docs/functionality.md) — user roles, screens, practice modes, spaced repetition, and admin workflows
- [Technical Design](./docs/technical-design.md) — architecture, module map, DB schema, REST API, Gemini & audio pipelines, deployment
- [Architecture & Security Review](./docs/architecture-and-security-review.md) — security audit, maintainability/duplication concerns, scaling limits, and action plan
- [Future Feature Ideas](./docs/future-ideas.md) — prioritised roadmap for 11+ study modes, parent tooling, and offline PWA support

---

## Quick Start (Local Development)

Requires **Node.js 22+** (`.tool-versions` is included for `asdf`).

```bash
npm install
npm run dev
```

Open `http://localhost:5173` on your computer. You can load the 6 starter 11+ words immediately or add your own words.

---

## Hosting Options

### Option 1: GitHub Pages + Cloudflare Worker (Recommended for iPad + Sync)

Gives you automatic HTTPS (required by iPad Safari for the microphone in *Explain* mode), cross-device word sync (add on your laptop → appears on her iPad), and keeps your Gemini API key strictly off the browser.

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
   - Copy the returned `database_id` UUID (or run `npx wrangler d1 list` anytime to view it) and set `database_id = "<uuid>"` in [`worker/wrangler.toml`](./worker/wrangler.toml).
   - **Only after updating `database_id`**, apply the schema (otherwise Wrangler fails with `Invalid uuid [code: 7400]`):
     ```bash
     npx wrangler d1 execute wordbook-11plus --remote --file=./schema.sql
     ```

3. **Enable R2 & create the shared TTS audio cache bucket** *(10 GB/month free, $0 egress)*:
   - First time only: open the [Cloudflare Dashboard](https://dash.cloudflare.com/) → **R2 Object Storage** → enable the R2 plan (otherwise Wrangler returns `Please enable R2 through the Cloudflare Dashboard [code: 10042]`).
   - Then create the bucket:
     ```bash
     npx wrangler r2 bucket create wordbook-11plus-audio
     ```
   - *(Optional)* If you prefer not to enable R2 yet, comment out the `[[r2_buckets]]` block in [`worker/wrangler.toml`](./worker/wrangler.toml) — each device still caches audio in its own IndexedDB.

4. **Set `ALLOWED_ORIGINS` in [`worker/wrangler.toml`](./worker/wrangler.toml)**:
   - Use **only `scheme://host`** (comma-separated, **never** include a subpath like `/spelling`, because browser `Origin` headers omit paths):
     ```toml
     ALLOWED_ORIGINS = "http://localhost:5173,https://<your-github-username>.github.io"
     ```

5. **Store secrets securely via Wrangler** *(never committed to git)*:
   - Generate a strong session signing secret first: `openssl rand -hex 32`
   - On the very first secret command, Wrangler may ask *"There doesn't seem to be a Worker called `wordbook-11plus-worker`. Do you want to create a new Worker?"* — press **`Y`** (subsequent commands will not prompt again).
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

A GitHub Actions workflow is included at [`.github/workflows/deploy-pages.yml`](./.github/workflows/deploy-pages.yml) that runs tests, builds `dist/`, and deploys automatically on every push to `main`:

1. In your GitHub repo, go to **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
2. *(Recommended)* In **Settings → Secrets and variables → Actions → Variables**, add a repository variable:
   - Name: `VITE_DEFAULT_SERVER_URL`
   - Value: your deployed Worker URL (e.g. `https://wordbook-11plus-worker.<your-subdomain>.workers.dev`)

   This makes every new device opening your GitHub Pages URL default directly to your Cloudflare Worker with zero manual setup.
3. Push to `main` (or trigger **Deploy to GitHub Pages** manually from the **Actions** tab).

Once live, open the URL on any device and sign in with your Admin credentials or create a student account (username + 5-digit PIN).

#### Quick Troubleshooting
- **`Invalid uuid [code: 7400]` on `d1 execute`**: Replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` in `worker/wrangler.toml` with the UUID from `npx wrangler d1 list`.
- **`Please enable R2 through the Cloudflare Dashboard [code: 10042]`**: Enable **R2 Object Storage** once in the Cloudflare Dashboard, or comment out `[[r2_buckets]]` in `worker/wrangler.toml`.
- **`Gemini returned status 402` (Payment Required)**: The Google AI Studio project tied to `GEMINI_API_KEY` has `$0` prepaid credit or no active billing — verify the key belongs to the funded project in [Google AI Studio](https://ai.studio/projects).
- **CORS `403 Origin not permitted`**: Confirm `ALLOWED_ORIGINS` in `worker/wrangler.toml` uses only `https://<username>.github.io` (without `/spelling`) and re-run `npx wrangler deploy`.

---

### Option 2: Local Network Server (Mac / Raspberry Pi / Home Server)

Runs with zero extra runtime dependencies using Node 22's built-in SQLite (`data/wordbook.sqlite`) and caches generated Gemini WAV audio locally on disk (`data/audio-cache/`).

```bash
cp .env.example .env
# Edit .env to add GEMINI_API_KEY, ADMIN_USERNAME, ADMIN_PIN (and optional FAMILY_INVITE_CODE)

npm run build
npm run server
```

Visit `http://<your-mac-ip>:8787` from your iPad on home Wi-Fi, then in **Settings** select **Shared server** (leave the URL blank to use the same host).

> **Tip for Explain mode on iPad over LAN**: Safari blocks microphone access on plain `http://192.168.x.x`. If you use [Tailscale](https://tailscale.com/), run `tailscale serve 8787` to get automatic trusted HTTPS on your private tailnet.

---

### Option 3: Static GitHub Pages Only (Zero Backend)

Publish `dist/` to GitHub Pages, open **Settings** → **This device only**, and enter your Gemini API key (stored only in that browser's `localStorage`). Use **Export** in Words whenever you want a JSON backup.

---

## Gemini Usage Limits & Cost Protection

All Gemini API usage caps are configured strictly in config files (never editable from the app UI) and enforced before every Gemini request across **all three modes** (browser-only, local Node server, and Cloudflare Worker):

- **Primary config file**: [`ai-limits.json`](./ai-limits.json)
  - `enabled`: Master kill-switch (`false` blocks all Gemini calls immediately).
  - `burstWindowMinutes` / `maxRequestsPerBurstWindow`: Short-term burst cap (default `20` calls per `10` min) to stop runaway loops.
  - `perDay`: Daily caps on `totalRequests` (`60`), `enrichRequests` (`25`), `ttsRequests` (`30`), `explainRequests` (`20`), and `estimatedTokens` (`120,000`).
  - `perMonth`: Monthly caps on `totalRequests` (`600`), `estimatedTokens` (`1,000,000`), and `estimatedCostUsd` (`$2.00`).
- **Cached audio is free**: Replaying previously generated TTS clips (from browser IndexedDB, local server `data/audio-cache/`, or Cloudflare R2 `AUDIO_CACHE`) never counts against your Gemini limits.
- **Persistence**: Local server persists counters in SQLite (`ai_usage` table); Cloudflare Worker persists counters in D1 (`ai_usage` table); browser-only mode persists counters in `localStorage`.
- **Optional deployment overrides**:
  - Local server (`.env`): `AI_DISABLED`, `AI_MAX_DAILY_REQUESTS`, `AI_MAX_MONTHLY_REQUESTS`, `AI_MAX_MONTHLY_COST_USD`, `AI_RATE_LIMIT_PER_10M`.
  - Cloudflare Worker (`worker/wrangler.toml` `[vars]`): same variables.
- **Read-only usage check**: `GET /api/ai/usage` returns today's and this month's request/token/cost totals alongside active limits.

---

## Security Notes (Cloudflare Worker & Local Server)

- **User & Admin Auth**: Admin credentials (`ADMIN_USERNAME` + `ADMIN_PIN`) live strictly in backend secrets; normal users register with a username + 5-digit PIN hashed with per-user salted PBKDF2-SHA256 (100,000 iterations), capped at **3 new users per UTC day**, with optional `FAMILY_INVITE_CODE` and 15-minute login brute-force throttling.
- **Read-Only Admin Preview**: Admin impersonation tokens carry `role: 'admin_preview', readOnly: true`; the backend enforces zero DB writes on every mutating endpoint while letting Admin test sessions end-to-end.
- **Strict CORS allowlist**: Only exact origins listed in `ALLOWED_ORIGINS` are permitted (never `*`).
- **Input & payload limits**: Strict character/length validation on words, tags, and JSON fields; bounded body sizes (64 KB JSON, 2.5 MB audio) enforced while streaming; MIME allowlist for voice uploads.
- **Prompt-injection defence**: User inputs are wrapped in explicit data delimiters, Gemini is constrained to strict JSON Schemas, and all AI outputs are re-validated before storage or display.
- **Rate limiting**: Per-IP sliding-window limit on `/api/ai/*` endpoints protects your Gemini credits.
- **Parameterized SQL**: All SQLite / D1 queries use bound parameters only.
