PRAGMA foreign_keys = ON;

ALTER TABLE source_receipts
  ADD COLUMN object_fingerprint TEXT
  CHECK (
    object_fingerprint IS NULL
    OR (
      length(object_fingerprint) = 64
      AND object_fingerprint NOT GLOB '*[^0-9a-f]*'
    )
  );

ALTER TABLE object_rounds
  ADD COLUMN object_fingerprint TEXT
  CHECK (
    object_fingerprint IS NULL
    OR (
      length(object_fingerprint) = 64
      AND object_fingerprint NOT GLOB '*[^0-9a-f]*'
    )
  );

CREATE INDEX object_rounds_fingerprint_idx
  ON object_rounds(source, survey, object_fingerprint, created_at DESC);

CREATE TABLE user_object_fingerprint_exposures (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  source TEXT NOT NULL CHECK (source IN ('BABAMUL')),
  survey TEXT NOT NULL,
  object_fingerprint TEXT NOT NULL CHECK (
    length(object_fingerprint) = 64
    AND object_fingerprint NOT GLOB '*[^0-9a-f]*'
  ),
  first_object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  first_assignment_id TEXT NOT NULL UNIQUE REFERENCES assignments(id) ON DELETE RESTRICT,
  exposed_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, source, survey, object_fingerprint)
);

CREATE TRIGGER user_object_fingerprint_exposures_no_update
BEFORE UPDATE ON user_object_fingerprint_exposures
BEGIN
  SELECT RAISE(ABORT, 'user_object_fingerprint_exposures is append-only');
END;

CREATE TRIGGER user_object_fingerprint_exposures_no_delete
BEFORE DELETE ON user_object_fingerprint_exposures
BEGIN
  SELECT RAISE(ABORT, 'user_object_fingerprint_exposures is append-only');
END;

CREATE TRIGGER object_exposures_no_update
BEFORE UPDATE ON object_exposures
BEGIN
  SELECT RAISE(ABORT, 'object_exposures is append-only');
END;

CREATE TRIGGER object_exposures_no_delete
BEFORE DELETE ON object_exposures
BEGIN
  SELECT RAISE(ABORT, 'object_exposures is append-only');
END;

CREATE TRIGGER user_object_exposures_no_update
BEFORE UPDATE ON user_object_exposures
BEGIN
  SELECT RAISE(ABORT, 'user_object_exposures is append-only');
END;

CREATE TRIGGER user_object_exposures_no_delete
BEFORE DELETE ON user_object_exposures
BEGIN
  SELECT RAISE(ABORT, 'user_object_exposures is append-only');
END;

CREATE TRIGGER object_rounds_identity_immutable
BEFORE UPDATE OF source_receipt_id, source, survey, source_object_id,
                 object_fingerprint, protocol_version, created_at
ON object_rounds
BEGIN
  SELECT RAISE(ABORT, 'object round identity is immutable');
END;
