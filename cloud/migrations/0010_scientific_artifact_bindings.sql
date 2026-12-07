PRAGMA foreign_keys = ON;

CREATE TABLE assignment_scientific_artifacts (
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  node_session_id TEXT NOT NULL REFERENCES node_sessions(id) ON DELETE RESTRICT,
  artifact_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('SCIENTIST_SESSION', 'MULTIWAVELENGTH_EVIDENCE')),
  domain TEXT NOT NULL CHECK (
    domain IN ('NONE', 'X_RAY', 'INFRARED', 'ULTRAVIOLET', 'RADIO')
  ),
  submission_id TEXT REFERENCES submissions(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL,
  sealed_at INTEGER,
  PRIMARY KEY (assignment_id, role, domain),
  UNIQUE (assignment_id, artifact_sha256),
  CHECK (
    (role = 'SCIENTIST_SESSION' AND domain = 'NONE')
    OR
    (role = 'MULTIWAVELENGTH_EVIDENCE' AND domain <> 'NONE')
  ),
  CHECK (
    (submission_id IS NULL AND sealed_at IS NULL)
    OR
    (submission_id IS NOT NULL AND sealed_at IS NOT NULL)
  )
);

CREATE INDEX assignment_scientific_artifacts_submission_idx
  ON assignment_scientific_artifacts(submission_id, role, domain);

CREATE TRIGGER assignment_scientific_artifacts_mw_size_limit
BEFORE INSERT ON assignment_scientific_artifacts
WHEN NEW.role = 'MULTIWAVELENGTH_EVIDENCE'
  AND (
    COALESCE((
      SELECT SUM(artifact.byte_length)
      FROM assignment_scientific_artifacts bound
      JOIN artifacts artifact ON artifact.sha256 = bound.artifact_sha256
      WHERE bound.assignment_id = NEW.assignment_id
        AND bound.role = 'MULTIWAVELENGTH_EVIDENCE'
    ), 0)
    + COALESCE((
      SELECT artifact.byte_length
      FROM artifacts artifact
      WHERE artifact.sha256 = NEW.artifact_sha256
    ), 134217729)
  ) > 134217728
BEGIN
  SELECT RAISE(ABORT, 'multiwavelength artifact set exceeds 128 MiB');
END;

CREATE TRIGGER assignment_scientific_artifacts_immutable_after_seal
BEFORE UPDATE ON assignment_scientific_artifacts
WHEN OLD.submission_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'scientific artifact binding is sealed');
END;

CREATE TRIGGER assignment_scientific_artifacts_no_delete
BEFORE DELETE ON assignment_scientific_artifacts
BEGIN
  SELECT RAISE(ABORT, 'scientific artifact binding is permanent');
END;
