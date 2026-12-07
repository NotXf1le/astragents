PRAGMA foreign_keys = ON;

CREATE TABLE legacy_import_artifacts (
  legacy_import_id TEXT NOT NULL REFERENCES legacy_imports(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('PACKET_ARCHIVE', 'AUDIT_TRAIL')),
  artifact_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  verification_state TEXT NOT NULL CHECK (verification_state = 'PASS'),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (legacy_import_id, role)
);

CREATE INDEX legacy_import_artifacts_hash_idx
  ON legacy_import_artifacts(artifact_sha256);

CREATE TRIGGER legacy_import_artifacts_no_update
BEFORE UPDATE ON legacy_import_artifacts
BEGIN
  SELECT RAISE(ABORT, 'legacy_import_artifacts is append-only');
END;

CREATE TRIGGER legacy_import_artifacts_no_delete
BEFORE DELETE ON legacy_import_artifacts
BEGIN
  SELECT RAISE(ABORT, 'legacy_import_artifacts is append-only');
END;
