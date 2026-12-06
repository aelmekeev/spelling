# Architecture, Security & Maintainability Review

This document captures a candid engineering audit of the current **Wordbook 11+** codebase as of December 2026. Overall, the core product works well, has solid baseline hygiene (parameterised SQL, PBKDF2 PIN hashing, HMAC session tokens, strict CORS, bounded payloads, structured Gemini schemas), and runs with near-zero operational overhead.

However, rapid iteration has introduced **meaningful security hardening opportunities**, **significant backend duplication**, and a few **quiet bugs / scaling ceilings** that will make future changes harder if left unaddressed.

---

## Summary of Priority Concerns

| Priority | Category | Concern | Location(s) |
| :---: | :--- | :--- | :--- |
| **High** | Maintainability | Two 1,700–1,900-line backend monoliths (`worker/` vs `server/`) with copy-pasted validation, prompts, and stats — drift has already occurred | `worker/src/index.ts`, `server/index.mjs`, `server/stats.mjs`, `src/lib/storage/adapter.ts` |
| **High** | Security | No session revocation on Admin PIN reset (lost/compromised device keeps 90-day access) | `worker/src/index.ts`, `server/index.mjs`, `shared/auth.ts` |
| **High** | Security | Login brute-force bucket is keyed by `(username, IP)` only — lacks a global per-username lockout against rotating IPs; `/api/auth/register` does not throttle failed `FAMILY_INVITE_CODE` guesses | `worker/src/index.ts:742-800`, `server/index.mjs:471-590` |
| **Medium** | Cost / Safety | Temporary high Gemini limits from bulk import (`300`/10m, `800`/day, `$5`/mo) are still committed in `ai-limits.json` and `worker/wrangler.toml`; browser-only mode (`directGemini.ts`) does not enforce `ai-limits.json` | `ai-limits.json`, `worker/wrangler.toml`, `src/lib/storage/directGemini.ts` |
| **Medium** | Security | `localStorage` holds 90-day Bearer tokens with no CSP `<meta>` tag on GitHub Pages | `index.html`, `src/lib/storage/session.ts` |
| **Medium** | Correctness / Scale | Stats silently truncate at 500 recent `practice_events`; tag endpoints scan up to 2,000 `common_words` rows & parse JSON in JS | `worker/src/index.ts:861-921,1235-1259`, `server/index.mjs` |
| **Medium** | Testing & CI | Zero HTTP/integration tests for backend endpoints, zero UI tests, and CI does not typecheck `worker/` | `tests/core.test.ts`, `.github/workflows/deploy-pages.yml` |
| **Low** | Data Integrity | `common_words` has no `UNIQUE(word_lower)` constraint; `POST /api/words` does not enforce `maxWordsTotal` or per-user word uniqueness on the server | `worker/schema.sql`, `worker/src/index.ts`, `server/index.mjs` |

---

## 1. Security Concerns

### 1.1 No Token Revocation on PIN Reset (High)
- **What happens today**: Student session tokens are stateless HMAC-SHA256 tokens valid for **90 days**. `getSession` verifies the HMAC signature, expiry, and `SELECT id FROM users WHERE id = ?`.
- **Risk**: If a student's PIN leaks or a shared device is lost, using Admin → **Reset PIN** updates `pin_salt` / `pin_hash` in `users`, **but all previously issued 90-day tokens remain valid** until they expire.
- **Fix**: Add a `token_version INTEGER NOT NULL DEFAULT 1` column to `users`, include `tv` in the signed token payload, verify `row.token_version === session.tv` in `getSession`, and increment `token_version = token_version + 1` on PIN reset (plus optionally offer a "Log out all devices" button).

### 1.2 5-Digit PIN & Invite Code Brute-Force Surface (High)
- **What happens today**:
  - A 5-digit PIN has only 100,000 combinations.
  - Login throttling checks `login:${username}:${ip}` (5 failures / 15 min) and `login_ip:${ip}` (15 failures / 15 min).
  - Signup (`POST /api/auth/register`) checks `FAMILY_INVITE_CODE` with constant-time compare, **but has zero IP rate limiting** on wrong invite codes.
- **Risk**:
  - A distributed scanner rotating IPs could try 5 PIN guesses per IP indefinitely against a known username because there is no IP-independent `login_user:${username}` counter.
  - An attacker can brute-force a short `FAMILY_INVITE_CODE` rapidly from a single IP (also burning D1/Worker requests).
- **Fix**:
  - Add a per-username global lockout bucket (e.g. max 15 failed attempts per `username_lower` per 15 min regardless of IP).
  - Throttle failed `FAMILY_INVITE_CODE` attempts per IP (e.g. max 10 failures / 15 min).
  - Use a long, random `FAMILY_INVITE_CODE` (12+ characters).

### 1.3 Bearer Tokens in `localStorage` Without CSP on GitHub Pages (Medium)
- **What happens today**: Session tokens (and in browser-only mode, `geminiApiKey`) are stored in `localStorage`. `server/index.mjs` sends a strict `Content-Security-Policy` header, but GitHub Pages serves `index.html` without custom HTTP headers and `index.html` currently has no `<meta http-equiv="Content-Security-Policy">`.
- **Risk**: While React escapes rendered text and `sanitizePlainText` strips `<`/`>`, any future XSS bug or compromised dependency could exfiltrate `localStorage` tokens.
- **Fix**:
  - Add a tight `<meta http-equiv="Content-Security-Policy">` to `index.html` (restricting `script-src 'self'`, `object-src 'none'`, `base-uri 'self'`, and explicit `connect-src` allowlist).
  - Longer-term (if moving off GitHub Pages to Cloudflare Pages on the same site/domain), switch session transport to `HttpOnly; Secure; SameSite=Strict` cookies so JS can never read the token.

### 1.4 Non-Atomic Rate Limit & Auth Failure Counters in D1 (Low–Medium)
- **What happens today**: `checkAiRateLimit` and `recordAuthFailure` in `worker/src/index.ts` do `SELECT` followed by `INSERT` or `UPDATE` in two separate statements.
- **Risk**: Concurrent burst requests from the same IP can race past the threshold slightly, and each check consumes 2 D1 queries instead of 1.
- **Fix**: Use a single atomic SQLite `INSERT ... ON CONFLICT(bucket_key) DO UPDATE SET count = CASE WHEN ? - window_start >= ? THEN 1 ELSE count + 1 END, window_start = CASE WHEN ? - window_start >= ? THEN ? ELSE window_start END RETURNING count`.

### 1.5 Local Server Static Path Check Nit (Low)
- **What happens today**: `server/index.mjs:387` checks `if (!candidate.startsWith(DIST_DIR))`.
- **Risk**: If a sibling folder like `dist-backup/` ever existed next to `dist/`, `startsWith(DIST_DIR)` without a trailing separator would match it.
- **Fix**: Check `candidate !== DIST_DIR && !candidate.startsWith(DIST_DIR + path.sep)`.

---

## 2. Maintainability & Ability to Evolve Safely

### 2.1 Backend Monoliths & Code Duplication (`worker/` vs `server/`) (High)
- **What happens today**:
  - `worker/src/index.ts` is **1,941 lines** in a single file.
  - `server/index.mjs` is **1,715 lines** in a single file.
  - Because `server/` is plain `.mjs` (avoiding a build step), it **re-implements** validation (`validateWordBody`, `sanitizeText`), Gemini prompt payloads, WAV header encoding, auth (`server/auth.mjs`), and AI limits (`server/aiLimits.mjs`) instead of importing `shared/*.ts`.
  - `computeUserStats` is copy-pasted across **three** files (`worker/src/index.ts`, `server/stats.mjs`, `src/lib/storage/adapter.ts`).
- **Drift that has ALREADY occurred** (found during this audit):
  1. `server/index.mjs` (`PATCH /api/words/:id/progress`, line 1281) does **not** run `validateProgress` — it stores raw `parsed.data.progress` directly in SQLite, whereas `worker/src/index.ts` validates and clamps every field.
  2. `server/index.mjs` checks `if (!GEMINI_API_KEY)` **before** checking the local TTS audio cache (`line 1398`), whereas `worker/src/index.ts` serves R2 cache hits even if `GEMINI_API_KEY` is unset.
  3. `server/index.mjs` enrichment prompt text differs subtly from `shared/geminiPrompts.ts`.
  4. `directGemini.ts` does **not** call `shared/aiLimits.ts` at all, even though `README.md` documents browser-only `localStorage` limit enforcement.
- **Why this matters for future changes**: Every new feature (a new field on words, a new practice mode, a new role check) must be edited in 2–3 separate places, making regressions likely for both humans and AI agents.
- **Recommended fix**:
  1. Split `worker/src/index.ts` into focused route modules (`worker/src/routes/auth.ts`, `words.ts`, `commonWords.ts`, `admin.ts`, `ai.ts`, `db.ts`).
  2. Move `computeUserStats` into `shared/stats.ts` so frontend, Worker, and local server share one implementation.
  3. **Decide whether `server/` is still needed long-term**, or if it is, run it via Node 22's native TypeScript support (`node --experimental-strip-types`, built into Node 22.6+) or a tiny `esbuild` bundle so `server/` imports `shared/*.ts` directly instead of duplicating it! Better yet, extract a tiny `DbAdapter` interface so **one** shared router runs on both D1 (async) and Node SQLite (sync wrapped in Promise).

### 2.2 Ad-Hoc Schema Migrations (Medium)
- **What happens today**: `server/db.mjs` mutates existing SQLite tables via `PRAGMA table_info` checks on startup, while Cloudflare D1 (`worker/schema.sql`) has no migration files and requires running manual `ALTER TABLE` statements via `wrangler d1 execute`.
- **Risk**: Adding columns later risks breaking production D1 if someone deploys Worker code before manually running the `ALTER TABLE`.
- **Fix**: Adopt Wrangler's built-in `worker/migrations/0001_initial.sql`, `0002_...sql` workflow (`wrangler d1 migrations apply`) and mirror those exact SQL files in `server/db.mjs`.

---

## 3. Performance, Data Integrity & Scalability Concerns

### 3.1 `practice_events` 500-Row Cap Quietly Breaks Statistics Over Time (Medium)
- **What happens today**: `GET /api/stats` and `GET /api/admin/users/:id/stats` fetch `SELECT * FROM practice_events WHERE user_id = ? ORDER BY created_at DESC LIMIT 500` and compute `attempts7d`, `attempts30d`, and `byMode` totals from those 500 rows.
- **Impact**: A student doing 20 cards/day hits 500 rows in **25 days**. After that, `attempts30d` and all-time `byMode` counts freeze/undercount silently!
- **Fix**: Compute `attempts7d`, `attempts30d`, and `byMode` aggregates directly in SQL (`COUNT(*)` with `GROUP BY mode, outcome`), and only fetch `LIMIT 25` for `recentEvents`.

### 3.2 Full Table Scans & Silent 2,000-Row Ceiling on Tag Queries (Medium)
- **What happens today**: `GET /api/common-words/tags`, `GET /api/common-words/by-tag`, and `POST /api/words/bulk-from-tag` read up to 2,000 rows from `common_words` and parse `tags_json` in JavaScript on every request.
- **Impact**: Fine for a few hundred words, but once `common_words` exceeds 2,000 entries, words/tags silently disappear from tag lookups, and every tag list check burns thousands of D1 row reads.
- **Fix**: Add a normalized `common_word_tags(common_word_id TEXT, tag TEXT, tag_lower TEXT)` table with an index on `tag_lower`, or use SQLite's `json_each(tags_json)` with proper pagination.

### 3.3 Missing Uniqueness & Quota Guards on Writes (Low)
- `common_words` lacks a `UNIQUE(word_lower)` index, so concurrent saves or Admin re-adding an existing word can create duplicate entries for the same word.
- `user_words` lacks a `UNIQUE(user_id, LOWER(word))` constraint, so direct API calls can insert duplicate words for the same user.
- `POST /api/words` and `POST /api/words/bulk-from-tag` do not check whether the user has already reached `LIMITS.maxWordsTotal` (2,000) before inserting.

### 3.4 N+1 Queries on `GET /api/admin/users` (Low)
- `worker/src/index.ts:1064-1097` runs 2 D1 queries per user inside `Promise.all`. Fine for < 20 family users; if the app ever grows to a classroom/club, replace with a single SQL aggregation query.

### 3.5 Client-Side Progress Authority (Low)
- `PATCH /api/words/:id/progress` trusts the client-supplied `progress` object. If a student practices simultaneously in two open tabs/devices, the second save can overwrite the first's box/attempts. Computing the next Leitner state server-side from `(mode, outcome)` would make multi-device sync conflict-free.

---

## 4. Operational, Cost & UX Concerns

### 4.1 Elevated Temporary Gemini Caps Still Active (Medium)
- `ai-limits.json` and `worker/wrangler.toml` still contain the raised temporary bulk-import caps (`300` calls / 10 min, `800`/day, `550` enrich/day, `250` TTS/day, `$5.00`/month).
- **Action**: Once your 200-word bulk imports are finished, dial these back down to calm everyday values (e.g. `40` / 10 min, `120`/day, `40` enrich/day, `80` TTS/day, `$2.00`/month) and redeploy the Worker.

### 4.2 Unbounded Audio Caches (Low)
- Browser `IndexedDB` (`audio_cache`), local `data/audio-cache/`, and Cloudflare R2 (`AUDIO_CACHE`) have no LRU eviction or lifecycle rule.
- For ~500 words + ~1,000 sentences (~100 KB WAV each ≈ 150 MB), R2's 10 GB free tier has enormous headroom, and browser IndexedDB handles tens of MB easily. Still, adding an R2 object lifecycle rule (e.g. expire unused after 365 days) or compressing cached audio / capping IndexedDB entries is good long-term hygiene.

### 4.3 Logged-In Student Settings Visibility (Low — UX Note)
- In `SettingsDialog.tsx:31`, `showAdminInfraSection` hides **Voice reader** (`gemini-with-fallback` vs `browser-only`), **Gemini voice**, and **Clear cached audio** for logged-in normal users (alongside the server URL / backend mode).
- If a student wants to pick a different British voice (`Kore`, `Aoede`, `Puck`, etc.) or switch to offline device voice while signed in, moving Voice preferences out of the Admin/Infra card into Look & Practice would let them do so without exposing server URLs.

### 4.4 Minor React Hook & Documentation Nits (Low)
- `ExplainPractice.tsx:82`: `useCallback` dependency array lists `[settings, word.word, word.definition]` instead of `[settings, word]` (could use stale `word.definitions` if edited in place).
- `README.md:126`: Still mentions `Import JSON` even though the Import button was removed from `WordLibrary.tsx`.

---

## 5. Testing & CI/CD Gaps

1. **No backend API / security integration tests**: Currently `tests/core.test.ts` (22 tests) covers pure functions only. High-value invariants — IDOR isolation (`user_id` scoping), guaranteed zero DB writes during `admin_preview`, 3-signups/day cap, brute-force lockouts, and bulk-add tag merging — are not automatically tested against SQLite or Miniflare/Vitest.
2. **Worker typecheck missing from CI**: `.github/workflows/deploy-pages.yml` runs `npm test` and `npm run build` (frontend only), but does not run `cd worker && npm ci && npm run typecheck`. A breaking change in `shared/*.ts` could pass GitHub Actions while silently breaking `worker/src/index.ts`.
3. **No frontend smoke/E2E tests**: Pagination, filter combinations, and the bottom-anchored spelling keyboard have no automated UI test coverage.

---

## 6. Recommended Remediation Roadmap

### Quick Wins (1–2 hours total)
1. **Dial back `ai-limits.json` & `worker/wrangler.toml`** after finishing bulk word imports and redeploy Worker.
2. **Add `token_version` to `users`** so Admin PIN resets immediately invalidate old 90-day sessions.
3. **Add per-username login lockout + invite-code IP throttling** on `/api/auth/login` and `/api/auth/register`.
4. **Add `<meta http-equiv="Content-Security-Policy">`** to `index.html`.
5. **Fix `server/index.mjs` drift**: validate `progress` on `PATCH`, check TTS cache before `GEMINI_API_KEY`, fix `DIST_DIR + path.sep` check.
6. **Add `cd worker && npm run typecheck`** to `.github/workflows/deploy-pages.yml`.

### Medium-Term Improvements (Half-day each)
1. **Fix `GET /api/stats` 500-event cap** using SQL aggregation (`GROUP BY mode, outcome`) so 30-day and all-time stats stay accurate forever.
2. **Modularise `worker/src/index.ts`** into route files and unify `computeUserStats` into `shared/stats.ts`.
3. **Add backend integration tests** (starting with local SQLite or Miniflare) covering Auth, IDOR, Admin Preview zero-write guarantee, and Bulk Add.
4. **Wire `shared/aiLimits.ts` into `directGemini.ts`** (or explicitly document browser-only mode as unmanaged if rarely used).

### Longer-Term Structural Cleanup
1. **Eliminate `server/` duplication** by sharing TypeScript route handlers with `worker/` via a thin `DbAdapter`, or deprecating `server/` if Cloudflare Worker is the sole backend you use.
2. **Adopt versioned SQL migrations** (`worker/migrations/*.sql`) and normalize `common_word_tags` before the common database approaches 1,500+ words.
