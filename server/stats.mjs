/**
 * Computes calm, structured statistics for a single user from their user_words
 * and practice_events rows. Used by both GET /api/stats and Admin user stats.
 */
export function computeUserStats(words, events, nowMs = Date.now()) {
  const mastery = {
    spelling: { new: 0, learning: 0, familiar: 0, mastered: 0 },
    meaning: { new: 0, learning: 0, familiar: 0, mastered: 0 },
  };
  const trickyWords = [];

  const classify = (track) => {
    if (!track || track.attempts === 0) return 'new';
    if (track.box <= 1) return 'learning';
    if (track.box === 2) return 'familiar';
    return 'mastered';
  };

  for (const w of words) {
    const sp = w.progress?.spelling;
    const mn = w.progress?.meaning;
    mastery.spelling[classify(sp)] += 1;
    mastery.meaning[classify(mn)] += 1;

    const spTricky = sp && sp.attempts > 0 && sp.box <= 1;
    const mnTricky = mn && mn.attempts > 0 && mn.box <= 1;
    if (spTricky || mnTricky) {
      trickyWords.push({
        id: w.id,
        word: w.word,
        spellingAttempts: sp?.attempts ?? 0,
        spellingCorrect: sp?.correct ?? 0,
        meaningAttempts: mn?.attempts ?? 0,
        meaningCorrect: mn?.correct ?? 0,
      });
    }
  }

  trickyWords.sort((a, b) => {
    const missA = (a.spellingAttempts - a.spellingCorrect) + (a.meaningAttempts - a.meaningCorrect);
    const missB = (b.spellingAttempts - b.spellingCorrect) + (b.meaningAttempts - b.meaningCorrect);
    return missB - missA;
  });

  const cutoff7d = nowMs - 7 * 24 * 60 * 60 * 1000;
  const cutoff30d = nowMs - 30 * 24 * 60 * 60 * 1000;

  let attempts7d = 0;
  let attempts30d = 0;
  const byMode = {
    spelling: { attempts: 0, confident: 0, hinted: 0, missed: 0 },
    meaning: { attempts: 0, confident: 0, hinted: 0, missed: 0 },
    explain: { attempts: 0, spotOn: 0, almost: 0, notQuite: 0 },
  };

  for (const ev of events) {
    const ts = Date.parse(ev.created_at || ev.createdAt);
    if (!Number.isNaN(ts)) {
      if (ts >= cutoff7d) attempts7d += 1;
      if (ts >= cutoff30d) attempts30d += 1;
    }
    if (ev.mode === 'spelling' || ev.mode === 'meaning') {
      byMode[ev.mode].attempts += 1;
      if (ev.outcome === 'correct') byMode[ev.mode].confident += 1;
      else if (ev.outcome === 'hinted') byMode[ev.mode].hinted += 1;
      else byMode[ev.mode].missed += 1;
    } else if (ev.mode === 'explain') {
      byMode.explain.attempts += 1;
      if (ev.outcome === 'spot_on') byMode.explain.spotOn += 1;
      else if (ev.outcome === 'almost') byMode.explain.almost += 1;
      else byMode.explain.notQuite += 1;
    }
  }

  const recentEvents = events.slice(0, 25).map((ev) => ({
    id: ev.id,
    word: ev.word,
    mode: ev.mode,
    outcome: ev.outcome,
    createdAt: ev.created_at || ev.createdAt,
  }));

  return {
    totalWords: words.length,
    mastery,
    attempts7d,
    attempts30d,
    byMode,
    trickyWords: trickyWords.slice(0, 12),
    recentEvents,
  };
}
