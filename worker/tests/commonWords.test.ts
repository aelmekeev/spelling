import { afterEach, describe, expect, it } from 'vitest';
import { createWorkerHarness, sampleWordPayload } from './helpers/testEnv.ts';

describe('Worker Common Words & indexed common_word_tags routes', () => {
  const harnesses: Array<ReturnType<typeof createWorkerHarness>> = [];
  const makeHarness = () => {
    const h = createWorkerHarness();
    harnesses.push(h);
    return h;
  };

  afterEach(() => {
    while (harnesses.length > 0) harnesses.pop()?.close();
  });

  it('restricts Common Words CRUD to Admin while syncing common_word_tags on create, update & delete', async () => {
    const h = makeHarness();
    const adminToken = await h.loginAdmin();
    const student = await h.registerUser('maya', '48291');
    const studentToken = student.data.token!;

    // Student cannot list/create/edit/delete common words directly
    expect((await h.json('/api/common-words', { token: studentToken })).status).toBe(403);
    expect(
      (
        await h.json('/api/common-words', {
          method: 'POST',
          token: studentToken,
          body: sampleWordPayload('benevolent'),
        })
      ).status
    ).toBe(403);

    // Admin creates two common words with overlapping tags
    const cw1 = await h.json<{ word: { id: string } }>('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('benevolent', { tags: ['Pack A', 'Core 11+'] }),
    });
    expect(cw1.status).toBe(201);
    const id1 = cw1.data.word.id;

    const cw2 = await h.json<{ word: { id: string } }>('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('meticulous', { tags: ['Pack A'] }),
    });
    expect(cw2.status).toBe(201);

    // Student adds "benevolent" to their notebook -> /api/common-words/tags reflects alreadyInUserList=1
    await h.json('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('benevolent'),
    });

    const tagsRes = await h.json<{
      tags: Array<{ tag: string; totalCount: number; alreadyInUserList: number }>;
    }>('/api/common-words/tags', { token: studentToken });
    expect(tagsRes.status).toBe(200);
    expect(tagsRes.data.tags).toEqual([
      { tag: 'Core 11+', totalCount: 1, alreadyInUserList: 1 },
      { tag: 'Pack A', totalCount: 2, alreadyInUserList: 1 },
    ]);

    // /api/common-words/by-tag queries via common_word_tags case-insensitively
    const byTag = await h.json<{ words: Array<{ word: string }> }>(
      '/api/common-words/by-tag?tag=pack%20a',
      { token: studentToken }
    );
    expect(byTag.status).toBe(200);
    expect(byTag.data.words.map((w) => w.word)).toEqual(['benevolent', 'meticulous']);

    // /api/common-words/lookup finds word case-insensitively
    const lookup = await h.json<{ match: { id: string; word: string } | null }>(
      '/api/common-words/lookup?word=BENEVOLENT',
      { token: studentToken }
    );
    expect(lookup.status).toBe(200);
    expect(lookup.data.match?.id).toBe(id1);

    // Student flags cw1, then Admin updates cw1 tags -> clears flag and re-syncs common_word_tags
    const flagRes = await h.json<{ flagged: boolean }>(`/api/common-words/${id1}/flag`, {
      method: 'POST',
      token: studentToken,
      body: { reason: 'Typo in sentence' },
    });
    expect(flagRes.status).toBe(200);
    expect(flagRes.data.flagged).toBe(true);

    const updated = await h.json<{ word: { flagged: boolean; tags: string[] } }>(
      `/api/common-words/${id1}`,
      {
        method: 'PUT',
        token: adminToken,
        body: sampleWordPayload('benevolent', { tags: ['Pack B'] }),
      }
    );
    expect(updated.status).toBe(200);
    expect(updated.data.word.flagged).toBe(false);
    expect(updated.data.word.tags).toEqual(['Pack B']);

    // Pack A now has 1 word, Pack B has 1, Core 11+ is gone from common_word_tags
    const tagsAfterUpdate = await h.json<{
      tags: Array<{ tag: string; totalCount: number }>;
    }>('/api/common-words/tags', { token: adminToken });
    expect(tagsAfterUpdate.data.tags.map((t) => [t.tag, t.totalCount])).toEqual([
      ['Pack A', 1],
      ['Pack B', 1],
    ]);

    // Deleting cw1 cleans up its common_word_tags rows too
    const del = await h.json<{ deleted: boolean }>(`/api/common-words/${id1}`, {
      method: 'DELETE',
      token: adminToken,
    });
    expect(del.status).toBe(200);
    expect(del.data.deleted).toBe(true);

    const tagsAfterDelete = await h.json<{
      tags: Array<{ tag: string; totalCount: number }>;
    }>('/api/common-words/tags', { token: adminToken });
    expect(tagsAfterDelete.data.tags.map((t) => [t.tag, t.totalCount])).toEqual([['Pack A', 1]]);
  });

  it('rejects duplicate common words on create and rename with 409', async () => {
    const h = makeHarness();
    const adminToken = await h.loginAdmin();

    const cw1 = await h.json<{ word: { id: string } }>('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('benevolent'),
    });
    expect(cw1.status).toBe(201);

    const dup = await h.json<{ error: string }>('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('BENEVOLENT'),
    });
    expect(dup.status).toBe(409);

    const cw2 = await h.json<{ word: { id: string } }>('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('resilient'),
    });
    expect(cw2.status).toBe(201);

    const renameConflict = await h.json<{ error: string }>(`/api/common-words/${cw2.data.word.id}`, {
      method: 'PUT',
      token: adminToken,
      body: sampleWordPayload('benevolent'),
    });
    expect(renameConflict.status).toBe(409);
  });

  it('automatically syncs Admin common word edits to all matching student user_words while preserving progress & tags', async () => {
    const h = makeHarness();
    const adminToken = await h.loginAdmin();
    const maya = await h.registerUser('maya', '11111');
    const liam = await h.registerUser('liam', '22222');
    const mayaToken = maya.data.token!;
    const liamToken = liam.data.token!;

    // Admin creates a common word
    const cw = await h.json<{ word: { id: string } }>('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('benevolent', {
        definition: 'Old rough definition.',
        definitions: ['Old rough definition.'],
        tags: ['Pack A'],
      }),
    });
    const commonId = cw.data.word.id;

    // Maya adds it linked to commonId with custom tags + earns Box 2 progress + flags it
    const mayaWord = await h.json<{ word: { id: string } }>('/api/words', {
      method: 'POST',
      token: mayaToken,
      body: {
        ...sampleWordPayload('benevolent', {
          definition: 'Old rough definition.',
          definitions: ['Old rough definition.'],
          tags: ['Maya Personal Tag'],
        }),
        commonWordId: commonId,
      },
    });
    const mayaWordId = mayaWord.data.word.id;
    await h.json(`/api/words/${mayaWordId}/progress`, {
      method: 'PATCH',
      token: mayaToken,
      body: { event: { mode: 'spelling', outcome: 'correct' } },
    });
    await h.json(`/api/words/${mayaWordId}/progress`, {
      method: 'PATCH',
      token: mayaToken,
      body: { event: { mode: 'spelling', outcome: 'correct' } },
    });
    await h.json(`/api/words/${mayaWordId}/flag`, {
      method: 'POST',
      token: mayaToken,
      body: { mode: 'meaning', reason: 'Needs better definitions' },
    });

    // Liam has an UNLINKED (common_word_id IS NULL) copy of the same word with his own tag
    const now = '2026-12-12T00:00:00.000Z';
    h.rawDb
      .prepare(
        `INSERT INTO user_words (
          id, user_id, common_word_id, word, part_of_speech, definition, definitions_json,
          tags_json, progress_json, created_at, updated_at
        ) VALUES (?, ?, NULL, 'benevolent', 'adjective', 'Stale local def', '["Stale local def"]', '["Liam Tag"]', ?, ?, ?)`
      )
      .run(
        'w_liam_unlinked',
        liam.data.user!.id,
        JSON.stringify({
          spelling: { box: 1, streak: 1, attempts: 1, correct: 1, nextReviewAt: now },
          meaning: { box: 0, streak: 0, attempts: 0, correct: 0, nextReviewAt: now },
          explain: { attempts: 0 },
        }),
        now,
        now
      );

    // Admin fixes definitions, sentences, distractors, spellingTip on common_words
    const updatedCw = await h.json<{ word: { id: string }; syncedUserWordsCount: number }>(
      `/api/common-words/${commonId}`,
      {
        method: 'PUT',
        token: adminToken,
        body: sampleWordPayload('benevolent', {
          definition: 'Kind and generous towards others.',
          definitions: [
            'Kind and generous towards others.',
            'Showing goodwill and care.',
            'Warm-hearted and helpful.',
          ],
          exampleSentences: ['The benevolent neighbour shared apples with everyone.'],
          spellingTip: 'ben-ev-o-lent',
          tags: ['Pack A', 'Core 11+'],
        }),
      }
    );
    expect(updatedCw.status).toBe(200);
    expect(updatedCw.data.syncedUserWordsCount).toBe(2);

    // Maya's word synced automatically: new definitions/sentence/tip, flag cleared, progress & personal tags preserved!
    const mayaList = await h.json<{
      words: Array<{
        id: string;
        definition: string;
        definitions: string[];
        exampleSentences: string[];
        spellingTip: string;
        tags: string[];
        flagged: boolean;
        progress: { spelling: { box: number; attempts: number } };
      }>;
    }>('/api/words', { token: mayaToken });
    expect(mayaList.data.words[0]).toMatchObject({
      id: mayaWordId,
      definition: 'Kind and generous towards others.',
      definitions: [
        'Kind and generous towards others.',
        'Showing goodwill and care.',
        'Warm-hearted and helpful.',
      ],
      exampleSentences: ['The benevolent neighbour shared apples with everyone.'],
      spellingTip: 'ben-ev-o-lent',
      tags: ['Maya Personal Tag'],
      flagged: false,
    });
    expect(mayaList.data.words[0].progress.spelling).toMatchObject({ box: 2, attempts: 2 });

    // Liam's previously unlinked word was also linked and synced while keeping his tag & progress
    const liamList = await h.json<{
      words: Array<{
        id: string;
        commonWordId: string;
        definition: string;
        tags: string[];
        progress: { spelling: { box: number } };
      }>;
    }>('/api/words', { token: liamToken });
    expect(liamList.data.words[0]).toMatchObject({
      id: 'w_liam_unlinked',
      commonWordId: commonId,
      definition: 'Kind and generous towards others.',
      tags: ['Liam Tag'],
    });
    expect(liamList.data.words[0].progress.spelling.box).toBe(1);
  });

  it('avoids unique constraint errors when Admin renames a common word that a student already owns separately', async () => {
    const h = makeHarness();
    const adminToken = await h.loginAdmin();
    const student = await h.registerUser('maya', '11111');
    const studentToken = student.data.token!;

    const cwTypo = await h.json<{ word: { id: string } }>('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('acomodate'),
    });
    const typoId = cwTypo.data.word.id;

    // Student owns BOTH "acomodate" (linked to typoId) AND "accommodate" (separately)
    await h.json('/api/words', {
      method: 'POST',
      token: studentToken,
      body: { ...sampleWordPayload('acomodate'), commonWordId: typoId },
    });
    await h.json('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('accommodate'),
    });
    // Remove auto-created common_word for "accommodate" so Admin can rename typoId -> "accommodate"
    h.rawDb.prepare("DELETE FROM common_words WHERE word_lower = 'accommodate'").run();

    const renamed = await h.json<{ word: { word: string } }>(`/api/common-words/${typoId}`, {
      method: 'PUT',
      token: adminToken,
      body: sampleWordPayload('accommodate', { definition: 'To make room for someone.' }),
    });
    expect(renamed.status).toBe(200);
    expect(renamed.data.word.word).toBe('accommodate');
  });
});
