# Wordbook 11+ — Future Feature Ideas

A curated set of feature ideas tailored specifically to **Wordbook 11+** — keeping its core philosophy intact: **calm, distraction-free British English 11+ study**, high learning efficacy, and low operational cost.

Ideas are grouped by theme and annotated with rough **Impact** and **Effort** estimates.

---

## 1. High-Value 11+ Exam Practice Modes

The UK 11+ (GL Assessment & CEM) heavily tests vocabulary *in context* and word relationships, not just isolated spelling/definitions.

### 1.1 Homophones & Confusable Pairs Practice *(High Impact · Medium Effort)*
- **What**: 11+ exams love near-miss pairs (*eminent / imminent*, *affect / effect*, *stationary / stationery*, *compliment / complement*, *principal / principle*, *practise / practice*).
- Allow linking two words as a `confusedWith` pair so Spelling mode plays the distinguishing sentence automatically, and Meaning/Cloze mode deliberately pits the two confusables against each other.

### 1.2 Timed "Mini-Paper" Check-In *(Medium Impact · Medium Effort)*
- **What**: An optional, calm 5-minute / 15-word mixed exam simulation (no immediate hints, results reviewed together at the end) so students build calm pacing before real 11+ papers — strictly opt-in so everyday practice stays unhurried.

---

## 2. Smarter Learning & Spaced Repetition

### 2.1 Confusion / Mistake Memory (Adaptive Distractors) *(High Impact · Small Effort)*
- **What**: Track *which* wrong spelling patterns or wrong meaning choices a student picks most often (e.g. consistently dropping a double `c` in *accommodate* or confusing *intrepid* with *timid*).
- Surface a short note in the Admin/Student Stats view (*"Common spelling traps: double letters, -ible/-able"*), and re-introduce previously missed distractors in later Meaning sessions until conquered.

### 2.2 Word Families & Roots / Prefixes / Suffixes *(Medium Impact · Medium Effort)*
- **What**: Add an optional `wordRoot` / `morphology` note (e.g., *bene-* = good + *-volent* = wishing) generated alongside enrichment. Helps 10-year-olds decode *unseen* 11+ words on exam day.

---

## 3. Words Management & Content Workflows

### 3.1 Book / Reading Companion Capture ("Quick Capture Queue") *(High Impact · Medium Effort)*
- **What**: When reading a novel, kids/parents often encounter 5–10 unfamiliar words in a chapter. Add a lightweight **"Add list of words"** box for students too (not just Admin), or a quick "capture word + book title tag" flow that checks `common_words` first and enriches missing words cleanly.

### 3.2 Personal Notes / Mnemonics & Custom Sentences *(Medium Impact · Small Effort)*
- **What**: Let students add a personal memory hook (*"My tip: two c's and two m's in accommodate — big enough for two couples!"*) that displays during review feedback and survives any future shared-dictionary updates.

### 3.3 Print-Friendly Study Sheet / Flashcard Export *(Medium Impact · Small Effort)*
- **What**: A clean `@media print` view from the Words tab (respecting the current Tag or Progress filter, e.g., *All "Learning" words in Week 6*) that prints a neat two-column paper worksheet or foldable Look-Cover-Write-Check sheet for screen-free revision.

### 3.4 Bulk Tag Management & Multi-Select in Words Tab *(Low–Medium Impact · Small Effort)*
- **What**: Allow selecting multiple words (or all filtered words) to add/remove a tag or reset progress in one action.

---

## 4. Parent & Admin Tooling

### 4.1 Weekly Parent Digest View *(High Impact · Medium Effort)*
- **What**: In Admin → Student Stats, add a focused **"This Week's Snapshot"** card showing:
  - Words newly mastered this week
  - Top 5 stubborn words to discuss at the dinner table (with their meanings and spelling tips right there)
  - Practice consistency across the last 4 weeks (compact heatmap / bar chart)

### 4.2 Admin Assign / Push Word Pack to a Student *(Medium Impact · Small Effort)*
- **What**: Instead of asking the student to open Words → Bulk add and pick a tag, allow Admin to push a tagged pack directly from Admin → Users → *Assign tag pack* (reusing the exact same non-destructive tag-merge logic).

### 4.3 Common Word Quality Audit Tools *(Medium Impact · Small Effort)*
- **What**: Filters in Admin → Common Words to spot gaps automatically:
  - Words with fewer than 3 distractors
  - Untagged words

---

## 5. Offline PWA, Performance & Ergonomics

### 5.1 True Offline Support via Service Worker *(High Impact · Medium Effort)*
- **What**: Add a lightweight Vite PWA service worker (`vite-plugin-pwa` or custom cache-first asset SW) + an offline write queue for `PATCH /api/words/:id/progress`.
- **Why**: Enables practicing on an iPad in the car, train, or on a flight using cached app assets, cached word lists, and cached IndexedDB audio — syncing progress automatically when back online.

### 5.2 Keyboard & Tablet Ergonomics Polish *(Medium Impact · Small Effort)*
- **What**:
  - Subtle haptic/visual key press feedback and optional soft key-click sound toggle.
  - Landscape iPad split layout (prompt & letter tiles comfortably sized above a slightly wider keyboard).
  - Swipe or physical keyboard shortcuts for "Say word" (`Space` or `Tab`) when using an iPad keyboard folio.

---

## 6. Suggested Next 3 Picks (Best Value-to-Effort)

If choosing just three features to build next:
1. **Confusion / Mistake Memory & Weekly Parent Digest** — turns existing practice history into targeted review traps and a calm weekly summary for parents.
2. **Homophones & Confusable Pairs Practice** — links tricky 11+ pairs (*eminent/imminent*, *stationary/stationery*) so Spelling and Meaning/Cloze target them deliberately.
3. **True Offline PWA (Service Worker + Offline Progress Queue)** — pairs with the existing IndexedDB word audio cache so iPad practice works seamlessly on flights, trains, or patchy Wi-Fi.
