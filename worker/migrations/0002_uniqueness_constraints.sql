-- 0002_uniqueness_constraints.sql: Enforce unique word_lower on common_words
-- and unique (user_id, LOWER(TRIM(word))) on user_words, safely deduplicating
-- any pre-existing duplicate rows first.

-- 1. Preserve tags from any duplicate common_words rows onto the winning canonical row
INSERT OR IGNORE INTO common_word_tags (common_word_id, tag, tag_lower)
SELECT winners.winner_id, cwt.tag, cwt.tag_lower
FROM common_word_tags cwt
JOIN (
  SELECT
    id,
    FIRST_VALUE(id) OVER (
      PARTITION BY word_lower
      ORDER BY curated_by_admin DESC, flagged ASC, updated_at DESC, id ASC
    ) AS winner_id
  FROM common_words
) winners ON winners.id = cwt.common_word_id
WHERE winners.id != winners.winner_id;

-- 2. Re-point any user_words referencing a losing duplicate common_words row to the winner
UPDATE user_words
SET common_word_id = (
  SELECT winners.winner_id
  FROM (
    SELECT
      id,
      FIRST_VALUE(id) OVER (
        PARTITION BY word_lower
        ORDER BY curated_by_admin DESC, flagged ASC, updated_at DESC, id ASC
      ) AS winner_id
    FROM common_words
  ) winners
  WHERE winners.id = user_words.common_word_id
)
WHERE common_word_id IN (
  SELECT id FROM (
    SELECT
      id,
      ROW_NUMBER() OVER (
        PARTITION BY word_lower
        ORDER BY curated_by_admin DESC, flagged ASC, updated_at DESC, id ASC
      ) AS rn
    FROM common_words
  ) WHERE rn > 1
);

-- 3. Remove losing duplicate common_words rows (cascades old common_word_tags)
DELETE FROM common_words
WHERE id IN (
  SELECT id FROM (
    SELECT
      id,
      ROW_NUMBER() OVER (
        PARTITION BY word_lower
        ORDER BY curated_by_admin DESC, flagged ASC, updated_at DESC, id ASC
      ) AS rn
    FROM common_words
  ) WHERE rn > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_common_words_word_lower_unique
  ON common_words (word_lower);

-- 4. Remove any duplicate user_words rows per user (keeping most recently updated)
DELETE FROM user_words
WHERE id IN (
  SELECT id FROM (
    SELECT
      id,
      ROW_NUMBER() OVER (
        PARTITION BY user_id, LOWER(TRIM(word))
        ORDER BY updated_at DESC, created_at ASC, id ASC
      ) AS rn
    FROM user_words
  ) WHERE rn > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_words_user_word_unique
  ON user_words (user_id, LOWER(TRIM(word)));
