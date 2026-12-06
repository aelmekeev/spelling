# Architecture, Security & Maintainability Review

This document captures an engineering audit of **Wordbook 11+**. The codebase has solid baseline security hygiene (parameterised SQL, PBKDF2 PIN hashing, HMAC session tokens, strict CORS, bounded payloads, structured Gemini schemas) and a clean modular Cloudflare Worker + shared TypeScript layout.

The sections below highlight the remaining security, scalability, operational, and testing concerns worth addressing next.

---

## Summary of Priority Concerns

| Priority | Category | Concern | Location(s) |
| :---: | :--- | :--- | :--- |
| **High** | Security | No session revocation on Admin PIN reset (a lost/compromised device keeps 90-day access) | `worker/src/dbHelpers.ts`, `worker/src/routes/admin.ts`, `shared/auth.ts` |
| **High** | Security | Login brute-force bucket is keyed by `(username, IP)` only — lacks a global per-username lockout against rotating IPs; `/api/auth/register` does not throttle failed `FAMILY_INVITE_CODE` guesses | `worker/src/routes/auth.ts` |
| **Medium** | Cost / Safety | Elevated bulk-import Gemini caps (`300`/10m, `800`/day, `$5`/mo) are currently active in `ai-limits.json` and `worker/wrangler.toml`; browser-only mode (`directGemini.ts`) does not enforce `ai-limits.json` | `ai-limits.json`, `worker/wrangler.toml`, `src/lib/storage/directGemini.ts` |
| **Medium** | Security | `localStorage` holds 90-day Bearer tokens with no `<meta http-equiv="Content-Security-Policy">` on GitHub Pages | `index.html`, `src/lib/storage/session.ts` |
| **Medium** | Correctness / Scale | Stats truncate at 500 recent `practice_events`; tag endpoints scan up to 2,000 `common_words` rows & parse `tags_json` in JS | `worker/src/routes/words.ts`, `worker/src/routes/admin.ts`, `worker/src/routes/commonWords.ts` |
| **Medium** | Operations / Migrations | Cloudflare D1 schema (`worker/schema.sql`) has no versioned migration files (`worker/migrations/*.sql`) | `worker/schema.sql`, `worker/wrangler.toml` |
| **Medium** | Testing | Unit tests cover pure `shared/` and `src/lib/` logic only — zero HTTP integration tests for Worker routes and zero UI tests | `tests/core.test.ts` |
| **Low** | Data Integrity | `common_words` lacks a `UNIQUE(word_lower)` constraint; `POST /api/words` does not enforce `maxWordsTotal` or per-user word uniqueness on the server | `worker/schema.sql`, `worker/src/routes/words.ts` |

---

## 1. Security Concerns

### 1.1 No Token Revocation on PIN Reset (High)
- **Current behaviour**: Student session tokens are stateless HMAC-SHA256 tokens valid for **90 days**. `getSession` (`worker/src/dbHelpers.ts`) checks signature, expiry, and `SELECT id FROM users WHERE id = ?`.
- **Risk**: If a student's PIN leaks or a shared device is lost, resetting the PIN via Admin → **Reset PIN** updates `pin_salt` / `pin_hash` in `users`, **but previously issued 90-day tokens remain valid** until expiry.
- **Fix**: Add `token_version INTEGER NOT NULL DEFAULT 1` to `users`, embed `tv` in the signed token payload, verify `row.token_version === session.tv` in `getSession`, and increment `token_version = token_version + 1` on PIN reset.

### 1.2 5-Digit PIN & Invite Code Brute-Force Surface (High)
- **Current behaviour**:
  - A 5-digit PIN has 100,000 possible values.
  - Login throttling in `worker/src/routes/auth.ts` checks `login:${username}:${ip}` (5 failures / 15 min) and `login_ip:${ip}` (15 failures / 15 min).
  - Signup (`POST /api/auth/register`) checks `FAMILY_INVITE_CODE` with constant-time compare, **without IP rate limiting** on failed guesses.
- **Risk**:
  - A distributed attacker rotating IPs can try 5 guesses per IP indefinitely against a known username because there is no IP-independent `login_user:${username}` lockout.
  - An attacker can rapidly brute-force a short `FAMILY_INVITE_CODE` from a single IP.
- **Fix**:
  - Add a global per-username bucket (`login_user:${lower}`, e.g. 15 failures / 15 min regardless of IP).
  - Throttle failed `FAMILY_INVITE_CODE` attempts per IP (e.g. 10 failures / 15 min).
  - Keep `FAMILY_INVITE_CODE` long and random (12+ characters).

### 1.3 Bearer Tokens in `localStorage` Without CSP on GitHub Pages (Medium)
- **Current behaviour**: Session tokens (and in browser-only mode, `geminiApiKey`) are stored in `localStorage`, and `index.html` has no `<meta http-equiv="Content-Security-Policy">` tag (GitHub Pages does not support custom HTTP response headers).
- **Risk**: While React escapes rendered values and `sanitizePlainText` strips `<`/`>`, any future XSS vulnerability or compromised dependency could read `localStorage`.
- **Fix**:
  - Add a strict `<meta http-equiv="Content-Security-Policy">` to `index.html` (restricting `script-src 'self'`, `object-src 'none'`, `base-uri 'self'`, and explicit `connect-src` allowlist).
  - Longer-term (if hosting the frontend on Cloudflare Pages under the same site/domain as the Worker), migrate sessions to `HttpOnly; Secure; SameSite=Strict` cookies.

### 1.4 Non-Atomic Rate Limit & Auth Failure Counters in D1 (Low–Medium)
- **Current behaviour**: `checkAiRateLimit` (`worker/src/limits.ts`) and `recordAuthFailure` (`worker/src/routes/auth.ts`) perform `SELECT` followed by `INSERT`/`UPDATE` in two queries.
- **Risk**: Concurrent bursts from the same IP can slightly race the limit, and each check consumes 2 D1 queries instead of 1.
- **Fix**: Replace with a single atomic `INSERT ... ON CONFLICT(bucket_key) DO UPDATE ... RETURNING count` SQL statement.

---

## 2. Performance, Data Integrity & Scalability Concerns

### 2.1 `practice_events` 500-Row Cap Truncates Statistics Over Time (Medium)
- **Current behaviour**: `GET /api/stats` and `GET /api/admin/users/:id/stats` fetch `SELECT * FROM practice_events WHERE user_id = ? ORDER BY created_at DESC LIMIT 500` and compute `attempts7d`, `attempts30d`, and `byMode` totals from those 500 rows.
- **Impact**: A student doing 20 cards/day reaches 500 rows in **25 days**, after which `attempts30d` and all-time `byMode` counts silently undercount.
- **Fix**: Compute `attempts7d`, `attempts30d`, and `byMode` totals directly in D1 SQL (`COUNT(*)` with `GROUP BY mode, outcome`), and fetch only `LIMIT 25` rows for `recentEvents`.

### 2.2 Full Table Scans & 2,000-Row Ceiling on Tag Queries (Medium)
- **Current behaviour**: `GET /api/common-words/tags`, `GET /api/common-words/by-tag`, and `POST /api/words/bulk-from-tag` scan up to 2,000 rows from `common_words` and parse `tags_json` in JavaScript.
- **Impact**: Fast at a few hundred words, but above 2,000 entries words/tags silently truncate and every tag request reads thousands of D1 rows.
- **Fix**: Normalize into a `common_word_tags(common_word_id TEXT, tag TEXT, tag_lower TEXT)` table indexed on `tag_lower`, or query with SQLite `json_each(tags_json)`.

### 2.3 Ad-Hoc D1 Schema Changes (Medium)
- **Current behaviour**: `worker/schema.sql` contains full `CREATE TABLE IF NOT EXISTS` definitions with no versioned migration files.
- **Risk**: Adding columns later requires manually running `ALTER TABLE` against remote D1 before deploying Worker changes.
- **Fix**: Adopt Wrangler's built-in `worker/migrations/0001_initial.sql`, `0002_...sql` flow (`npx wrangler d1 migrations apply`).

### 2.4 Missing Uniqueness & Quota Guards on Writes (Low)
- `common_words` has no `UNIQUE(word_lower)` constraint, so concurrent saves or Admin re-adding an existing word can create duplicate entries.
- `user_words` has no `UNIQUE(user_id, LOWER(word))` constraint, so direct API calls can insert duplicate words for the same user.
- `POST /api/words` and `POST /api/words/bulk-from-tag` do not check `LIMITS.maxWordsTotal` (2,000) before inserting.

### 2.5 N+1 Queries on `GET /api/admin/users` (Low)
- `worker/src/routes/admin.ts` runs 2 D1 queries per user inside `Promise.all`. Fine for small family usage (< 20 users); if expanding to larger groups, replace with a single SQL aggregation query.

### 2.6 Client-Side Progress Authority (Low)
- `PATCH /api/words/:id/progress` validates and stores the client-computed `progress` object. Computing the next Leitner box server-side from `(mode, outcome)` would prevent stale overwrites if a student practices on two devices simultaneously.

---

## 3. Operational, Cost & UX Notes

### 3.1 Elevated Temporary Gemini Caps Currently Active (Medium)
- `ai-limits.json` and `worker/wrangler.toml` currently have elevated bulk-import caps (`300` calls / 10 min, `800`/day, `550` enrich/day, `250` TTS/day, `$5.00`/month).
- **Action**: Once large bulk word imports are complete, dial these back down to everyday values (e.g. `40` / 10 min, `120`/day, `40` enrich/day, `80` TTS/day, `$2.00`/month) and run `npm run worker:deploy`.

### 3.2 Browser-Only Mode Does Not Enforce `ai-limits.json` (Medium)
- `src/lib/storage/directGemini.ts` calls the Gemini API directly without checking `shared/aiLimits.ts` counters in `localStorage`. If browser-only mode is used with a personal API key, wiring `shared/aiLimits.ts` into `directGemini.ts` closes that gap.

### 3.3 Unbounded Audio Caches (Low)
- Neither browser `IndexedDB` (`audio_cache`) nor Cloudflare R2 (`AUDIO_CACHE`) has an eviction policy. Adding an R2 lifecycle rule (e.g. expire objects after 365 days) keeps storage bounded automatically.

### 3.4 Logged-In Student Settings Visibility & Minor Hook Nit (Low)
- `SettingsDialog.tsx` hides **Voice reader**, **Gemini voice**, and **Clear cached audio** for logged-in students (alongside Worker URL settings). Moving voice preferences into the Look & Practice card would let students adjust voices without exposing connection settings.
- `ExplainPractice.tsx:82`: `useCallback` dependency array lists `[settings, word.word, word.definition]` instead of `[settings, word]`.

---

## 4. Testing Gaps

1. **No Worker route integration tests**: `tests/core.test.ts` (22 tests) covers pure logic in `shared/` and `src/lib/`, but Worker routes (`worker/src/routes/*`) have no automated HTTP tests verifying IDOR isolation, Read-Only Admin Preview zero-write guarantees, 3-signups/day cap, brute-force lockouts, or bulk-add tag merging.
2. **No frontend component/E2E tests**: Pagination, progress/tag filter combinations, and the bottom-anchored spelling keyboard are verified manually rather than by automated UI tests.

---

## 5. Prioritised Action Plan

### Quick Wins
1. **Dial back `ai-limits.json` & `worker/wrangler.toml`** after bulk word imports and redeploy Worker.
2. **Add `token_version` to `users`** so Admin PIN resets immediately revoke old 90-day tokens.
3. **Add per-username login lockout + invite-code IP throttling** in `worker/src/routes/auth.ts`.
4. **Add `<meta http-equiv="Content-Security-Policy">`** to `index.html`.

### Medium-Term Improvements
1. **Fix `GET /api/stats` 500-event cap** via SQL `GROUP BY mode, outcome` aggregation.
2. **Add Worker route integration tests** (using Vitest + Miniflare or mocked D1/R2) covering Auth, IDOR, Admin Preview read-only enforcement, and Bulk Add.
3. **Adopt Wrangler D1 migrations** (`worker/migrations/`) and normalize `common_word_tags` before the common database approaches 1,500+ words.
4. **Wire `shared/aiLimits.ts` into `directGemini.ts`** for consistent budget protection in browser-only mode.
