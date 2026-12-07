PRAGMA foreign_keys = ON;

ALTER TABLE submissions ADD COLUMN submission_idempotency_key TEXT;

CREATE UNIQUE INDEX submissions_user_idempotency_unique
  ON submissions(user_id, submission_idempotency_key)
  WHERE submission_idempotency_key IS NOT NULL;

CREATE TABLE protocol_releases (
  analysis_protocol_version TEXT PRIMARY KEY,
  protocol_manifest_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  pipeline_package_version TEXT NOT NULL,
  required_model TEXT NOT NULL,
  reasoning_effort TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE assignment_events (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'ISSUED',
    'SUBMITTED',
    'ACCEPTED',
    'REJECTED',
    'EXPIRED',
    'CANCELLED'
  )),
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('NODE_SESSION', 'RUNNER', 'SYSTEM', 'ADMIN')),
  actor_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at INTEGER NOT NULL
);

CREATE INDEX assignment_events_assignment_created_idx
  ON assignment_events(assignment_id, created_at);

CREATE TABLE submission_validation_jobs (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL UNIQUE REFERENCES submissions(id) ON DELETE RESTRICT,
  state TEXT NOT NULL CHECK (state IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED')),
  runner_id TEXT,
  claimed_at INTEGER,
  lease_expires_at INTEGER,
  failure_code TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  CHECK (
    (state = 'QUEUED' AND claimed_at IS NULL AND lease_expires_at IS NULL AND completed_at IS NULL)
    OR
    (state = 'RUNNING' AND claimed_at IS NOT NULL AND lease_expires_at IS NOT NULL AND completed_at IS NULL)
    OR
    (state IN ('SUCCEEDED', 'FAILED') AND completed_at IS NOT NULL)
  )
);

CREATE INDEX submission_validation_jobs_state_created_idx
  ON submission_validation_jobs(state, created_at);

CREATE TABLE legacy_imports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  packet_id TEXT NOT NULL,
  candid TEXT NOT NULL,
  protocol_version TEXT NOT NULL,
  report_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  completion_marker_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  manifest_sha256 TEXT NOT NULL,
  manifest_storage_key TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL CHECK (origin = 'LEGACY_LOCAL'),
  consensus_eligible INTEGER NOT NULL CHECK (consensus_eligible = 0),
  imported_at INTEGER NOT NULL,
  UNIQUE(user_id, report_sha256, completion_marker_sha256)
);

CREATE INDEX legacy_imports_user_imported_idx
  ON legacy_imports(user_id, imported_at DESC);

CREATE TABLE policy_evaluations (
  id TEXT PRIMARY KEY,
  object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  submission_id TEXT REFERENCES submissions(id) ON DELETE RESTRICT,
  policy_version TEXT NOT NULL,
  evaluation_artifact_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  resulting_status TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX policy_evaluations_object_created_idx
  ON policy_evaluations(object_round_id, created_at DESC);

INSERT INTO pool_slots (id, generation, state, object_round_id, reserved_for_user_id,
                        claimed_by_node_session_id, claim_expires_at, updated_at)
VALUES
  (1, 1, 'EMPTY', NULL, NULL, NULL, NULL, unixepoch()),
  (2, 1, 'EMPTY', NULL, NULL, NULL, NULL, unixepoch()),
  (3, 1, 'EMPTY', NULL, NULL, NULL, NULL, unixepoch()),
  (4, 1, 'EMPTY', NULL, NULL, NULL, NULL, unixepoch()),
  (5, 1, 'EMPTY', NULL, NULL, NULL, NULL, unixepoch()),
  (6, 1, 'EMPTY', NULL, NULL, NULL, NULL, unixepoch()),
  (7, 1, 'EMPTY', NULL, NULL, NULL, NULL, unixepoch()),
  (8, 1, 'EMPTY', NULL, NULL, NULL, NULL, unixepoch()),
  (9, 1, 'EMPTY', NULL, NULL, NULL, NULL, unixepoch()),
  (10, 1, 'EMPTY', NULL, NULL, NULL, NULL, unixepoch());

CREATE TRIGGER protocol_releases_no_update
BEFORE UPDATE ON protocol_releases
BEGIN
  SELECT RAISE(ABORT, 'protocol_releases is append-only');
END;

CREATE TRIGGER protocol_releases_no_delete
BEFORE DELETE ON protocol_releases
BEGIN
  SELECT RAISE(ABORT, 'protocol_releases is append-only');
END;

CREATE TRIGGER assignment_events_no_update
BEFORE UPDATE ON assignment_events
BEGIN
  SELECT RAISE(ABORT, 'assignment_events is append-only');
END;

CREATE TRIGGER assignment_events_no_delete
BEFORE DELETE ON assignment_events
BEGIN
  SELECT RAISE(ABORT, 'assignment_events is append-only');
END;

CREATE TRIGGER legacy_imports_no_update
BEFORE UPDATE ON legacy_imports
BEGIN
  SELECT RAISE(ABORT, 'legacy_imports is append-only');
END;

CREATE TRIGGER legacy_imports_no_delete
BEFORE DELETE ON legacy_imports
BEGIN
  SELECT RAISE(ABORT, 'legacy_imports is append-only');
END;

CREATE TRIGGER policy_evaluations_no_update
BEFORE UPDATE ON policy_evaluations
BEGIN
  SELECT RAISE(ABORT, 'policy_evaluations is append-only');
END;

CREATE TRIGGER policy_evaluations_no_delete
BEFORE DELETE ON policy_evaluations
BEGIN
  SELECT RAISE(ABORT, 'policy_evaluations is append-only');
END;

CREATE TRIGGER scientific_bundles_content_immutable
BEFORE UPDATE OF packet_id, packet_content_sha256, packet_archive_sha256,
                 packet_manifest_sha256, sso_evidence_sha256, sso_summary_sha256,
                 protocol_manifest_sha256, created_at
ON scientific_bundles
BEGIN
  SELECT RAISE(ABORT, 'scientific bundle content is immutable');
END;

CREATE TRIGGER submissions_input_immutable
BEFORE UPDATE OF assignment_id, user_id, object_round_id, protocol_version,
                 packet_content_sha256, reasoner_output_sha256, tool_log_sha256,
                 proposed_report_sha256, model_claimed, reasoning_effort_claimed,
                 node_version, codex_version, prompt_version_claimed,
                 calibration_score_snapshot, consensus_weight, submitted_at,
                 submission_idempotency_key
ON submissions
BEGIN
  SELECT RAISE(ABORT, 'submission input is immutable');
END;

CREATE TRIGGER submissions_acceptance_requires_canonical_artifacts
BEFORE UPDATE OF validation_state ON submissions
WHEN NEW.validation_state = 'ACCEPTED'
  AND (
    NEW.canonical_report_sha256 IS NULL
    OR NEW.completion_marker_sha256 IS NULL
    OR NEW.validated_at IS NULL
  )
BEGIN
  SELECT RAISE(ABORT, 'accepted submission requires canonical report and completion marker');
END;

CREATE TRIGGER posts_require_accepted_submission
BEFORE INSERT ON posts
WHEN NOT EXISTS (
  SELECT 1 FROM submissions
  WHERE id = NEW.submission_id
    AND validation_state = 'ACCEPTED'
    AND canonical_report_sha256 IS NOT NULL
    AND completion_marker_sha256 IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT, 'post requires an accepted canonical submission');
END;
