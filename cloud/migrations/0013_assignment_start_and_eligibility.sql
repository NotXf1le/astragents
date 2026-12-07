PRAGMA foreign_keys = ON;

ALTER TABLE assignments ADD COLUMN start_by INTEGER;
ALTER TABLE assignments ADD COLUMN started_at INTEGER;

UPDATE assignments
SET start_by = expires_at
WHERE state = 'OPEN';

ALTER TABLE submissions ADD COLUMN participation_guard INTEGER
  CHECK (participation_guard IS NULL OR participation_guard IN (0, 1));

UPDATE submissions
SET participation_guard = 0
WHERE validation_state IN ('PENDING', 'ACCEPTED', 'INVALIDATED');

UPDATE submissions AS subject
SET participation_guard = 1
WHERE subject.validation_state IN ('PENDING', 'ACCEPTED', 'INVALIDATED')
  AND NOT EXISTS (
    SELECT 1
    FROM submissions earlier
    WHERE earlier.user_id = subject.user_id
      AND earlier.object_round_id = subject.object_round_id
      AND earlier.validation_state IN ('PENDING', 'ACCEPTED', 'INVALIDATED')
      AND (
        earlier.submitted_at < subject.submitted_at
        OR (earlier.submitted_at = subject.submitted_at AND earlier.id < subject.id)
      )
  );

DROP INDEX submissions_one_accepted_per_user_round;

CREATE UNIQUE INDEX submissions_one_participation_per_user_round
  ON submissions(user_id, object_round_id)
  WHERE validation_state IN ('PENDING', 'ACCEPTED', 'INVALIDATED')
    AND participation_guard = 1;

CREATE TRIGGER submissions_participation_guard_insert_owned
BEFORE INSERT ON submissions
WHEN NEW.participation_guard IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'submission participation guard is database-owned');
END;

CREATE TRIGGER submissions_participation_guard_after_insert
AFTER INSERT ON submissions
WHEN NEW.validation_state IN ('PENDING', 'ACCEPTED', 'INVALIDATED')
BEGIN
  UPDATE submissions SET participation_guard = 1 WHERE id = NEW.id;
END;

CREATE TRIGGER submissions_participation_guard_after_state_update
AFTER UPDATE OF validation_state ON submissions
WHEN NEW.validation_state IN ('PENDING', 'ACCEPTED', 'INVALIDATED')
  AND NEW.participation_guard IS NULL
BEGIN
  UPDATE submissions SET participation_guard = 1 WHERE id = NEW.id;
END;

CREATE TRIGGER submissions_participation_guard_immutable
BEFORE UPDATE OF participation_guard ON submissions
WHEN OLD.participation_guard IS NOT NULL
  AND NEW.participation_guard IS NOT OLD.participation_guard
BEGIN
  SELECT RAISE(ABORT, 'submission participation guard is immutable');
END;
CREATE TRIGGER submissions_participation_guard_runtime_zero_forbidden
BEFORE UPDATE OF participation_guard ON submissions
WHEN OLD.participation_guard IS NULL
  AND NEW.participation_guard = 0
BEGIN
  SELECT RAISE(ABORT, 'runtime participation guard cannot become legacy');
END;


CREATE TRIGGER submissions_legacy_participation_state_immutable
BEFORE UPDATE OF validation_state ON submissions
WHEN OLD.participation_guard = 0
  AND NEW.validation_state IS NOT OLD.validation_state
BEGIN
  SELECT RAISE(ABORT, 'legacy duplicate participation state is immutable');
END;

CREATE TRIGGER assignments_started_at_immutable
BEFORE UPDATE OF started_at ON assignments
WHEN OLD.started_at IS NOT NULL
  AND NEW.started_at IS NOT OLD.started_at
BEGIN
  SELECT RAISE(ABORT, 'assignment started_at is immutable');
END;

CREATE TRIGGER assignments_started_expiry_immutable
BEFORE UPDATE OF expires_at ON assignments
WHEN OLD.started_at IS NOT NULL
  AND NEW.expires_at IS NOT OLD.expires_at
BEGIN
  SELECT RAISE(ABORT, 'started assignment expiry is immutable');
END;

CREATE TRIGGER assignments_start_fields_coherent
BEFORE UPDATE OF started_at, expires_at ON assignments
WHEN NEW.started_at IS NOT NULL
  AND (
    NEW.start_by IS NULL
    OR NEW.started_at < NEW.issued_at
    OR NEW.started_at >= NEW.start_by
    OR NEW.expires_at <= NEW.started_at
    OR NEW.expires_at <> NEW.started_at + 5400
  )
BEGIN
  SELECT RAISE(ABORT, 'assignment start fields are incoherent');
END;

CREATE TRIGGER assignments_start_fields_coherent_insert
BEFORE INSERT ON assignments
WHEN NEW.started_at IS NOT NULL
  AND (
    NEW.start_by IS NULL
    OR NEW.started_at < NEW.issued_at
    OR NEW.started_at >= NEW.start_by
    OR NEW.expires_at <= NEW.started_at
    OR NEW.expires_at <> NEW.started_at + 5400
  )
BEGIN
  SELECT RAISE(ABORT, 'assignment start fields are incoherent');
END;
