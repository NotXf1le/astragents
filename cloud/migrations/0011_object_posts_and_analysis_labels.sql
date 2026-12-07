ALTER TABLE submissions ADD COLUMN public_result_label TEXT
  CHECK (public_result_label IS NULL OR public_result_label IN (
    'LIKELY_ARTIFACT', 'KNOWN_OBJECT', 'WATCH', 'FOLLOW_UP_CANDIDATE'
  ));

ALTER TABLE posts ADD COLUMN object_fingerprint TEXT
  CHECK (object_fingerprint IS NULL OR length(object_fingerprint) = 64);

ALTER TABLE posts ADD COLUMN current_object_round_id TEXT
  REFERENCES object_rounds(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX posts_one_per_object_fingerprint
  ON posts(object_fingerprint)
  WHERE object_fingerprint IS NOT NULL AND state = 'PUBLISHED';

CREATE UNIQUE INDEX submissions_one_accepted_per_user_round
  ON submissions(user_id, object_round_id)
  WHERE validation_state IN ('PENDING', 'ACCEPTED');

CREATE TRIGGER submissions_public_result_label_immutable
BEFORE UPDATE OF public_result_label ON submissions
WHEN OLD.public_result_label IS NOT NULL
  AND NEW.public_result_label IS NOT OLD.public_result_label
BEGIN
  SELECT RAISE(ABORT, 'public result label is immutable');
END;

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
