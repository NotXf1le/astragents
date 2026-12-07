PRAGMA foreign_keys = ON;

CREATE TABLE artifacts (
  sha256 TEXT PRIMARY KEY,
  storage_key TEXT NOT NULL UNIQUE,
  artifact_kind TEXT NOT NULL CHECK (artifact_kind IN (
    'SOURCE_RECEIPT',
    'SOURCE_SNAPSHOT',
    'PACKET_ARCHIVE',
    'PACKET_MANIFEST',
    'SSO_EVIDENCE',
    'SSO_SUMMARY',
    'PROTOCOL_MANIFEST',
    'REASONER_OUTPUT',
    'TOOL_LOG',
    'CANONICAL_REPORT',
    'COMPLETION_MARKER',
    'CONSENSUS_SNAPSHOT'
  )),
  media_type TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
  created_at INTEGER NOT NULL
);

CREATE INDEX artifacts_kind_created_idx
  ON artifacts(artifact_kind, created_at DESC);

CREATE TABLE source_receipts (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('BABAMUL')),
  survey TEXT NOT NULL,
  source_object_id TEXT NOT NULL,
  trigger_candid TEXT NOT NULL,
  trigger_jd REAL NOT NULL,
  query_window_start_jd REAL,
  query_window_end_jd REAL,
  live_filter_version TEXT NOT NULL,
  live_filter_sha256 TEXT NOT NULL,
  protocol_version TEXT NOT NULL,
  receipt_artifact_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  snapshot_artifact_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  fetched_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(source, survey, trigger_candid, protocol_version)
);

CREATE INDEX source_receipts_object_idx
  ON source_receipts(source, survey, source_object_id, created_at DESC);

CREATE TABLE object_rounds (
  id TEXT PRIMARY KEY,
  source_receipt_id TEXT NOT NULL REFERENCES source_receipts(id) ON DELETE RESTRICT,
  source TEXT NOT NULL CHECK (source IN ('BABAMUL')),
  survey TEXT NOT NULL,
  source_object_id TEXT NOT NULL,
  protocol_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'BUILDING',
    'ACTIVE',
    'CONSENSUS_REACHED',
    'UNRESOLVED',
    'INVALIDATED'
  )),
  introduced_by_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  first_valid_analysis_by_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  accepted_submission_count INTEGER NOT NULL DEFAULT 0 CHECK (accepted_submission_count >= 0),
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  invalidation_reason TEXT,
  UNIQUE(source_receipt_id, protocol_version),
  CHECK (
    (state IN ('BUILDING', 'ACTIVE') AND closed_at IS NULL)
    OR
    (state IN ('CONSENSUS_REACHED', 'UNRESOLVED', 'INVALIDATED') AND closed_at IS NOT NULL)
  )
);

CREATE INDEX object_rounds_state_created_idx
  ON object_rounds(state, created_at);

CREATE INDEX object_rounds_object_idx
  ON object_rounds(source, survey, source_object_id, created_at DESC);

CREATE TABLE scientific_bundles (
  object_round_id TEXT PRIMARY KEY REFERENCES object_rounds(id) ON DELETE RESTRICT,
  packet_id TEXT NOT NULL UNIQUE,
  packet_content_sha256 TEXT NOT NULL,
  packet_archive_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  packet_manifest_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  sso_evidence_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  sso_summary_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  protocol_manifest_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  state TEXT NOT NULL CHECK (state IN ('READY', 'INVALIDATED')),
  created_at INTEGER NOT NULL,
  invalidated_at INTEGER,
  CHECK (
    (state = 'READY' AND invalidated_at IS NULL)
    OR
    (state = 'INVALIDATED' AND invalidated_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX scientific_bundles_content_protocol_unique
  ON scientific_bundles(packet_content_sha256, protocol_manifest_sha256);

CREATE TABLE pool_slots (
  id INTEGER PRIMARY KEY,
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0),
  state TEXT NOT NULL CHECK (state IN ('EMPTY', 'REFILL_RESERVED', 'BUILDING', 'ACTIVE')),
  object_round_id TEXT UNIQUE REFERENCES object_rounds(id) ON DELETE RESTRICT,
  reserved_for_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  claimed_by_node_session_id TEXT REFERENCES node_sessions(id) ON DELETE SET NULL,
  claim_expires_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK (
    (state = 'EMPTY' AND object_round_id IS NULL AND reserved_for_user_id IS NULL AND claimed_by_node_session_id IS NULL AND claim_expires_at IS NULL)
    OR
    (state IN ('REFILL_RESERVED', 'BUILDING') AND object_round_id IS NULL AND reserved_for_user_id IS NOT NULL AND claimed_by_node_session_id IS NOT NULL AND claim_expires_at IS NOT NULL)
    OR
    (state = 'ACTIVE' AND object_round_id IS NOT NULL AND reserved_for_user_id IS NULL AND claimed_by_node_session_id IS NULL AND claim_expires_at IS NULL)
  )
);

CREATE INDEX pool_slots_state_idx
  ON pool_slots(state, updated_at);

CREATE TABLE refill_jobs (
  id TEXT PRIMARY KEY,
  pool_slot_id INTEGER NOT NULL REFERENCES pool_slots(id) ON DELETE RESTRICT,
  slot_generation INTEGER NOT NULL CHECK (slot_generation > 0),
  reserved_for_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  requested_by_node_session_id TEXT NOT NULL REFERENCES node_sessions(id) ON DELETE RESTRICT,
  protocol_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  runner_id TEXT,
  claimed_at INTEGER,
  lease_expires_at INTEGER,
  object_round_id TEXT REFERENCES object_rounds(id) ON DELETE RESTRICT,
  failure_code TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  UNIQUE(pool_slot_id, slot_generation),
  CHECK (
    (state = 'QUEUED' AND claimed_at IS NULL AND lease_expires_at IS NULL AND completed_at IS NULL)
    OR
    (state = 'RUNNING' AND claimed_at IS NOT NULL AND lease_expires_at IS NOT NULL AND completed_at IS NULL)
    OR
    (state IN ('SUCCEEDED', 'FAILED', 'CANCELLED') AND completed_at IS NOT NULL)
  )
);

CREATE INDEX refill_jobs_state_created_idx
  ON refill_jobs(state, created_at);

CREATE TABLE assignments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  node_session_id TEXT NOT NULL REFERENCES node_sessions(id) ON DELETE RESTRICT,
  object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  packet_content_sha256 TEXT NOT NULL,
  protocol_version TEXT NOT NULL,
  assignment_kind TEXT NOT NULL CHECK (assignment_kind IN ('RESEARCH', 'CALIBRATION')),
  state TEXT NOT NULL CHECK (state IN (
    'OPEN',
    'SUBMITTED',
    'REJECTED',
    'EXPIRED',
    'CANCELLED_BY_MIGRATION',
    'CANCELLED_BY_ADMIN'
  )),
  idempotency_key TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  closed_at INTEGER,
  rejection_reason TEXT,
  CHECK (expires_at > issued_at),
  CHECK (
    (state = 'OPEN' AND closed_at IS NULL)
    OR
    (state <> 'OPEN' AND closed_at IS NOT NULL)
  ),
  UNIQUE(user_id, idempotency_key)
);

CREATE UNIQUE INDEX assignments_one_open_per_user
  ON assignments(user_id)
  WHERE state = 'OPEN';

CREATE UNIQUE INDEX assignments_one_open_per_object
  ON assignments(object_round_id)
  WHERE state = 'OPEN';

CREATE INDEX assignments_object_state_idx
  ON assignments(object_round_id, state, issued_at);

CREATE INDEX assignments_expiry_idx
  ON assignments(state, expires_at);

CREATE TABLE object_exposures (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  assignment_id TEXT NOT NULL UNIQUE REFERENCES assignments(id) ON DELETE RESTRICT,
  exposed_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, object_round_id)
);

CREATE TABLE user_object_exposures (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  source TEXT NOT NULL CHECK (source IN ('BABAMUL')),
  survey TEXT NOT NULL,
  source_object_id TEXT NOT NULL,
  first_object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  first_assignment_id TEXT NOT NULL UNIQUE REFERENCES assignments(id) ON DELETE RESTRICT,
  exposed_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, source, survey, source_object_id)
);

CREATE TABLE research_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  post_id TEXT NOT NULL,
  object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'FULFILLED', 'CANCELLED', 'OBJECT_CLOSED')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  CHECK (
    (state = 'PENDING' AND resolved_at IS NULL)
    OR
    (state <> 'PENDING' AND resolved_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX research_requests_one_pending_per_user
  ON research_requests(user_id)
  WHERE state = 'PENDING';

CREATE INDEX research_requests_object_state_idx
  ON research_requests(object_round_id, state, created_at);

CREATE TABLE submissions (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL UNIQUE REFERENCES assignments(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  protocol_version TEXT NOT NULL,
  packet_content_sha256 TEXT NOT NULL,
  reasoner_output_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  tool_log_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  proposed_report_sha256 TEXT REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  canonical_report_sha256 TEXT REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  completion_marker_sha256 TEXT REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  validation_state TEXT NOT NULL CHECK (validation_state IN ('PENDING', 'ACCEPTED', 'REJECTED', 'INVALIDATED')),
  validation_code TEXT,
  model_claimed TEXT NOT NULL,
  reasoning_effort_claimed TEXT NOT NULL,
  node_version TEXT NOT NULL,
  codex_version TEXT NOT NULL,
  prompt_version_claimed TEXT NOT NULL,
  calibration_score_snapshot REAL NOT NULL CHECK (calibration_score_snapshot >= 0.0),
  consensus_weight REAL NOT NULL CHECK (consensus_weight >= 0.0),
  submitted_at INTEGER NOT NULL,
  validated_at INTEGER,
  invalidated_at INTEGER,
  CHECK (
    (validation_state = 'PENDING' AND validated_at IS NULL AND invalidated_at IS NULL)
    OR
    (validation_state IN ('ACCEPTED', 'REJECTED') AND validated_at IS NOT NULL AND invalidated_at IS NULL)
    OR
    (validation_state = 'INVALIDATED' AND invalidated_at IS NOT NULL)
  )
);

CREATE INDEX submissions_object_state_idx
  ON submissions(object_round_id, validation_state, submitted_at);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL UNIQUE REFERENCES submissions(id) ON DELETE RESTRICT,
  author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  state TEXT NOT NULL CHECK (state IN ('PUBLISHED', 'INVALIDATED', 'HIDDEN_BY_ADMIN')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX posts_feed_idx
  ON posts(state, created_at DESC);

CREATE TABLE consensus_snapshots (
  id TEXT PRIMARY KEY,
  object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  snapshot_version INTEGER NOT NULL CHECK (snapshot_version > 0),
  engine_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('NEEDS_MORE', 'COMMUNITY_CONSENSUS', 'UNRESOLVED', 'INVALIDATED')),
  resulting_status TEXT,
  confidence_score REAL,
  included_submission_ids_json TEXT NOT NULL CHECK (json_valid(included_submission_ids_json)),
  included_report_hashes_json TEXT NOT NULL CHECK (json_valid(included_report_hashes_json)),
  weights_json TEXT NOT NULL CHECK (json_valid(weights_json)),
  snapshot_artifact_sha256 TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL,
  UNIQUE(object_round_id, snapshot_version)
);

CREATE INDEX consensus_snapshots_latest_idx
  ON consensus_snapshots(object_round_id, snapshot_version DESC);

CREATE TABLE outbox_events (
  id TEXT PRIMARY KEY,
  aggregate_kind TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  delivered_at INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT
);

CREATE INDEX outbox_events_pending_idx
  ON outbox_events(delivered_at, claimed_at, created_at);

CREATE TRIGGER artifacts_no_update
BEFORE UPDATE ON artifacts
BEGIN
  SELECT RAISE(ABORT, 'artifacts is immutable');
END;

CREATE TRIGGER artifacts_no_delete
BEFORE DELETE ON artifacts
BEGIN
  SELECT RAISE(ABORT, 'artifacts is immutable');
END;

CREATE TRIGGER source_receipts_no_update
BEFORE UPDATE ON source_receipts
BEGIN
  SELECT RAISE(ABORT, 'source_receipts is immutable');
END;

CREATE TRIGGER source_receipts_no_delete
BEFORE DELETE ON source_receipts
BEGIN
  SELECT RAISE(ABORT, 'source_receipts is immutable');
END;

CREATE TRIGGER consensus_snapshots_no_update
BEFORE UPDATE ON consensus_snapshots
BEGIN
  SELECT RAISE(ABORT, 'consensus_snapshots is immutable');
END;

CREATE TRIGGER consensus_snapshots_no_delete
BEFORE DELETE ON consensus_snapshots
BEGIN
  SELECT RAISE(ABORT, 'consensus_snapshots is immutable');
END;
