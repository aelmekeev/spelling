# Architecture, Security & Maintainability Review

This document captures an engineering audit of **Wordbook 11+**. The codebase has solid baseline security hygiene (parameterised SQL, PBKDF2 PIN hashing, HMAC session tokens, strict CORS, bounded payloads, structured Gemini schemas) and a clean modular Cloudflare Worker + shared TypeScript layout.

The sections below highlight the remaining security, scalability, and operational concerns worth addressing next.

---

## Summary of Priority Concerns

All High, Medium, and data-integrity items have been addressed. Remaining low-priority notes are listed below.

---

## 1. Security Concerns

### 1.1 Bearer Tokens Stored in `localStorage` (Low — Trade-off of GitHub Pages Hosting)
- **Current behaviour**: Because the frontend is hosted on `github.io` and the Worker on `workers.dev` (cross-site), signed Bearer tokens are stored in `localStorage` (mitigated by strict React escaping, `sanitizePlainText`, and a build-time `<meta http-equiv="Content-Security-Policy">` with `script-src 'self'`).
- **Future hardening option**: If frontend hosting ever moves to Cloudflare Pages under the same site/domain as the Worker, migrate sessions to `HttpOnly; Secure; SameSite=Strict` cookies so tokens are inaccessible to JavaScript.

---

## 2. Performance & Scalability Concerns

### 2.1 N+1 Queries on `GET /api/admin/users` (Low)
- `worker/src/routes/admin.ts` runs 2 D1 queries per user inside `Promise.all`. Fine for small family usage (< 20 users); if expanding to larger groups, replace with a single SQL aggregation query.

### 2.2 Client-Side Progress Authority (Low)
- `PATCH /api/words/:id/progress` validates and stores the client-computed `progress` object. Computing the next Leitner box server-side from `(mode, outcome)` would prevent stale overwrites if a student practices on two devices simultaneously.

---

## 3. Operational & UX Notes

### 3.1 Unbounded Audio Caches (Low)
- Neither browser `IndexedDB` (`audio_cache`) nor Cloudflare R2 (`AUDIO_CACHE`) has an eviction policy. Adding an R2 lifecycle rule (e.g. expire objects after 365 days) keeps storage bounded automatically.

### 3.2 Logged-In Student Settings Visibility & Minor Hook Nit (Low)
- `SettingsDialog.tsx` hides **Voice reader** and **Clear cached audio** for logged-in students (alongside Worker URL settings). Moving those preferences into the Look & Practice card would let students toggle offline device voice or clear local cache without exposing connection settings.
- `ExplainPractice.tsx:82`: `useCallback` dependency array lists `[settings, word.word, word.definition]` instead of `[settings, word]`.

---

## 4. Prioritised Action Plan

- Eliminate N+1 queries on `GET /api/admin/users`, move Leitner progress updates server-side, add audio cache eviction, and expose voice/cache controls to logged-in students.
