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
});
