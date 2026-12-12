import { afterEach, describe, expect, it } from 'vitest';
import { defaultWordProgress } from '../../shared/validation.ts';
import { createWorkerHarness, sampleWordPayload } from './helpers/testEnv.ts';

describe('Worker Admin routes, PIN reset token revocation & Read-Only Preview zero-write guarantees', () => {
  const harnesses: Array<ReturnType<typeof createWorkerHarness>> = [];
  const makeHarness = () => {
    const h = createWorkerHarness();
    harnesses.push(h);
    return h;
  };

  afterEach(() => {
    while (harnesses.length > 0) harnesses.pop()?.close();
  });

  it('forbids non-admin students from accessing /api/admin/* endpoints', async () => {
    const h = makeHarness();
    const student = await h.registerUser('maya', '48291');
    const token = student.data.token!;

    expect((await h.json('/api/admin/users', { token })).status).toBe(403);
    expect(
      (
        await h.json('/api/admin/preview', {
          method: 'POST',
          token,
          body: { userId: student.data.user!.id },
        })
      ).status
    ).toBe(403);
  });

  it('immediately revokes all prior student tokens when Admin resets their PIN', async () => {
    const h = makeHarness();
    const adminToken = await h.loginAdmin();
    const student = await h.registerUser('maya', '11111');
    const oldToken = student.data.token!;
    const userId = student.data.user!.id;

    // Prior token works before PIN reset
    expect((await h.json('/api/auth/me', { token: oldToken })).status).toBe(200);

    // Admin resets PIN -> increments token_version
    const reset = await h.json<{ reset: boolean }>(`/api/admin/users/${userId}/reset-pin`, {
      method: 'POST',
      token: adminToken,
      body: { pin: '55555' },
    });
    expect(reset.status).toBe(200);
    expect(reset.data.reset).toBe(true);

    // Old token is immediately rejected with 401
    expect((await h.json('/api/auth/me', { token: oldToken })).status).toBe(401);
    expect((await h.json('/api/words', { token: oldToken })).status).toBe(401);

    // Old PIN fails, new PIN succeeds with a working token
    expect((await h.login('maya', '11111')).status).toBe(401);
    const freshLogin = await h.login('maya', '55555');
    expect(freshLogin.status).toBe(200);
    expect((await h.json('/api/auth/me', { token: freshLogin.data.token })).status).toBe(200);
  });

  it('enforces zero D1 mutations during Read-Only Admin Preview across all write routes', async () => {
    const h = makeHarness();
    const adminToken = await h.loginAdmin();
    const student = await h.registerUser('maya', '48291');
    const studentToken = student.data.token!;
    const studentId = student.data.user!.id;

    // Seed 1 common word + 1 student word
    const cw = await h.json<{ word: { id: string } }>('/api/common-words', {
      method: 'POST',
      token: adminToken,
      body: sampleWordPayload('meticulous', { tags: ['Pack 1'] }),
    });
    const commonId = cw.data.word.id;

    const uw = await h.json<{ word: { id: string } }>('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('benevolent', { tags: ['Original'] }),
    });
    const wordId = uw.data.word.id;

    // Snapshot raw D1 tables before entering Admin Preview
    const snapshotTables = () => ({
      userWords: h.rawDb.prepare('SELECT * FROM user_words ORDER BY id').all(),
      commonWords: h.rawDb.prepare('SELECT * FROM common_words ORDER BY id').all(),
      practiceEvents: h.rawDb.prepare('SELECT * FROM practice_events ORDER BY id').all(),
    });
    const before = snapshotTables();

    // Start Read-Only Preview session
    const preview = await h.json<{
      token: string;
      user: { id: string; role: string; readOnly: boolean };
    }>('/api/admin/preview', {
      method: 'POST',
      token: adminToken,
      body: { userId: studentId },
    });
    expect(preview.status).toBe(200);
    expect(preview.data.user.role).toBe('admin_preview');
    expect(preview.data.user.readOnly).toBe(true);
    const previewToken = preview.data.token;

    // Attempt every write route using the read-only preview token
    const postWord = await h.json<{ previewOnly: boolean; saved: boolean }>('/api/words', {
      method: 'POST',
      token: previewToken,
      body: sampleWordPayload('ephemeral'),
    });
    expect(postWord.status).toBe(200);
    expect(postWord.data.previewOnly).toBe(true);
    expect(postWord.data.saved).toBe(false);

    const putWord = await h.json<{ previewOnly: boolean; saved: boolean }>(`/api/words/${wordId}`, {
      method: 'PUT',
      token: previewToken,
      body: sampleWordPayload('benevolent', { definition: 'Modified in preview' }),
    });
    expect(putWord.status).toBe(200);
    expect(putWord.data.previewOnly).toBe(true);

    const patchProg = await h.json<{ previewOnly: boolean; saved: boolean }>(
      `/api/words/${wordId}/progress`,
      {
        method: 'PATCH',
        token: previewToken,
        body: {
          progress: defaultWordProgress(),
          event: { mode: 'spelling', outcome: 'correct' },
        },
      }
    );
    expect(patchProg.status).toBe(200);
    expect(patchProg.data.previewOnly).toBe(true);

    const flagWord = await h.json<{ previewOnly: boolean; saved: boolean }>(
      `/api/words/${wordId}/flag`,
      {
        method: 'POST',
        token: previewToken,
        body: { mode: 'spelling', reason: 'preview flag' },
      }
    );
    expect(flagWord.status).toBe(200);
    expect(flagWord.data.previewOnly).toBe(true);

    const unflagWord = await h.json<{ previewOnly: boolean; saved: boolean }>(
      `/api/words/${wordId}/unflag`,
      {
        method: 'POST',
        token: previewToken,
        body: {},
      }
    );
    expect(unflagWord.status).toBe(200);
    expect(unflagWord.data.previewOnly).toBe(true);

    const bulkTag = await h.json<{ previewOnly: boolean; saved: boolean }>(
      '/api/words/bulk-from-tag',
      {
        method: 'POST',
        token: previewToken,
        body: { tag: 'Pack 1' },
      }
    );
    expect(bulkTag.status).toBe(200);
    expect(bulkTag.data.previewOnly).toBe(true);

    const delWord = await h.json<{ previewOnly: boolean; saved: boolean; deleted: boolean }>(
      `/api/words/${wordId}`,
      {
        method: 'DELETE',
        token: previewToken,
      }
    );
    expect(delWord.status).toBe(200);
    expect(delWord.data.previewOnly).toBe(true);
    expect(delWord.data.deleted).toBe(false);

    const flagCommon = await h.json<{ previewOnly: boolean; saved: boolean }>(
      `/api/common-words/${commonId}/flag`,
      {
        method: 'POST',
        token: previewToken,
        body: { reason: 'preview common flag' },
      }
    );
    expect(flagCommon.status).toBe(200);
    expect(flagCommon.data.previewOnly).toBe(true);

    // Assert every single D1 row is completely untouched
    expect(snapshotTables()).toEqual(before);
  });

  it('lists users with progress summary, inspects student stats, and cascades deletion', async () => {
    const h = makeHarness();
    const adminToken = await h.loginAdmin();
    const student = await h.registerUser('maya', '48291');
    const studentToken = student.data.token!;
    const studentId = student.data.user!.id;
    const secondStudent = await h.registerUser('liam', '12345');

    const uw = await h.json<{ word: { id: string } }>('/api/words', {
      method: 'POST',
      token: studentToken,
      body: sampleWordPayload('resilient'),
    });
    const prog = defaultWordProgress();
    prog.spelling = {
      box: 3,
      streak: 3,
      attempts: 3,
      correct: 3,
      nextReviewAt: '2026-12-20T00:00:00.000Z',
    };
    prog.meaning = {
      box: 3,
      streak: 3,
      attempts: 3,
      correct: 3,
      nextReviewAt: '2026-12-20T00:00:00.000Z',
    };
    await h.json(`/api/words/${uw.data.word.id}/progress`, {
      method: 'PATCH',
      token: studentToken,
      body: { progress: prog, event: { mode: 'spelling', outcome: 'correct' } },
    });

    const users = await h.json<{
      users: Array<{
        id: string;
        username: string;
        wordCount: number;
        spellingMastered: number;
        meaningMastered: number;
        attempts7d: number;
      }>;
    }>('/api/admin/users', { token: adminToken });
    expect(users.status).toBe(200);
    const mayaSummary = users.data.users.find((u) => u.id === studentId);
    const liamSummary = users.data.users.find((u) => u.id === secondStudent.data.user!.id);
    expect(mayaSummary).toMatchObject({
      id: studentId,
      username: 'maya',
      wordCount: 1,
      spellingMastered: 1,
      meaningMastered: 1,
      attempts7d: 1,
    });
    expect(liamSummary).toMatchObject({
      username: 'liam',
      wordCount: 0,
      spellingMastered: 0,
      meaningMastered: 0,
      attempts7d: 0,
    });

    const stats = await h.json<{
      stats: { attempts7d: number; mastery: { spelling: { mastered: number } } };
    }>(`/api/admin/users/${studentId}/stats`, { token: adminToken });
    expect(stats.status).toBe(200);
    expect(stats.data.stats.attempts7d).toBe(1);
    expect(stats.data.stats.mastery.spelling.mastered).toBe(1);

    const del = await h.json<{ deleted: boolean }>(`/api/admin/users/${studentId}`, {
      method: 'DELETE',
      token: adminToken,
    });
    expect(del.status).toBe(200);
    expect(del.data.deleted).toBe(true);

    expect((h.rawDb.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt).toBe(1);
    expect((h.rawDb.prepare('SELECT COUNT(*) AS cnt FROM user_words').get() as { cnt: number }).cnt).toBe(0);
    expect(
      (h.rawDb.prepare('SELECT COUNT(*) AS cnt FROM practice_events').get() as { cnt: number }).cnt
    ).toBe(0);
  });
});
