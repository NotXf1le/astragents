UPDATE submissions
SET public_result_label = (
  SELECT json_extract(posts.public_projection_json, '$.result')
  FROM posts
  WHERE posts.submission_id = submissions.id
    AND posts.state = 'PUBLISHED'
)
WHERE submissions.validation_state = 'ACCEPTED'
  AND submissions.public_result_label IS NULL
  AND EXISTS (
    SELECT 1
    FROM posts
    WHERE posts.submission_id = submissions.id
      AND posts.state = 'PUBLISHED'
      AND json_valid(posts.public_projection_json)
      AND json_extract(posts.public_projection_json, '$.result') IN (
        'LIKELY_ARTIFACT', 'KNOWN_OBJECT', 'WATCH', 'FOLLOW_UP_CANDIDATE'
      )
  );

DROP TRIGGER posts_object_identity_immutable;

UPDATE posts
SET object_fingerprint = (
      SELECT object_rounds.object_fingerprint
      FROM object_rounds
      WHERE object_rounds.id = posts.object_round_id
    ),
    current_object_round_id = posts.object_round_id
WHERE posts.state = 'PUBLISHED'
  AND posts.object_fingerprint IS NULL
  AND EXISTS (
    SELECT 1
    FROM object_rounds
    WHERE object_rounds.id = posts.object_round_id
      AND object_rounds.object_fingerprint IS NOT NULL
  );

CREATE TRIGGER posts_object_identity_immutable
BEFORE UPDATE OF submission_id, author_user_id, object_round_id, object_fingerprint
ON posts
WHEN OLD.submission_id IS NOT NEW.submission_id
  OR OLD.author_user_id IS NOT NEW.author_user_id
  OR OLD.object_round_id IS NOT NEW.object_round_id
  OR OLD.object_fingerprint IS NOT NEW.object_fingerprint
BEGIN
  SELECT RAISE(ABORT, 'published post identity is immutable');
END;
