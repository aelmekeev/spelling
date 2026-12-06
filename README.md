# Wordbook 11+ — Spelling & Vocabulary

A calm, distraction-free British English (`en-GB`) spelling and vocabulary web app built for 11+ exam preparation. Designed for iPad and desktop with zero ads, zero noisy gamification, and full customisation.

## Features

- **Spelling Mode with Anti-Hint Keyboard**: Custom touch-first QWERTY (or ABC) keyboard with non-editable letter tiles so iPadOS never opens QuickType predictions, autocorrect, or red spellcheck underlines. Includes character-by-character diff feedback, optional "type it cleanly once" reinforcement, and optional hints.
- **Read-Aloud (British English)**: Reads the word aloud (normal or slow) and reads a ~10yo-friendly example sentence on demand. Uses cached **Gemini British Neural TTS** with automatic fallback to the device's `en-GB` voice.
- **Meaning Mode (4-Option Multiple Choice)**: Gemini generates 10yo-friendly British definitions and 4 plausible, confusing 11+-style distractors (matching grammar/length, near-misses, antonym traps, and look-alike confusions) — all fully editable.
- **Explain Mode (Experimental)**: Records a short voice explanation on iPad/desktop and sends it directly to Gemini (`gemini-3.5-flash-lite` native audio) for warm, encouraging tutor feedback. Audio is discarded immediately after grading.
- **Spaced Repetition**: Independent Leitner review tracks for Spelling and Meaning per word.
- **High Customisation**: Edit every field of any word; switch between Warm Paper, Crisp Light, and Evening Dark themes; customise session size, reading speed, keyboard layout, and hints.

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

```bash
cd worker
npm install

# 1. Create the D1 SQLite database and paste its database_id into worker/wrangler.toml
npx wrangler d1 create wordbook-11plus
npx wrangler d1 execute wordbook-11plus --remote --file=./schema.sql

# 2. Set your allowed frontend origin in worker/wrangler.toml (e.g. https://<user>.github.io)
# 3. Store secrets securely (never committed to git)
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put ADMIN_USERNAME
npx wrangler secret put ADMIN_PIN
npx wrangler secret put SESSION_SECRET
npx wrangler secret put FAMILY_INVITE_CODE   # optional, protects public signups

# 4. Deploy
npx wrangler deploy
```

#### B. Host the Frontend on GitHub Pages

```bash
npm run build
```

Publish the `dist/` folder via GitHub Pages (the build uses relative paths `./`, so it works cleanly at `https://<user>.github.io/<repo>/`).

Then open the app on each device → **Settings** → choose **Shared server**, paste your Worker URL, and sign in with your Admin credentials or create a student account (username + 5-digit PIN).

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

Publish `dist/` to GitHub Pages, open **Settings** → **This device only**, and enter your Gemini API key (stored only in that browser's `localStorage`). Use **Export JSON / Import JSON** in Word List whenever you want a backup or to copy words between devices.

---

## Gemini Usage Limits & Cost Protection

All Gemini API usage caps are configured strictly in config files (never editable from the app UI) and enforced before every Gemini request across **all three modes** (browser-only, local Node server, and Cloudflare Worker):

- **Primary config file**: [`ai-limits.json`](./ai-limits.json)
  - `enabled`: Master kill-switch (`false` blocks all Gemini calls immediately).
  - `burstWindowMinutes` / `maxRequestsPerBurstWindow`: Short-term burst cap (default `20` calls per `10` min) to stop runaway loops.
  - `perDay`: Daily caps on `totalRequests` (`60`), `enrichRequests` (`25`), `ttsRequests` (`30`), `explainRequests` (`20`), and `estimatedTokens` (`120,000`).
  - `perMonth`: Monthly caps on `totalRequests` (`600`), `estimatedTokens` (`1,000,000`), and `estimatedCostUsd` (`$2.00`).
- **Cached audio is free**: Replaying previously generated TTS clips (from IndexedDB or `data/audio-cache/`) never counts against your limits.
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
