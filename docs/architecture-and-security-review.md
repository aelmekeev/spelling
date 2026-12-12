# Architecture, Security & Maintainability Review

This document captures the current security, reliability, and architectural posture of **Wordbook 11+**.

---

## 1. Current Baseline Controls

- **Authentication & Sessions**: Salted PBKDF2-SHA256 5-digit PIN hashing (`shared/auth.ts`), HMAC-SHA256 signed session tokens with `token_version` revocation on Admin PIN reset, atomic D1 login & invite-code brute-force lockouts (per-user-IP, global per-username, per-IP), and strict CORS origin allowlisting.
- **Data Isolation & Read-Only Preview**: Every student query is scoped by `user_id = session.sub`; Read-Only Admin Preview (`session.readOnly === true`) performs zero D1 mutations across all write endpoints.
- **Data Integrity & Scalability**: Versioned Wrangler D1 migrations (`worker/migrations/`), unique constraints on `common_words (word_lower)` and `user_words (user_id, LOWER(TRIM(word)))`, server-side `LIMITS.maxWordsTotal` enforcement, authoritative server-side Leitner progress transitions (`shared/spacedRepetition.ts`), SQL-aggregated user & admin stats, and indexed `common_word_tags`.
- **AI Safety & Caching**: Structured Gemini JSON schemas, XML-tagged prompt-injection isolation, atomic D1 per-IP burst rate limiting, daily/monthly request & USD caps enforced both server-side and in browser-only mode, voice/model-agnostic `v3` R2 + IndexedDB audio caches with bounded IndexedDB TTL/LRU eviction, and build-time `<meta http-equiv="Content-Security-Policy">` (`script-src 'self'`).
- **Automated Verification**: Module-matched Vitest unit tests (`tests/*.test.ts`), `jsdom` React component tests (`tests/*.test.tsx`), and SQLite-backed Worker HTTP integration & migration tests (`worker/tests/*.test.ts`).

---

## 2. Accepted Architectural Trade-Off

### Bearer Tokens Stored in `localStorage` (GitHub Pages Cross-Site Hosting)
- **Current behaviour**: Because the frontend is hosted on `github.io` and the Worker on `workers.dev` (cross-site), signed Bearer tokens are stored in `localStorage` (mitigated by strict React escaping, `sanitizePlainText`, and a build-time `<meta http-equiv="Content-Security-Policy">` with `script-src 'self'`).
- **Future hardening option**: If frontend hosting ever moves to Cloudflare Pages under the same site/domain as the Worker, migrate sessions to `HttpOnly; Secure; SameSite=Strict` cookies so tokens are inaccessible to JavaScript.
