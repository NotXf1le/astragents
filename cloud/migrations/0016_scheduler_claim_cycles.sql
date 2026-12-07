PRAGMA foreign_keys = ON;

CREATE UNIQUE INDEX refill_jobs_one_active_per_user
  ON refill_jobs(reserved_for_user_id)
  WHERE state IN ('QUEUED', 'RUNNING');

CREATE TABLE scheduler_claim_cycles (
  claim_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  owner_session_id TEXT NOT NULL REFERENCES node_sessions(id) ON DELETE RESTRICT,
  owner_generation INTEGER NOT NULL DEFAULT 0 CHECK (owner_generation >= 0),
  protocol_version TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  open_round_available INTEGER NOT NULL CHECK (open_round_available IN (0, 1)),
  new_object_available INTEGER NOT NULL CHECK (new_object_available IN (0, 1)),
  ratio_eligible INTEGER NOT NULL CHECK (ratio_eligible IN (0, 1)),
  random_bucket INTEGER NOT NULL CHECK (random_bucket BETWEEN 0 AND 999999),
  intended_branch TEXT NOT NULL CHECK (intended_branch IN ('OPEN_ROUND', 'NEW_OBJECT')),
  actual_branch TEXT NOT NULL CHECK (actual_branch IN ('OPEN_ROUND', 'NEW_OBJECT')),
  fallback_reason TEXT,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'FULFILLED', 'CANCELLED', 'EXPIRED')),
  refill_job_id TEXT UNIQUE,
  assignment_id TEXT UNIQUE,
  expires_at INTEGER NOT NULL,
  last_progress_at INTEGER NOT NULL,
  terminal_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  FOREIGN KEY (refill_job_id) REFERENCES refill_jobs(id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (assignment_id) REFERENCES assignments(id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  CHECK (
    (actual_branch = intended_branch AND fallback_reason IS NULL)
    OR (actual_branch <> intended_branch AND fallback_reason IS NOT NULL)
  ),
  CHECK (
    (state = 'ACTIVE'
      AND refill_job_id IS NOT NULL
      AND assignment_id IS NULL
      AND terminal_reason IS NULL
      AND completed_at IS NULL)
    OR
    (state = 'FULFILLED'
      AND assignment_id IS NOT NULL
      AND terminal_reason IS NOT NULL
      AND completed_at IS NOT NULL)
    OR
    (state IN ('CANCELLED', 'EXPIRED')
      AND terminal_reason IS NOT NULL
      AND completed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX scheduler_claim_cycles_one_active_user
  ON scheduler_claim_cycles(user_id)
  WHERE state = 'ACTIVE';

CREATE INDEX scheduler_claim_cycles_owner_active
  ON scheduler_claim_cycles(owner_session_id, state);

CREATE INDEX scheduler_claim_cycles_refill_state
  ON scheduler_claim_cycles(refill_job_id, state);

INSERT INTO scheduler_claim_cycles (
  claim_id, user_id, owner_session_id, owner_generation, protocol_version,
  request_fingerprint, open_round_available, new_object_available,
  ratio_eligible, random_bucket, intended_branch, actual_branch,
  fallback_reason, state, refill_job_id, assignment_id, expires_at,
  last_progress_at, terminal_reason, created_at, updated_at, completed_at
)
SELECT
  job.id,
  job.reserved_for_user_id,
  job.requested_by_node_session_id,
  0,
  job.protocol_version,
  'legacy:' || job.id,
  0,
  1,
  0,
  0,
  'NEW_OBJECT',
  'NEW_OBJECT',
  NULL,
  'ACTIVE',
  job.id,
  NULL,
  COALESCE(job.lease_expires_at, slot.claim_expires_at),
  COALESCE(job.claimed_at, job.created_at),
  NULL,
  job.created_at,
  job.created_at,
  NULL
FROM refill_jobs job
JOIN pool_slots slot
  ON slot.id = job.pool_slot_id
 AND slot.generation = job.slot_generation
WHERE job.state IN ('QUEUED', 'RUNNING')
ORDER BY job.created_at, job.id;

CREATE TRIGGER scheduler_claim_cycles_identity_immutable
BEFORE UPDATE OF claim_id, user_id, protocol_version, request_fingerprint,
  open_round_available, new_object_available, ratio_eligible, random_bucket,
  intended_branch, created_at
ON scheduler_claim_cycles
BEGIN
  SELECT RAISE(ABORT, 'scheduler claim identity is immutable');
END;

CREATE TRIGGER scheduler_claim_cycles_owner_generation
BEFORE UPDATE OF owner_session_id, owner_generation ON scheduler_claim_cycles
WHEN NEW.owner_session_id IS NOT OLD.owner_session_id
  AND NEW.owner_generation <> OLD.owner_generation + 1
BEGIN
  SELECT RAISE(ABORT, 'scheduler claim owner generation must advance');
END;

CREATE TRIGGER scheduler_claim_cycles_no_delete
BEFORE DELETE ON scheduler_claim_cycles
BEGIN
  SELECT RAISE(ABORT, 'scheduler claim cycles are durable');
END;
