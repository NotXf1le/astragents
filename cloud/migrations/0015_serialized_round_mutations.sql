PRAGMA foreign_keys = ON;

ALTER TABLE object_rounds
  ADD COLUMN mutation_revision INTEGER NOT NULL DEFAULT 0
  CHECK (mutation_revision >= 0);

CREATE TABLE object_round_mutations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  submission_id TEXT REFERENCES submissions(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN (
    'VALIDATION_ACCEPTANCE',
    'INVALIDATION',
    'LEGACY_RECONCILIATION'
  )),
  source_id TEXT NOT NULL,
  expected_submission_state TEXT,
  expected_round_revision INTEGER CHECK (
    expected_round_revision IS NULL OR expected_round_revision >= 0
  ),
  projected_input_set_hash TEXT,
  projected_input_count INTEGER CHECK (
    projected_input_count IS NULL OR projected_input_count >= 0
  ),
  source_fingerprint TEXT,
  source_payload_json TEXT CHECK (
    source_payload_json IS NULL OR json_valid(source_payload_json)
  ),
  state TEXT NOT NULL CHECK (state IN (
    'WAITING_SOURCE',
    'QUEUED',
    'RUNNING',
    'APPLYING',
    'SUCCEEDED',
    'FAILED_RETRYABLE',
    'SUPERSEDED'
  )),
  lease_owner TEXT,
  lease_expires_at INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_retry_at INTEGER,
  canonical_error TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER,
  UNIQUE(kind, source_id),
  CHECK (
    (kind = 'LEGACY_RECONCILIATION' AND submission_id IS NULL)
    OR
    (kind <> 'LEGACY_RECONCILIATION' AND submission_id IS NOT NULL)
  )
);

CREATE INDEX object_round_mutations_head_idx
  ON object_round_mutations(object_round_id, sequence);

CREATE INDEX object_round_mutations_retry_idx
  ON object_round_mutations(state, next_retry_at, sequence);

CREATE UNIQUE INDEX object_round_mutations_one_running_per_round
  ON object_round_mutations(object_round_id)
  WHERE state IN ('RUNNING', 'APPLYING');

CREATE TABLE object_round_mutation_locks (
  object_round_id TEXT PRIMARY KEY REFERENCES object_rounds(id) ON DELETE RESTRICT,
  mutation_id TEXT NOT NULL UNIQUE REFERENCES object_round_mutations(id) ON DELETE RESTRICT,
  lease_owner TEXT NOT NULL,
  lease_expires_at INTEGER NOT NULL,
  acquired_at INTEGER NOT NULL
);

CREATE TABLE consensus_version_allocations (
  mutation_id TEXT PRIMARY KEY REFERENCES object_round_mutations(id) ON DELETE RESTRICT,
  object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  snapshot_version INTEGER NOT NULL CHECK (snapshot_version > 0),
  allocated_at INTEGER NOT NULL,
  UNIQUE(object_round_id, snapshot_version)
);

CREATE TABLE submission_invalidation_operations (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE RESTRICT,
  object_round_id TEXT NOT NULL REFERENCES object_rounds(id) ON DELETE RESTRICT,
  mutation_id TEXT NOT NULL REFERENCES object_round_mutations(id) ON DELETE RESTRICT,
  reason_code TEXT NOT NULL,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('ADMIN_SERVICE', 'MIGRATION')),
  actor_id TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('QUEUED', 'SUCCEEDED', 'FAILED_RETRYABLE')),
  canonical_result_json TEXT CHECK (
    canonical_result_json IS NULL OR json_valid(canonical_result_json)
  ),
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE UNIQUE INDEX submission_invalidation_one_operation
  ON submission_invalidation_operations(submission_id);

CREATE UNIQUE INDEX submission_invalidation_one_runtime_mutation
  ON submission_invalidation_operations(mutation_id)
  WHERE actor_kind = 'ADMIN_SERVICE';

ALTER TABLE submissions
  ADD COLUMN last_mutation_id TEXT REFERENCES object_round_mutations(id) ON DELETE RESTRICT;

ALTER TABLE consensus_snapshots
  ADD COLUMN mutation_id TEXT REFERENCES object_round_mutations(id) ON DELETE RESTRICT;

ALTER TABLE consensus_snapshots
  ADD COLUMN input_set_hash TEXT;

ALTER TABLE consensus_snapshots
  ADD COLUMN input_count INTEGER CHECK (input_count IS NULL OR input_count >= 0);

CREATE UNIQUE INDEX consensus_snapshots_one_per_mutation
  ON consensus_snapshots(mutation_id)
  WHERE mutation_id IS NOT NULL;

ALTER TABLE user_activity_events ADD COLUMN event_subtype TEXT;
ALTER TABLE user_activity_events
  ADD COLUMN submission_id TEXT REFERENCES submissions(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX user_activity_events_mutation_subtype_unique
  ON user_activity_events(id, event_subtype)
  WHERE event_subtype IS NOT NULL;

DROP INDEX posts_one_per_object_fingerprint;

CREATE UNIQUE INDEX posts_one_per_object_fingerprint
  ON posts(object_fingerprint)
  WHERE object_fingerprint IS NOT NULL;

DROP TRIGGER consensus_activity_independent_support;
DROP TRIGGER consensus_activity_status_changed;

UPDATE object_rounds
SET state = 'ACTIVE', closed_at = NULL
WHERE state IN ('CONSENSUS_REACHED', 'UNRESOLVED')
  AND accepted_submission_count > 0;

INSERT INTO object_round_mutations (
  id, object_round_id, submission_id, kind, source_id,
  expected_submission_state, state, created_at
)
SELECT
  'validation-acceptance:' || jobs.id,
  submissions.object_round_id,
  submissions.id,
  'VALIDATION_ACCEPTANCE',
  jobs.id,
  'PENDING',
  'WAITING_SOURCE',
  jobs.created_at
FROM submission_validation_jobs jobs
JOIN submissions ON submissions.id = jobs.submission_id
WHERE jobs.state IN ('QUEUED', 'RUNNING')
  AND submissions.validation_state = 'PENDING'
ORDER BY jobs.created_at, jobs.id;

INSERT INTO object_round_mutations (
  id, object_round_id, submission_id, kind, source_id,
  expected_submission_state, state, created_at
)
SELECT
  'legacy-reconciliation:' || object_round_id,
  object_round_id,
  NULL,
  'LEGACY_RECONCILIATION',
  object_round_id,
  NULL,
  'QUEUED',
  MIN(COALESCE(invalidated_at, submitted_at))
FROM submissions
WHERE validation_state = 'INVALIDATED'
GROUP BY object_round_id
ORDER BY MIN(COALESCE(invalidated_at, submitted_at)), object_round_id;

INSERT INTO submission_invalidation_operations (
  id, idempotency_key, submission_id, object_round_id, mutation_id,
  reason_code, actor_kind, actor_id, request_fingerprint, state,
  canonical_result_json, created_at, completed_at
)
SELECT
  'legacy-invalidation:' || submissions.id,
  'legacy:' || submissions.id,
  submissions.id,
  submissions.object_round_id,
  'legacy-reconciliation:' || submissions.object_round_id,
  'LEGACY_STATE_BACKFILL',
  'MIGRATION',
  'schema-0015',
  'legacy:' || submissions.id,
  'QUEUED',
  NULL,
  COALESCE(submissions.invalidated_at, submissions.submitted_at),
  NULL
FROM submissions
WHERE submissions.validation_state = 'INVALIDATED'
ORDER BY COALESCE(submissions.invalidated_at, submissions.submitted_at), submissions.id;

CREATE TRIGGER submission_invalidation_operations_identity_immutable
BEFORE UPDATE OF id, idempotency_key, submission_id, object_round_id, mutation_id,
  reason_code, actor_kind, actor_id, request_fingerprint, created_at
ON submission_invalidation_operations
BEGIN
  SELECT RAISE(ABORT, 'invalidation operation identity is immutable');
END;

CREATE TRIGGER submission_invalidation_operations_no_delete
BEFORE DELETE ON submission_invalidation_operations
BEGIN
  SELECT RAISE(ABORT, 'invalidation operations are durable');
END;

CREATE TRIGGER submission_invalidation_operations_success_guard
BEFORE UPDATE OF state ON submission_invalidation_operations
WHEN NEW.actor_kind = 'ADMIN_SERVICE'
  AND NEW.state = 'SUCCEEDED' AND OLD.state <> 'SUCCEEDED'
  AND (
    NEW.canonical_result_json IS NULL
    OR NEW.completed_at IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM object_round_mutations mutation
      WHERE mutation.id = NEW.mutation_id
        AND mutation.kind = 'INVALIDATION'
        AND mutation.source_id = NEW.id
        AND mutation.submission_id = NEW.submission_id
        AND mutation.object_round_id = NEW.object_round_id
        AND mutation.state = 'APPLYING'
    )
    OR NOT EXISTS (
      SELECT 1 FROM submissions submission
      WHERE submission.id = NEW.submission_id
        AND submission.object_round_id = NEW.object_round_id
        AND submission.validation_state = 'INVALIDATED'
        AND submission.last_mutation_id = NEW.mutation_id
    )
    OR NOT EXISTS (
      SELECT 1 FROM consensus_version_allocations allocation
      JOIN consensus_snapshots snapshot
        ON snapshot.mutation_id = allocation.mutation_id
       AND snapshot.object_round_id = allocation.object_round_id
       AND snapshot.snapshot_version = allocation.snapshot_version
      WHERE allocation.mutation_id = NEW.mutation_id
        AND allocation.object_round_id = NEW.object_round_id
    )
    OR (
      SELECT COUNT(*) FROM user_activity_events event
      WHERE event.id = NEW.mutation_id || ':SUBMISSION_INVALIDATED:' || (
        SELECT user_id FROM submissions WHERE id = NEW.submission_id
      )
        AND event.submission_id = NEW.submission_id
        AND event.event_subtype = 'SUBMISSION_INVALIDATED'
    ) <> 1
  )
BEGIN
  SELECT RAISE(ABORT, 'invalidation operation cannot succeed with partial state');
END;

CREATE TRIGGER object_round_mutations_identity_immutable
BEFORE UPDATE OF id, object_round_id, submission_id, kind, source_id, created_at
ON object_round_mutations
BEGIN
  SELECT RAISE(ABORT, 'round mutation identity is immutable');
END;

CREATE TRIGGER object_round_mutations_no_delete
BEFORE DELETE ON object_round_mutations
BEGIN
  SELECT RAISE(ABORT, 'round mutations are durable');
END;

CREATE TRIGGER consensus_version_allocations_no_update
BEFORE UPDATE ON consensus_version_allocations
BEGIN
  SELECT RAISE(ABORT, 'consensus allocation is immutable');
END;

CREATE TRIGGER consensus_version_allocations_no_delete
BEFORE DELETE ON consensus_version_allocations
BEGIN
  SELECT RAISE(ABORT, 'consensus allocation is durable');
END;

CREATE TRIGGER submissions_mutation_transition_guard
BEFORE UPDATE OF validation_state ON submissions
WHEN NEW.validation_state IS NOT OLD.validation_state
  AND NEW.validation_state IN ('ACCEPTED', 'INVALIDATED')
  AND NOT EXISTS (
    SELECT 1
    FROM object_round_mutations mutation
    WHERE mutation.id = NEW.last_mutation_id
      AND mutation.object_round_id = NEW.object_round_id
      AND mutation.submission_id = NEW.id
      AND mutation.state = 'APPLYING'
      AND (
        (OLD.validation_state = 'PENDING'
          AND NEW.validation_state = 'ACCEPTED'
          AND mutation.kind = 'VALIDATION_ACCEPTANCE')
        OR
        (OLD.validation_state = 'ACCEPTED'
          AND NEW.validation_state = 'INVALIDATED'
          AND mutation.kind = 'INVALIDATION')
      )
  )
BEGIN
  SELECT RAISE(ABORT, 'submission transition requires applying round mutation');
END;

CREATE TRIGGER submissions_last_mutation_immutable
BEFORE UPDATE OF last_mutation_id ON submissions
WHEN OLD.last_mutation_id IS NOT NULL
  AND NEW.last_mutation_id IS NOT OLD.last_mutation_id
  AND NEW.validation_state IS OLD.validation_state
BEGIN
  SELECT RAISE(ABORT, 'submission mutation binding is immutable');
END;

CREATE TRIGGER object_round_mutations_success_guard
BEFORE UPDATE OF state ON object_round_mutations
WHEN NEW.state = 'SUCCEEDED' AND OLD.state <> 'SUCCEEDED'
  AND (
    NEW.expected_round_revision IS NULL
    OR (
      SELECT COUNT(*) FROM consensus_version_allocations allocation
      WHERE allocation.mutation_id = NEW.id
        AND allocation.object_round_id = NEW.object_round_id
    ) <> 1
    OR (
      SELECT COUNT(*) FROM consensus_snapshots snapshot
      WHERE snapshot.mutation_id = NEW.id
        AND snapshot.object_round_id = NEW.object_round_id
        AND snapshot.input_set_hash = NEW.projected_input_set_hash
        AND snapshot.input_count = NEW.projected_input_count
    ) <> 1
    OR NOT EXISTS (
      SELECT 1 FROM object_rounds round
      WHERE round.id = NEW.object_round_id
        AND round.mutation_revision = NEW.expected_round_revision + 1
        AND round.accepted_submission_count = (
          SELECT COUNT(*) FROM submissions accepted
          WHERE accepted.object_round_id = NEW.object_round_id
            AND accepted.validation_state = 'ACCEPTED'
        )
        AND round.first_valid_analysis_by_user_id IS (
          SELECT accepted.user_id FROM submissions accepted
          WHERE accepted.object_round_id = NEW.object_round_id
            AND accepted.validation_state = 'ACCEPTED'
          ORDER BY accepted.validated_at, accepted.id
          LIMIT 1
        )
    )
    OR EXISTS (
      SELECT 1 FROM consensus_snapshots snapshot
      WHERE snapshot.mutation_id = NEW.id
        AND (
          json_array_length(snapshot.included_submission_ids_json) <> (
            SELECT COUNT(*) FROM submissions accepted
            WHERE accepted.object_round_id = NEW.object_round_id
              AND accepted.validation_state = 'ACCEPTED'
          )
          OR json_array_length(snapshot.included_report_hashes_json) <> snapshot.input_count
          OR json_array_length(snapshot.weights_json) <> snapshot.input_count
          OR EXISTS (
            SELECT 1
            FROM (
              SELECT accepted.id, accepted.canonical_report_sha256,
                     accepted.consensus_weight,
                     ROW_NUMBER() OVER (ORDER BY accepted.id) - 1 AS position
              FROM submissions accepted
              WHERE accepted.object_round_id = NEW.object_round_id
                AND accepted.validation_state = 'ACCEPTED'
            ) canonical
            WHERE json_extract(
                    snapshot.included_submission_ids_json,
                    '$[' || canonical.position || ']'
                  ) IS NOT canonical.id
               OR json_extract(
                    snapshot.included_report_hashes_json,
                    '$[' || canonical.position || ']'
                  ) IS NOT canonical.canonical_report_sha256
               OR CAST(json_extract(
                    snapshot.weights_json,
                    '$[' || canonical.position || ']'
                  ) AS REAL) IS NOT canonical.consensus_weight
          )
        )
    )
    OR EXISTS (
      SELECT 1 FROM users user
      WHERE user.id IN (
        SELECT submission.user_id FROM submissions submission
        WHERE submission.object_round_id = NEW.object_round_id
      )
        AND (
          user.completed_count <> (
            SELECT COUNT(*) FROM submissions accepted
            WHERE accepted.user_id = user.id
              AND accepted.validation_state = 'ACCEPTED'
          )
          OR user.consensus_contribution_count <> (
            SELECT COUNT(*) FROM submissions accepted
            WHERE accepted.user_id = user.id
              AND accepted.validation_state = 'ACCEPTED'
          )
        )
    )
    OR (
      NEW.kind = 'VALIDATION_ACCEPTANCE'
      AND NOT EXISTS (
        SELECT 1 FROM submissions submission
        WHERE submission.id = NEW.submission_id
          AND submission.validation_state = 'ACCEPTED'
          AND submission.last_mutation_id = NEW.id
      )
    )
    OR (
      NEW.kind = 'INVALIDATION'
      AND (
        NOT EXISTS (
          SELECT 1 FROM submissions submission
          WHERE submission.id = NEW.submission_id
            AND submission.validation_state = 'INVALIDATED'
            AND submission.last_mutation_id = NEW.id
        )
        OR (
          SELECT COUNT(*) FROM submission_invalidation_operations operation
          WHERE operation.mutation_id = NEW.id
            AND operation.submission_id = NEW.submission_id
            AND operation.object_round_id = NEW.object_round_id
            AND operation.state = 'SUCCEEDED'
            AND operation.canonical_result_json IS NOT NULL
            AND operation.completed_at IS NOT NULL
        ) <> 1
        OR (
          SELECT COUNT(*) FROM user_activity_events event
          WHERE event.id = NEW.id || ':SUBMISSION_INVALIDATED:' || (
            SELECT user_id FROM submissions WHERE id = NEW.submission_id
          )
            AND event.submission_id = NEW.submission_id
            AND event.event_subtype = 'SUBMISSION_INVALIDATED'
        ) <> 1
      )
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'round mutation cannot succeed with partial state');
END;
