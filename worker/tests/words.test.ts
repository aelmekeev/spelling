import { afterEach, describe, expect, it } from 'vitest';
import { defaultWordProgress } from '../../shared/validation.ts';
import { createWorkerHarness, sampleWordPayload } from './helpers/testEnv.ts';

describe('Worker student words, IDOR isolation, flagging, stats & bulk-from-tag routes', () => {
  const harnesses: Array<ReturnType<typeof createWorkerHarness>> = [];
  const makeHarness = () => {
    const h = createWorkerHarness();
    harnesses.push(h);
    return h;
  };

  afterEach(() => {
    while (harnesses.length > 0) harnesses.pop()?.close();
  });

  it('strictly isolates student word notebooks against cross-user IDOR reads, edits, flags, progress & deletes', async () => {
    const h = makeHarness();
    const alice = await h.registerUser('alice', '11111');
    const bob = await h.registerUser('bob', '22222');
    const aliceToken = alice.data.token!;
    const bobToken = bob.data.token!;

    // Alice adds a word
    const created = await h.json<{ word: { id: string; word: string } }>('/api/words', {
      method: 'POST',
      token: aliceToken,
      body: sampleWordPayload('benevolent'),
    });
    expect(created.status).toBe(201);
    const aliceWordId = created.data.word.id;

    // Bob's list must be empty
    const bobList = await h.json<{ words: unknown[] }>('/api/words', { token: bobToken });
    expect(bobList.status).toBe(200);
    expect(bobList.data.words).toEqual([]);

    // Bob cannot edit, progress-update, flag, or unflag Alice's word
    const bobPut = await h.json(`/api/words/${aliceWordId}`, {
      method: 'PUT',
      token: bobToken,
      body: sampleWordPayload('hijacked'),
    });
    expect(bobPut.status).toBe(404);

    const bobProgress = await h.json(`/api/words/${aliceWordId}/progress`, {
      method: 'PATCH',
      token: bobToken,
      body: { progress: defaultWordProgress() },
    });
    expect(bobProgress.status).toBe(404);

    const bobFlag = await h.json(`/api/words/${aliceWordId}/flag`, {
      method: 'POST',
      token: bobToken,
      body: { mode: 'spelling', reason: 'idor attempt' },
    });
    expect(bobFlag.status).toBe(404);

    const bobUnflag = await h.json(`/api/words/${aliceWordId}/unflag`, {
      method: 'POST',
      token: bobToken,
      body: {},
    });
    expect(bobUnflag.status).toBe(404);

    // Bob attempting DELETE on Alice's word must NOT delete Alice's row
    await h.json(`/api/words/${aliceWordId}`, { method: 'DELETE', token: bobToken });

    const aliceList = await h.json<{ words: Array<{ id: string; word: string; flagged: boolean }> }>(
      '/api/words',
      { token: aliceToken }
    );
    expect(aliceList.data.words.length).toBe(1);
    expect(aliceList.data.words[0].word).toBe('benevolent');
    expect(aliceList.data.words[0].flagged).toBe(false);
  });

  it('merges tags onto already-owned words during bulk-from-tag without disturbing progress or stats', async () => {
    const h = makeHarness();
    const adminToken = await h.loginAdmin();
    const student = await h.registerUser('maya', '48291');
    const studentToken = student.data.token!;

    // Admin adds 3 common words tagged "Mock Pack"
    for (const w of ['benevolent', 'meticulous', 'ephemeral']) {
      const res = await h.json('/api/common-words', {
        method: 'POST',
        token: adminToken,
        body: sampleWordPayload(w, { tags: ['Mock Pack'] }),
      });
      expect(res.status).toBe(201);
    }

    // Student already owns "benevolent" with a different tag AND mastered spelling progress
    const ownedRes = await h.json<{ word: { id: string } }>('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('benevolent', { tags: ['My Own Tag'] }),
    });
    expect(ownedRes.status).toBe(201);
    const ownedId = ownedRes.data.word.id;

    // Advance "benevolent" to box 3 via 3 authoritative spelling events
    let latestSpellingProgress = defaultWordProgress().spelling;
    for (let i = 0; i < 3; i++) {
      const patchRes = await h.json<{
        word: { progress: { spelling: typeof latestSpellingProgress } };
      }>(`/api/words/${ownedId}/progress`, {
        method: 'PATCH',
        token: studentToken,
        body: { event: { mode: 'spelling', outcome: 'correct' } },
      });
      expect(patchRes.status).toBe(200);
      latestSpellingProgress = patchRes.data.word.progress.spelling;
    }
    expect(latestSpellingProgress.box).toBe(3);

    // Student already owns "ephemeral" WITH the "Mock Pack" tag -> should be skipped
    await h.json('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('ephemeral', { tags: ['Mock Pack'] }),
    });

    // Bulk add "Mock Pack"
    const bulk = await h.json<{
      addedCount: number;
      taggedExistingCount: number;
      skippedCount: number;
      words: Array<{ word: string }>;
      updatedWords: Array<{ word: string; tags: string[] }>;
    }>('/api/words/bulk-from-tag', {
      method: 'POST',
      token: studentToken,
      body: { tag: 'Mock Pack' },
    });

    expect(bulk.status).toBe(201);
    expect(bulk.data.addedCount).toBe(1); // meticulous
    expect(bulk.data.words.map((w) => w.word)).toEqual(['meticulous']);
    expect(bulk.data.taggedExistingCount).toBe(1); // benevolent got tagged
    expect(bulk.data.updatedWords[0].word).toBe('benevolent');
    expect(bulk.data.updatedWords[0].tags).toEqual(['My Own Tag', 'Mock Pack']);
    expect(bulk.data.skippedCount).toBe(1); // ephemeral already had the tag

    // Verify "benevolent" kept its exact spelling progress and practice_events count remained 3
    const wordsAfter = await h.json<{
      words: Array<{
        id: string;
        word: string;
        tags: string[];
        progress: { spelling: typeof latestSpellingProgress };
      }>;
    }>('/api/words', { token: studentToken });
    const ben = wordsAfter.data.words.find((w) => w.word === 'benevolent')!;
    expect(ben.tags).toEqual(['My Own Tag', 'Mock Pack']);
    expect(ben.progress.spelling).toEqual(latestSpellingProgress);

    const stats = await h.json<{
      stats: {
        totalWords: number;
        mastery: { spelling: { mastered: number } };
        byMode: { spelling: { attempts: number; confident: number } };
      };
    }>('/api/stats', { token: studentToken });
    expect(stats.status).toBe(200);
    expect(stats.data.stats.totalWords).toBe(3);
    expect(stats.data.stats.mastery.spelling.mastered).toBe(1);
    expect(stats.data.stats.byMode.spelling.attempts).toBe(3);
    expect(stats.data.stats.byMode.spelling.confident).toBe(3);
  });

  it('flags both user_words and linked common_words on practice flag, and clears flag on unflag or edit', async () => {
    const h = makeHarness();
    const adminToken = await h.loginAdmin();
    const student = await h.registerUser('maya', '48291');
    const studentToken = student.data.token!;

    const cw = await h.json<{ word: { id: string } }>('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('terrify', { tags: ['Pack A'] }),
    });
    const commonId = cw.data.word.id;

    const uw = await h.json<{ word: { id: string; commonWordId: string } }>('/api/words', {
      method: 'POST',
      token: studentToken,
      body: { ...sampleWordPayload('terrify'), commonWordId: commonId },
    });
    const wordId = uw.data.word.id;

    // Flag during spelling practice
    const flagged = await h.json<{ word: { flagged: boolean }; commonFlagged: boolean }>(
      `/api/words/${wordId}/flag`,
      {
        method: 'POST',
        token: studentToken,
        body: { mode: 'spelling', reason: 'Audio says terrifying' },
      }
    );
    expect(flagged.status).toBe(200);
    expect(flagged.data.word.flagged).toBe(true);
    expect(flagged.data.commonFlagged).toBe(true);

    // Admin sees the common word flagged
    const adminCw = await h.json<{
      words: Array<{ id: string; flagged: boolean; flagReason: string; flaggedBy: string }>;
    }>('/api/common-words', { token: adminToken });
    expect(adminCw.data.words[0]).toMatchObject({
      id: commonId,
      flagged: true,
      flagReason: 'Audio says terrifying',
      flaggedBy: 'maya',
    });

    // Student unflags their own word
    const unflagged = await h.json<{ word: { flagged: boolean } }>(`/api/words/${wordId}/unflag`, {
      method: 'POST',
      token: studentToken,
      body: {},
    });
    expect(unflagged.status).toBe(200);
    expect(unflagged.data.word.flagged).toBe(false);

    // Re-flag and verify editing clears the flag automatically
    await h.json(`/api/words/${wordId}/flag`, {
      method: 'POST',
      token: studentToken,
      body: { mode: 'meaning' },
    });
    const edited = await h.json<{ word: { flagged: boolean; definition: string } }>(
      `/api/words/${wordId}`,
      {
        method: 'PUT',
        token: studentToken,
        body: sampleWordPayload('terrify', { definition: 'To frighten very badly.' }),
      }
    );
    expect(edited.status).toBe(200);
    expect(edited.data.word.flagged).toBe(false);
    expect(edited.data.word.definition).toBe('To frighten very badly.');
  });

  it('rejects duplicate per-user words (409) and enforces LIMITS.maxWordsTotal (400) on single and bulk writes', async () => {
    const h = makeHarness();
    const adminToken = await h.loginAdmin();
    const student = await h.registerUser('maya', '48291');
    const studentToken = student.data.token!;
    const userId = student.data.user!.id;

    // Duplicate word for the same student is rejected with 409
    const w1 = await h.json<{ word: { id: string } }>('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('benevolent'),
    });
    expect(w1.status).toBe(201);

    const dup = await h.json<{ error: string }>('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('BENEVOLENT'),
    });
    expect(dup.status).toBe(409);

    const w2 = await h.json<{ word: { id: string } }>('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('resilient'),
    });
    expect(w2.status).toBe(201);

    // Renaming w2 to an existing word in the same notebook returns 409
    const renameDup = await h.json<{ error: string }>(`/api/words/${w2.data.word.id}`, {
      method: 'PUT',
      token: studentToken,
      body: sampleWordPayload('benevolent'),
    });
    expect(renameDup.status).toBe(409);

    // Seed up to 1,999 words total directly in SQLite to test maxWordsTotal (2,000) boundary fast
    const now = '2026-12-12T00:00:00.000Z';
    const progJson = JSON.stringify(defaultWordProgress(now));
    h.rawDb.exec('BEGIN');
    const stmt = h.rawDb.prepare(
      `INSERT INTO user_words (id, user_id, word, part_of_speech, progress_json, created_at, updated_at)
       VALUES (?, ?, ?, 'noun', ?, ?, ?)`
    );
    for (let i = 0; i < 1997; i++) {
      stmt.run(`w_seed_${i}`, userId, `seedword${i}`, progJson, now, now);
    }
    h.rawDb.exec('COMMIT');

    // Admin adds 2 common words in "Overflow Pack" -> bulk-from-tag (2 words > 1 slot left) must fail with 400
    await h.json('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('ephemeral', { tags: ['Overflow Pack'] }),
    });
    await h.json('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('meticulous', { tags: ['Overflow Pack'] }),
    });

    const bulkTooMany = await h.json<{ error: string }>('/api/words/bulk-from-tag', {
      method: 'POST',
      token: studentToken,
      body: { tag: 'Overflow Pack' },
    });
    expect(bulkTooMany.status).toBe(400);
    expect(bulkTooMany.data.error).toContain('2000');

    // Adding the 2,000th word succeeds
    const word2000 = await h.json('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('ephemeral'),
    });
    expect(word2000.status).toBe(201);

    // Adding the 2,001st word is blocked with 400
    const word2001 = await h.json<{ error: string }>('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('meticulous'),
    });
    expect(word2001.status).toBe(400);
    expect(word2001.data.error).toContain('2000');
  });

  it('computes Leitner progress authoritatively on the server from (mode, outcome) ignoring stale client progress', async () => {
    const h = makeHarness();
    const student = await h.registerUser('maya', '48291');
    const token = student.data.token!;

    const created = await h.json<{ word: { id: string } }>('/api/words', {
      method: 'POST',
      token,
      body: sampleWordPayload('resilient'),
    });
    const wordId = created.data.word.id;

    // Device A answers correctly -> server moves box 0 -> 1, attempts 0 -> 1
    const first = await h.json<{
      word: { progress: { spelling: { box: number; attempts: number; streak: number } } };
    }>(`/api/words/${wordId}/progress`, {
      method: 'PATCH',
      token,
      body: { event: { mode: 'spelling', outcome: 'correct' } },
    });
    expect(first.status).toBe(200);
    expect(first.data.word.progress.spelling).toMatchObject({ box: 1, attempts: 1, streak: 1 });

    // Device B (stale, still thinking box=0) sends a stale progress object + correct event
    const staleClientProgress = defaultWordProgress();
    const second = await h.json<{
      word: { progress: { spelling: { box: number; attempts: number; streak: number } } };
    }>(`/api/words/${wordId}/progress`, {
      method: 'PATCH',
      token,
      body: {
        progress: staleClientProgress,
        event: { mode: 'spelling', outcome: 'correct' },
      },
    });
    expect(second.status).toBe(200);
    // Server advances authoritative DB state from box 1 -> 2, attempts 1 -> 2
    expect(second.data.word.progress.spelling).toMatchObject({ box: 2, attempts: 2, streak: 2 });
  });

  it('handles cloze_choice (Box 2 meaning cap) and cloze_spelling (dual uncapped mastery) server-side and rolls into stats', async () => {
    const h = makeHarness();
    const student = await h.registerUser('maya', '48291');
    const token = student.data.token!;

    const w1 = await h.json<{ word: { id: string } }>('/api/words', {
      method: 'POST',
      token,
      body: sampleWordPayload('benevolent'),
    });
    const id1 = w1.data.word.id;

    // 2x cloze_choice + 2x synonym_antonym correct -> meaning caps at Box 2 (Familiar), never reaches Box 3
    let box = 0;
    for (const mode of ['cloze_choice', 'synonym_antonym', 'cloze_choice', 'synonym_antonym']) {
      const res = await h.json<{ word: { progress: { meaning: { box: number } } } }>(
        `/api/words/${id1}/progress`,
        {
          method: 'PATCH',
          token,
          body: { event: { mode, outcome: 'correct' } },
        }
      );
      expect(res.status).toBe(200);
      box = res.data.word.progress.meaning.box;
    }
    expect(box).toBe(2);

    // 1x cloze_spelling correct -> advances spelling (0 -> 1) AND promotes meaning past cap (2 -> 3)
    const clozeSpell = await h.json<{
      word: { progress: { spelling: { box: number }; meaning: { box: number } } };
    }>(`/api/words/${id1}/progress`, {
      method: 'PATCH',
      token,
      body: { event: { mode: 'cloze_spelling', outcome: 'correct' } },
    });
    expect(clozeSpell.status).toBe(200);
    expect(clozeSpell.data.word.progress.spelling.box).toBe(1);
    expect(clozeSpell.data.word.progress.meaning.box).toBe(3);

    // /api/stats rolls cloze_choice & synonym_antonym into byMode.meaning, cloze_spelling into byMode.spelling, and returns 7-day dailyActivity
    const stats = await h.json<{
      stats: {
        dailyActivity: Array<{ date: string; count: number }>;
        byMode: {
          spelling: { attempts: number; confident: number };
          meaning: { attempts: number; confident: number };
        };
      };
    }>('/api/stats', { token });
    expect(stats.status).toBe(200);
    expect(stats.data.stats.byMode.meaning).toMatchObject({ attempts: 4, confident: 4 });
    expect(stats.data.stats.byMode.spelling).toMatchObject({ attempts: 1, confident: 1 });
    expect(stats.data.stats.dailyActivity.length).toBe(7);
    expect(stats.data.stats.dailyActivity[6]?.count).toBe(5);
  });
});
