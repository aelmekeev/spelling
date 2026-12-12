# Wordbook 11+ — Functional Guide

**Wordbook 11+** is a calm, distraction-free British English (`en-GB`) spelling and vocabulary study web app designed for UK 11+ exam preparation on mobile, iPad, and desktop. It deliberately avoids noisy gamification, streak anxiety, ads, and native autocorrect hints.

---

## 1. User Roles & Operating Modes

### Operating Modes
1. **Shared Server Mode (Default in production)**: Connects to the Cloudflare Worker (D1 SQLite + R2 audio cache). Enables multi-user accounts, cross-device sync, the shared Common Word Database, Admin tools, and server-side Gemini API proxying.
2. **Browser-Only Mode (`local-browser`)**: Single-device fallback using browser `IndexedDB` + `localStorage` and an optional user-supplied Gemini API key. Skips sign-in.

### Roles (Shared Server Mode)

| Role | How they sign in | Capabilities |
| :--- | :--- | :--- |
| **Student (`user`)** | Self-register or sign in with `username` + **5-digit PIN** (plus optional `FAMILY_INVITE_CODE` on signup) | Own word notebook, all practice modes, personal Stats, Quick/Advanced/Bulk add, flag shared words, JSON export. |
| **Admin (`admin`)** | Backend secrets (`ADMIN_USERNAME` + `ADMIN_PIN`) via the same Sign In form | Manage all users (view stats, reset PIN, delete user), curate Common Word Database (single & bulk AI import, resolve flags), launch **Read-Only Preview** as any student. |
| **Admin Preview (`admin_preview`)** | Launched from Admin → Users → **Preview as user** | Views a student's exact word list, due items, stats, and practice modes. Every write action (practice progress, add/edit/delete, bulk add, flag) runs in **dry-run mode** with zero DB writes. Persistent amber banner allows one-click **Exit preview**. |

---

## 2. Authentication & Navigation

- **Sign In / Create Account (`AuthScreen.tsx`)**:
  - Primary navigation tabs (`Practice`, `Words`, `Stats`) are hidden while signed out.
  - Normal signup validates `username` (3–24 chars, `[a-zA-Z0-9_-]`, reserved names blocked), 5-digit PIN + confirmation, optional family invite code, and enforces a global cap of **3 new accounts per UTC day**.
  - Signed sessions persist on the device via `localStorage` (90 days for students, 12 hours for Admin, 2 hours for Preview) until **Log out** (top-right exit icon) forgets the device.
- **Header (`Header.tsx`)**:
  - Top row: **Wordbook 11+** brand button (plus `"Admin Console"` subtitle for Admin only) on the left; **Settings** (cog icon) and **Log out** (exit icon) on the right.
  - Navigation tabs: `Practice`, `Words`, `Stats` for students (rendered as a segmented pill bar on mobile); `Users`, `Common Words` for Admin. Whenever the student has one or more flagged words, a warning `(!)` icon appears next to `Words` to signal attention is needed.

---

## 3. Practice Tab (`HomeDashboard.tsx`)

- **Summary tiles** (2×2 on mobile, 4-up on desktop):
  - Words in notebook
  - Due for spelling
  - Spelling mastered (Box 3+)
  - Meaning mastered (Box 3+)
- **Choose practice mode** (4 cards — tapping an already-selected mode immediately starts a session):
  - **Spelling**: Hear and spell with the hint-free keyboard.
  - **Meaning**: Pick the right definition from 4 choices.
  - **Cloze Choice**: Pick the word that fits the blanked sentence.
  - **Cloze Spelling**: Recall and spell the missing word from a blanked sentence + meaning clue.
  - **Synonyms & Antonyms**: Pick the word closest in meaning or opposite in meaning.
  - **Mixed**: Blends all non-Beta modes (Spelling, Meaning, Cloze Choice, Cloze Spelling, Synonyms & Antonyms) based on what's due.
  - **Explain** *(Beta)*: Explain aloud in your own words.
- **Session controls**:
  - **Session length**: 5, 8, 10, or 15 words (defaults to user's saved preference).
  - **Word list / tag**: `All words`, `Tricky words only` (words attempted with Box ≤ 1 on spelling or meaning), or any user tag.
  - **Start session** CTA (full-width on mobile).

---

## 4. Practice Modes

- **Introduce New Words First** (`NewWordIntroCard.tsx`, enabled by default via Settings → *Introduce brand-new words with a short study card before testing*): Before quizzing a brand-new word (`attempts === 0` across all tracks) for the first time, shows a calm study preview card with the word, syllables, pronunciation (**Say word** / **Hear in a sentence**), meanings, example sentence, and spelling tip, advancing into the quiz card on **I’m ready — test me** (or `Enter`).

### 4.1 Spelling Mode (`SpellingPractice.tsx` + `CustomKeyboard.tsx`)
- **Anti-hint design**: Uses a non-editable letter tile display + a custom on-screen keyboard (QWERTY or ABC, plus hardware keyboard support) so iPadOS/iOS never opens QuickType predictions, autocorrect, or red spellcheck underlines. Diacritics on UK loanwords (e.g. `crèche`, `café`, `naïve`, `façade`) are normalised during matching and diffing so plain A–Z letters (`creche`, `cafe`) are accepted without leaking accented-key hints.
- **Bottom-anchored keyboard**: Docked with `position: fixed; bottom: 0` (respecting iOS safe-area insets) so wrapping long words, opening hints, or showing diff feedback never causes keys to jump.
- **Audio controls**: **Say word**, **Slowly** (0.76× playback rate), and **Hear in a sentence** (when example sentences exist).
- **Optional hints** (marks a correct answer as `hinted` instead of `correct`):
  - *Show blanked sentence* (masks target word and inflections with `_____`)
  - *First letter* (prefills first character)
  - *Syllable count* (shows syllable count, letter count, and part of speech)
  - Optional *Show blank letter slots* setting reveals exact word length up front.
- **Mistake feedback & Look-Cover-Write-Check**:
  - Shows a character-by-character Levenshtein diff (`match`, `wrong`, `extra`, `missing`), the correct spelling, syllables, and `spellingTip`.
  - When *Require retype on mistake* is enabled (default), enters a `retype` stage asking the student to type the word cleanly once before advancing.

### 4.2 Meaning Mode (`MeaningPractice.tsx` + `meaningOptions.ts`)
- Displays the target word, part of speech, syllables, and audio controls (**Say word**, **Hear in a sentence** — using the sentence counts as a hint).
- **Smart 4-choice builder**:
  - Picks **1 correct definition at random** from the word's `definitions` array (~3 varied descriptions or common senses) so the student cannot memorise the visual shape of one fixed sentence.
  - Mixes **0, 1, or 2 definitions** drawn from the student's *other unmastered words* (`meaning.box < 3`), preferring matching part-of-speech and excluding synonyms and all valid definitions of the target word.
  - Fills remaining slots from the word's dedicated confusing 11+ distractors (near-synonym nuances, antonym traps, look-alike confusions, story-context guesses).
- Supports keyboard shortcuts (`1`–`4` or `A`–`D` to answer, `Enter` to advance).
- After reveal, shows the example sentence, any alternate definitions (`Also: …`), optional synonyms/antonyms, and attributes peer distractors (*Meaning of "…"*) to reinforce cross-word learning.

### 4.3 Cloze Choice Mode (`ClozeChoicePractice.tsx` + `clozeOptions.ts`)
- Shows one of the word's example sentences with the target word (and inflections) masked (`______`) and 4 shuffled word choices (preferring same-part-of-speech peer words from the user's notebook, excluding synonyms, with built-in UK 11+ fallbacks if the notebook has fewer than 4 words).
- Supports keyboard shortcuts (`1`–`4` or `A`–`D`, `Enter` to advance) and reveals the full sentence, definition, audio playback, and meanings of each choice after answering.
- **Progress**: Correct advances `meaning` by `+1` **capped at Box 2 (`Familiar`)** (never demoting words already at Box 3–4, and never promoting to `Mastered` from Cloze Choice alone); incorrect resets `meaning` to Box 0. Attempts roll into **Meaning** accuracy on the Stats tab.

### 4.4 Cloze Spelling Mode (`ClozeSpellingPractice.tsx`)
- Shows a blanked example sentence alongside one of the word's definitions and part of speech, using the bottom-anchored hint-free `CustomKeyboard` without auto-playing spoken audio.
- Optional hints (*First letter*, *Syllable count*, *Hear word (hint)*) mark the attempt as `hinted`.
- **Progress**: Unhinted correct advances **both** `spelling` and `meaning` uncapped up to Box 4 (`Mastered`); hinted/incorrect updates `spelling` only without penalising `meaning` for a spelling typo. Attempts roll into **Spelling** accuracy on the Stats tab.

### 4.5 Synonyms & Antonyms Mode (`SynonymAntonymPractice.tsx` + `synonymAntonymOptions.ts`)
- Classic UK 11+ Verbal Reasoning drill asking either for the word **Closest in meaning (Synonym)** or **Opposite in meaning (Antonym)** with a distinct colour-coded prompt pill and 4 word options (`1`–`4` or `A`–`D`, `Enter` to advance).
- Draws 1 correct answer from `word.synonyms` or `word.antonyms`, optionally includes 1 opposite-relation trap, excludes all alternate valid answers, and fills remaining slots from same-POS peer words (or built-in UK 11+ fallbacks).
- **Progress**: Correct advances `meaning` by `+1` **capped at Box 2 (`Familiar`)** (never demoting words already at Box 3–4); incorrect resets `meaning` to Box 0. Attempts roll into **Meaning** accuracy on the Stats tab.

### 4.6 Explain Aloud Mode — Beta (`ExplainPractice.tsx` + `recorder.ts`)
- Tap-to-record voice capture (up to 30 seconds, with live mic level meter and **Cancel** button) requiring HTTPS or `localhost`.
- Sends the audio clip + target word + reference definitions to Gemini native audio (`gemini-3.5-flash-lite`), which returns:
  - `transcript`
  - `verdict`: `spot_on`, `almost`, or `not_quite`
  - `feedback` (1–2 calm British English sentences)
  - `followUpTip` and `usedInSentence` bonus indicator
- Audio is evaluated in memory and **discarded immediately** (never stored).
- Student can **Try again** or click **Next word**.

### 4.7 Flagging a Word During Practice (All Modes)
- Every practice mode (`Spelling`, `Meaning`, `Cloze Choice`, `Cloze Spelling`, `Synonyms & Antonyms`, `Mixed`, `Explain`) displays a **Flag** icon button in the session top bar.
- Tapping it immediately:
  1. Flags the word on the student's notebook **and** flags the matching entry in the shared Common Word Database so Admin is alerted too.
  2. Skips to the next question without recording any result, progress change, or practice event for that word in the session.
  3. Excludes the flagged word from future practice sessions until edited & saved or unflagged on the **Words** tab.

### 4.8 Session Summary (`SessionSummary.tsx`)
- Summarises cards completed, confident count, and words to revisit, with quick actions for **Practice again**, **Practice tricky words**, or **Back to home**.

---

## 5. Spaced Repetition (`spacedRepetition.ts`)

Each word tracks **Spelling** and **Meaning** independently across 5 Leitner boxes (plus a separate attempt/verdict counter for Explain):

| Box | Mastery Label | Review Interval |
| :---: | :--- | :--- |
| `0` (0 attempts) | **New** | Immediate (0 days) |
| `0` (≥1 attempts) or `1` | **Learning** | 0 days (Box 0) / 1 day (Box 1) |
| `2` | **Familiar** | 3 days |
| `3` | **Mastered** | 7 days |
| `4` | **Mastered** | 18 days |

- **Correct** (or `spot_on` in Explain): `box = min(4, box + 1)`, `streak += 1`.
- **Hinted** (or `almost`): `box = min(1, box)`, `streak = 0` (returns soon without feeling punitive).
- **Incorrect** (or `not_quite`): `box = 0`, `streak = 0`.
- **Session priority ordering**: Overdue cards first → new/unattempted cards → future cards ordered by earliest `nextReviewAt`, breaking ties by lowest box/accuracy.

---

## 6. Words Tab (`WordLibrary.tsx`, `WordEditorDialog.tsx`, `AddByTagDialog.tsx`)

- **Top actions**: **Advanced add** (opens full editor), **Bulk add** (import a tagged word pack from the shared Common Word Database), **Download audio** (pre-warms word-only audio into device IndexedDB for the currently filtered list/tag with live progress & cancel), and **Export** (downloads JSON backup).
- **Quick add a single word**:
  1. Checks for duplicates in the student's notebook.
  2. In Shared Server mode, looks up the word in `common_words` first. If found, opens the **Review & approve** modal pre-filled with the shared entry (0 Gemini calls). The student can approve as-is, edit fields, **Flag for admin attention**, or **Regenerate with Gemini**.
  3. Otherwise, calls Gemini `/api/ai/enrich` to generate ~3 British English definitions, 2 example sentences, 4 confusing distractors, syllables, synonyms, antonyms, and a spelling tip — rejecting gibberish or typos (`422`) with a suggested correction.
  4. Saving a newly created word also contributes it to `common_words` (un-curated) for future reuse.
- **Bulk add by tag**:
  - Lists all tags in `common_words` with counts (`X new / Y total`).
  - Preview shows each word's status (`New`, `Owned · will add tag`, `Already tagged`).
  - Confirming adds missing words and **merges the tag onto already-owned words** without altering their spaced-repetition progress or stats.
- **Search, filters & pagination**:
  - Search matches across word, all definitions, and tags over the **entire** notebook.
  - Filter by **Tag**, by **Progress** (`Spelling: New/Learning/Familiar/Mastered` or `Meaning: New/Learning/Familiar/Mastered`), and by **Flagged (`N`)** whenever flagged words exist.
  - Paginated at **100 words per page** (`Previous` / `Next`) to keep mobile browsers fast.
- **Word cards**: Display word, part of speech, syllables, primary definition, **Flagged** badge (when flagged), Spelling & Meaning mastery badges, tags, and **Say / Edit / Unflag / Delete** actions. Editing and saving a flagged word automatically clears its flag.

---

## 7. Stats Tab (`StatsView.tsx`)

Reused identically for both a student's own **Stats** tab and Admin's **View stats** drill-down:
- Summary tiles: Total words, Spelling mastered, Meaning mastered, Attempts in last 7 days.
- **Daily Goal & 7-Day Study Rhythm** (`StudyRhythmCard.tsx`, also shown compactly on the Practice home screen): tracks today's reviewed cards against the configurable daily goal (default **30 words/day**) alongside a calm 7-day bar chart (*"Practised X of the last 7 days · Y words reviewed"*) with no broken-streak guilt.
- Mastery breakdown table (New / Learning / Familiar / Mastered for Spelling and Meaning).
- Performance by mode (Spelling, Meaning, Explain Aloud).
- **Tricky words** list (top 12 words with attempts > 0 and box ≤ 1, sorted by misses).
- **Recent practice log** (last 25 attempts with mode, outcome, and timestamp).

---

## 8. Admin Console (`AdminDashboard.tsx`, `AdminBulkAddDialog.tsx`)

- **Users tab**:
  - Overview tiles: Registered users, Common DB words, Flagged for attention, New signups left today (`N/3`).
  - Per-user actions: **View stats**, **Preview as user** (read-only), **Reset PIN** (new 5-digit PIN), **Delete**.
- **Common Words tab**:
  - Quick add, single **+ Add common word**, and **Bulk add words** (paste newline/comma list + tag; enriches sequentially with up to 2 automatic retries on transient errors, skips retries on `422` invalid/typo words, merges tag onto existing common words, shows copyable failure list).
  - Filter by search, **All / Flagged**, and tag.
  - **Regenerate audio** (on each Common Word card and inside **Review & fix** for both the word and its example sentences): purges cached audio in Cloudflare R2, generates a fresh Gemini TTS clip using the configured default voice, plays it immediately for verification, and increments `audio_version` so every student device automatically refreshes its local IndexedDB copy.
  - Saving edits resolves any user flag on both `common_words` and linked `user_words`, marks the word **Admin curated**, and automatically propagates updated definitions, sentences, distractors, and tips to all students' notebooks while preserving each student's spaced-repetition progress and personal tags.

---

## 9. Settings & Customisation (`SettingsDialog.tsx`)

- **Look & Practice** (available to all users):
  - Theme: *Warm Paper*, *Crisp Light*, *Evening Dark*
  - On-screen keyboard layout: *QWERTY* or *Alphabetical (A–Z)*
  - Reading speed (`0.70×` – `1.15×`)
  - Default session length (`5`, `8`, `10`, `15`)
  - Daily study goal (`10`, `15`, `20`, `30`, `40`, `50` words/day; default `30`)
  - Toggles: Auto-play word audio, Show blank letter slots, Require retype on mistake, Show synonyms & antonyms on reveal, Introduce brand-new words with a short study card before testing (default on)
  - Voice reader (`gemini-with-fallback` vs `browser-only`) and **Clear cached audio** (device IndexedDB cache)
- **Storage, Sync & Gemini AI** (shown to Admin or when signed out / browser-only):
  - Backend mode (`remote-server` vs `local-browser`), Server/Worker URL + **Test connection**, and Gemini API key & models (local mode).
