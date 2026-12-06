# Users, Admin Tools & Shared Word Database — Design Document

## 1. Overview & Goals

Extend **Wordbook 11+** from a single shared notebook into a lightweight, secure **multi-user** study app supporting both the **Local Node Server** (SQLite) and **Cloudflare Worker** (D1), while keeping browser-only mode working smoothly as a single-device guest fallback.

### Key Capabilities
1. **Backend-Configured Admin Account** (`ADMIN_USERNAME` + `ADMIN_PIN` stored strictly as backend secrets):
   - View the list of all registered users and their activity.
   - Add, edit, and curate words in the **common word database**.
   - View detailed statistics and progress for each user.
   - **Preview / Login as any user (Read-Only Debug Mode)** to test their exact experience without saving *any* actions, attempts, or changes to that user's data or statistics.
2. **Self-Service Normal Users** (capped at **max 3 new accounts per UTC day**):
   - Register with a `username` + **5-digit PIN**.
   - Stay logged in on the current device automatically, with a clean **Log out (forget device)** action and seamless login on another device using the same username + 5-digit PIN.
   - View their own **Statistics** page (mastery breakdown, accuracy, recent practice, tricky words).
3. **Common Word Database with Pre-populated Approval Flow**:
   - When a normal user adds a word, the app first checks the **common word database** (words added by Admin or other users).
   - If found, all fields are **pre-populated** in the Add Word dialog for the user to **review and approve** (and optionally tweak) before adding to their personal list — avoiding duplicate Gemini API calls.
   - If not found, it follows the existing flow (manual or Gemini auto-fill) and contributes the approved word into the common database for future reuse.

---

## 2. Roles & Permissions Matrix

| Capability | Normal User (`user`) | Admin (`admin`) | Admin Previewing User (`admin_preview`) |
| :--- | :--- | :--- | :--- |
| Practice Spelling / Meaning / Explain | Own word list (saved) | Optional / via Preview | Target user's word list (**dry-run, NOT saved**) |
| View own statistics | Yes | N/A (Admin dashboard) | Target user's real statistics (read-only) |
| Add / edit / delete own words | Yes | Via Common DB | Simulated in UI only (**zero DB writes**) |
| Lookup & pre-populate from Common DB | Yes (requires approval) | Yes | Yes (dry-run only) |
| Curate / edit / delete Common DB words | No | Yes | No |
| View list of all users & per-user stats | No | Yes | No (exit preview first) |
| Start / exit Preview-as-User debug mode | No | Yes | Exit back to Admin |

---

## 3. Authentication, Security & Multi-Device Flow

### 3.1 Secrets & Credentials
- **Admin credentials** live exclusively in backend environment/secrets (never committed to git, never bundled into frontend code):
  - `ADMIN_USERNAME` (e.g. `admin` or parent's chosen name)
  - `ADMIN_PIN` (arbitrary secret string/PIN, recommended >= 6 digits or passphrase)
  - `SESSION_SECRET` (random 32-byte hex secret used to sign HMAC-SHA256 session tokens)
- **Normal users**:
  - `username`: 3–24 chars, `[a-zA-Z0-9_-]`, case-insensitive uniqueness (`username_lower`), reserved names blocked (`admin`, `root`, `system`, `guest`).
  - `pin`: strictly 5 digits (`^\d{5}$`).
  - **Stored hashed**: Per-user 16-byte random salt + **PBKDF2-SHA256 (100,000 iterations)** via Web Crypto (`crypto.subtle` on Cloudflare Worker) and `node:crypto` (`pbkdf2Sync` on Node 22). Plaintext PINs are never stored in SQLite or D1.

### 3.2 Protecting 5-Digit PINs & Account Creation
Because a 5-digit PIN has only 100,000 possible combinations, strict backend rate limiting is mandatory:
- **Signup cap**: Hard database-enforced limit of **3 new users per UTC day** (`SELECT COUNT(*) FROM users WHERE created_at >= <utc_day_start>`). Cannot be bypassed by clearing cookies or switching IPs.
- **Login brute-force protection**:
  - Max **5 failed login attempts per `(username_lower, IP)` per 15 minutes** and max **15 failed attempts per IP per 15 minutes** (persisted in SQLite/D1 `auth_attempts` table).
  - Returns HTTP `429` with a calm retry message when locked.
  - Always returns a generic `"Invalid username or PIN."` on failure (never reveals whether a username exists).
  - Constant-time comparison (`crypto.timingSafeEqual` / HMAC digest compare) for both admin secret checks and PBKDF2 hash comparisons.

### 3.3 Device Persistence, Logout & Multi-Device Login
- On signup or login, the backend issues a signed **HMAC-SHA256 Bearer session token** (valid for e.g. 90 days for normal users, 12 hours for Admin, 2 hours for Admin Preview).
- The browser stores `{ token, username, role }` in `localStorage` so returning to the app on that iPad/laptop logs in automatically without re-entering the PIN.
  - *Security note*: Storing a signed session token (instead of the raw PIN) in `localStorage` gives the exact same stay-logged-in convenience without leaving the user's reusable PIN in plaintext browser storage.
- Clicking **Log out** clears the stored token and local device state ("forgets" the user on that device) and returns to the Sign In screen.
- On another device, the user enters their `username` + **5-digit PIN** to sign in and immediately sees their synced word list and statistics.

### 3.4 Admin "Preview as User" (Read-Only Debug Mode)

```mermaid
sequenceDiagram
    participant Admin as "Admin Browser"
    participant API as "Backend (Worker / Node)"
    participant DB as "SQLite / D1"

    Admin->>API: "POST /api/admin/preview { userId } (Admin Bearer token)"
    API->>DB: "Verify target user exists"
    API-->>Admin: "Signed previewToken { role: 'admin_preview', targetUserId, readOnly: true }"
    Note over Admin: "Shows persistent 'Previewing as <user> (read-only)' banner"
    Admin->>API: "GET /api/words (previewToken)"
    API->>DB: "SELECT user_words WHERE user_id = targetUserId"
    API-->>Admin: "Target user's real words & due state"
    Admin->>API: "PATCH /api/words/:id/progress (previewToken)"
    API-->>Admin: "200 { previewOnly: true, saved: false, word: simulated }"
    Note over DB: "ZERO writes to user_words or practice_events"
    Admin->>Admin: "Click 'Exit Preview' -> restore Admin token"
```

- **Why dry-run `200 { previewOnly: true, saved: false }` instead of `403` on practice actions?**
  - Because Admin wants to *test functionality end-to-end* (complete a Spelling session, test Meaning mode, test Explain feedback, test adding/editing a word) without hitting error popups — while the backend strictly guarantees **zero database writes** to `user_words`, `practice_events`, or `common_words` whenever `session.readOnly === true`.
  - The frontend keeps the Admin's real token safely in memory/storage so clicking **Exit preview** immediately restores the Admin view.

---

## 4. Common Word Database & Pre-Populated Approval Flow

```mermaid
flowchart TD
    Start["User enters a word (e.g. 'reproach')"] --> Lookup["GET /api/common-words/lookup?word=reproach"]
    Lookup --> Exists{"Found in common_words?"}

    Exists -- "Yes" --> Prepop["Open Add Word modal pre-populated from common_words<br/>Badge: 'Pre-filled from shared wordbook — review & approve'"]
    Prepop --> ReviewA["User reviews / edits fields or tags"]
    ReviewA --> ApproveA["Click 'Approve & Add to My List'"]
    ApproveA --> SaveUserOnly["POST /api/words<br/>Creates row in user_words (linked to common_word_id)<br/>0 Gemini calls used"]

    Exists -- "No" --> EmptyModal["Open Add Word modal (standard flow)"]
    EmptyModal --> Enrich["Optional: Click 'Auto-fill with Gemini' or fill manually"]
    Enrich --> ApproveB["User reviews & clicks 'Save word'"]
    ApproveB --> SaveBoth["POST /api/words<br/>1) Inserts into user_words<br/>2) Inserts into common_words for future users"]
```

### Design Details
- **Priority when multiple common entries exist**: If Admin has curated an entry for `word_key`, return the admin-curated entry first; otherwise return the most recently created community entry.
- **Approval is always explicit**: Even when using the Quick Add bar, if a match exists in `common_words`, the app opens the **Review & Approve** dialog pre-populated with those fields so the user confirms (and can customise tags/definition) before adding it to their list.
- **Per-user customisation preserved**: Each user gets their own editable copy in `user_words` (plus a `common_word_id` reference). Editing a word in their personal notebook never alters `common_words` or another user's notebook.
- **Admin Common DB editing**: Admin can add, edit, or delete words directly in `common_words` (with Gemini auto-fill support). Updating a `common_words` entry updates future pre-populations without overwriting any user's personal edits or progress.

---

## 5. Database Schema (SQLite & Cloudflare D1)

Both `server/db.mjs` (Node SQLite) and `worker/schema.sql` (Cloudflare D1) share the exact same parameterized SQL schema:

```sql
-- 1. Registered normal users (Admin lives in backend env/secrets, not this table)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  pin_salt TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at DESC);

-- 2. Shared / common dictionary curated by Admin and enriched by users
CREATE TABLE IF NOT EXISTS common_words (
  id TEXT PRIMARY KEY NOT NULL,
  word TEXT NOT NULL,
  word_lower TEXT NOT NULL,
  part_of_speech TEXT NOT NULL,
  syllables TEXT NOT NULL DEFAULT '',
  definition TEXT NOT NULL DEFAULT '',
  example_sentences_json TEXT NOT NULL DEFAULT '[]',
  distractors_json TEXT NOT NULL DEFAULT '[]',
  synonyms_json TEXT NOT NULL DEFAULT '[]',
  antonyms_json TEXT NOT NULL DEFAULT '[]',
  spelling_tip TEXT NOT NULL DEFAULT '',
  curated_by_admin INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_common_words_lower ON common_words (word_lower, curated_by_admin DESC);

-- 3. Per-user notebook & independent spaced-repetition state
CREATE TABLE IF NOT EXISTS user_words (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  common_word_id TEXT,
  word TEXT NOT NULL,
  part_of_speech TEXT NOT NULL,
  syllables TEXT NOT NULL DEFAULT '',
  definition TEXT NOT NULL DEFAULT '',
  example_sentences_json TEXT NOT NULL DEFAULT '[]',
  distractors_json TEXT NOT NULL DEFAULT '[]',
  synonyms_json TEXT NOT NULL DEFAULT '[]',
  antonyms_json TEXT NOT NULL DEFAULT '[]',
  spelling_tip TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  progress_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_words_user ON user_words (user_id, created_at DESC);

-- 4. Append-only practice event log for user & admin statistics
CREATE TABLE IF NOT EXISTS practice_events (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  user_word_id TEXT NOT NULL,
  word TEXT NOT NULL,
  mode TEXT NOT NULL,       -- 'spelling' | 'meaning' | 'explain'
  outcome TEXT NOT NULL,    -- 'correct' | 'hinted' | 'incorrect' | 'spot_on' | 'almost' | 'not_quite'
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_practice_events_user_time ON practice_events (user_id, created_at DESC);

-- 5. Login brute-force throttling (shared across restarts / Worker isolates)
CREATE TABLE IF NOT EXISTS auth_attempts (
  bucket_key TEXT PRIMARY KEY NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL
);
```

### Migration from Existing `words` Table
On startup (Local Server) or via a migration SQL script (D1):
- Any existing rows in the legacy `words` table are copied into `common_words` (marked `curated_by_admin = 1`) so zero existing words are lost and new users immediately get pre-populated cards from them.

---

## 6. REST API Surface

### Authentication (`/api/auth/*`)
| Method & Path | Access | Behaviour |
| :--- | :--- | :--- |
| `POST /api/auth/register` | Public | `{ username, pin }` (5 digits). Checks 3-users/UTC-day cap, hashes PIN, creates user, returns `{ token, user }`. |
| `POST /api/auth/login` | Public | `{ username, pin }`. Checks rate limit; matches Admin secret OR hashed user PIN. Returns `{ token, user: { id, username, role } }`. |
| `GET /api/auth/me` | Authenticated | Returns current identity (`role`, `username`, `readOnly`, `previewTarget`). |

### Common Word Database (`/api/common-words/*`)
| Method & Path | Access | Behaviour |
| :--- | :--- | :--- |
| `GET /api/common-words/lookup?word=...` | Authenticated | Returns `{ match: CommonWord \| null }` (admin-curated preferred) for pre-populating the approval modal. |
| `GET /api/common-words` | Admin | Lists/searches all common words. |
| `POST /api/common-words` | Admin | Adds a curated word to `common_words`. |
| `PUT /api/common-words/:id` | Admin | Updates a common word. |
| `DELETE /api/common-words/:id` | Admin | Removes a common word. |

### User Notebook & Statistics (`/api/words/*`, `/api/stats`)
| Method & Path | Access | Behaviour |
| :--- | :--- | :--- |
| `GET /api/words` | User / Preview | Returns `user_words` strictly scoped to `effectiveUserId`. |
| `POST /api/words` | User (dry-run in Preview) | Adds approved word to `user_words`; if `commonWordId` absent and word not yet in `common_words`, also inserts into `common_words`. |
| `PUT /api/words/:id` | User (dry-run in Preview) | Updates own word (`WHERE id = ? AND user_id = ?`). |
| `DELETE /api/words/:id` | User (dry-run in Preview) | Deletes own word (`WHERE id = ? AND user_id = ?`). |
| `PATCH /api/words/:id/progress` | User (dry-run in Preview) | Updates `progress_json` AND appends a row to `practice_events`. |
| `GET /api/stats` | User / Preview | Returns computed statistics for `effectiveUserId` (mastery counts, accuracy by mode, 7-day & 30-day activity, tricky words, recent attempts). |

### Admin Management (`/api/admin/*`)
| Method & Path | Access | Behaviour |
| :--- | :--- | :--- |
| `GET /api/admin/users` | Admin only | Lists all normal users with summary counts (total words, mastered counts, last active, created date) + remaining daily signups (`e.g. 2 of 3 left today`). |
| `GET /api/admin/users/:id/stats` | Admin only | Full statistics & tricky-word breakdown for a specific user. |
| `POST /api/admin/preview` | Admin only | `{ userId }` → issues short-lived read-only `admin_preview` token for that user. |

---

## 7. UI / UX Design

Keeping the calm, distraction-free editorial notebook aesthetic:

1. **Sign-In / Create Account Screen** (shown when in Shared Server mode and not logged in):
   - Two clean tabs: **Sign in** and **Create account**.
   - **Sign in**: `Username` + `PIN` (works for both normal users and Admin — no separate hidden admin URL needed, though Admin PIN uses a standard password input while normal user creation validates 5 digits).
   - **Create account**: `Username` + `5-digit PIN` + `Confirm PIN` with clear hint (*"Remember your username and 5-digit PIN to sign in on another device."*).
2. **Header Navigation**:
   - **Normal user**: `Practice` · `Word List (N)` · `Statistics` · `Settings` · `username (Log out)`.
   - **Admin**: `Common Words` · `Users & Progress` · `Settings` · `Admin (Log out)`.
   - **Admin Preview Banner** (sticky subtle amber bar right under the header):
     > `Preview mode: viewing as "maya" — practice actions will not be saved to her statistics.` `[Exit preview]`
3. **User Statistics Page** (accessible to each user for themselves, and reused identically inside Admin → User Details!):
   - Calm summary tiles: Total words, Spelling mastered, Meaning mastered, Practice sessions/attempts in last 7 days.
   - Breakdown by mode (Spelling accuracy, Meaning accuracy, Explain verdicts).
   - **Needs attention (Tricky words)** list showing words with lowest mastery / recent misses.
   - **Recent practice log** (last 20 attempts, clean timestamped list).
4. **Admin Dashboard**:
   - **Users tab**: Table/cards of all normal users with word count, Spelling/Meaning mastery, last practiced date, **View stats** button, and **Preview as user (read-only)** button.
   - **Common Word Database tab**: Same clean Word List & Quick Add / Gemini Auto-fill experience, saving directly into `common_words` with an `Admin curated` badge.
5. **Pre-Populated Approval Flow in Word Editor**:
   - When a normal user enters a word and a match exists in `common_words`, the modal opens with a calm info banner: *"Pre-filled from the shared wordbook — please review and approve to add to your list."* and the primary button reads **Approve & add to my list**.

---

## 8. Security & Edge-Case Checklist

- **Zero cross-user leakage (IDOR)**: Every user query binds `user_id = session.effectiveUserId` in SQL.
- **Zero writes during Admin Preview**: Enforced in server/Worker middleware BEFORE any DB statement runs (`if (session.readOnly) return previewDryRun(...)`).
- **Admin routes strictly gated**: `session.role === 'admin'` required (`admin_preview` tokens cannot call `/api/admin/*`).
- **Config-file limits preserved**: `ai-limits.json` continues to enforce global daily/monthly/cost caps across all users; daily new-user limit (`maxNewUsersPerDay: 3`) can also live in `ai-limits.json` (or `app-limits.json`) so it is config-controlled too.
- **Browser-only mode unaffected**: When Settings → Connection mode is `This device only`, the app skips the login screen and continues working locally via IndexedDB as before.

---

## 9. Proposed Implementation Phases

1. **Phase 1 — Shared Auth & Schema**: Add user/PIN validation & PBKDF2/HMAC token utilities (`shared/auth.ts`), update SQLite (`server/db.mjs`) and D1 (`worker/schema.sql`) schemas + legacy `words` migration.
2. **Phase 2 — Backend Endpoints**: Implement `/api/auth/*`, `/api/common-words/*`, user-scoped `/api/words/*`, `/api/stats`, and `/api/admin/*` (including read-only `admin_preview` middleware) in both `server/index.mjs` and `worker/src/index.ts`.
3. **Phase 3 — Frontend UI**: Build `AuthScreen`, `StatsView`, `AdminDashboard`, `PreviewBanner`, pre-populated approval flow in `WordLibrary`/`WordEditorDialog`, and Logout/device-forget handling.
4. **Phase 4 — Security & Regression Tests**: Unit + integration tests verifying 3-users/day cap, 5-digit PIN hashing & brute-force lockout, IDOR isolation, common-word pre-population, and guaranteed zero DB writes during Admin Preview.

---

## 10. Finalized Decisions

1. **Public Signup Protection (`FAMILY_INVITE_CODE`)**: Implemented as an optional backend secret required only on `POST /api/auth/register` (alongside the hard `3` new users per UTC day cap).
2. **Admin User Recovery**: Admin can reset any user's 5-digit PIN (`POST /api/admin/users/:id/reset-pin`) and delete users (`DELETE /api/admin/users/:id`).
3. **Admin Scope**: Admin does not have a personal practice notebook — Admin manages Common Words (including flagged items & deletion), Users & Progress, and Read-Only Preview-as-User mode.
4. **Community Words & Flagging**: New words created by normal users contribute to `common_words` (with Admin-curated entries preferred). When a common word is pre-populated, users can **flag it for Admin attention** (`POST /api/common-words/:id/flag`) if anything looks wrong, and **regenerate fields with Gemini** before approving for their own list. Admin sees flagged words highlighted, can edit/regenerate/resolve flags, or delete common words.
