PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'BLOCKED', 'DELETED')),
  username TEXT,
  username_normalized TEXT,
  username_changed_at INTEGER,
  calibration_score REAL NOT NULL DEFAULT 1.0 CHECK (calibration_score >= 0.0),
  completed_count INTEGER NOT NULL DEFAULT 0 CHECK (completed_count >= 0),
  consensus_contribution_count INTEGER NOT NULL DEFAULT 0 CHECK (consensus_contribution_count >= 0),
  row_version INTEGER NOT NULL DEFAULT 1 CHECK (row_version > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK (updated_at >= created_at),
  CHECK (
    (status = 'DELETED' AND username IS NULL AND username_normalized IS NULL AND deleted_at IS NOT NULL)
    OR
    (status <> 'DELETED' AND username IS NOT NULL AND username_normalized IS NOT NULL AND deleted_at IS NULL)
  )
);

CREATE UNIQUE INDEX users_username_normalized_unique
  ON users(username_normalized)
  WHERE username_normalized IS NOT NULL;

CREATE INDEX users_status_created_at_idx
  ON users(status, created_at);

CREATE TABLE auth_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL CHECK (provider IN ('CHATGPT_SITES')),
  subject_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'REVOKED', 'DELETED')),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER,
  UNIQUE(provider, subject_hash),
  CHECK (last_seen_at >= created_at),
  CHECK (
    (status = 'ACTIVE' AND revoked_at IS NULL)
    OR
    (status <> 'ACTIVE' AND revoked_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX auth_identities_one_active_per_user
  ON auth_identities(user_id)
  WHERE status = 'ACTIVE';

CREATE INDEX auth_identities_user_status_idx
  ON auth_identities(user_id, status);

CREATE TABLE username_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  username TEXT NOT NULL,
  username_normalized TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('CLAIMED', 'RELEASED')),
  reason TEXT NOT NULL CHECK (reason IN ('REGISTRATION', 'USER_CHANGE', 'ACCOUNT_DELETION', 'ADMIN_CHANGE')),
  created_at INTEGER NOT NULL
);

CREATE INDEX username_history_user_created_idx
  ON username_history(user_id, created_at DESC);

CREATE INDEX username_history_lookup_idx
  ON username_history(username_normalized, created_at DESC);

CREATE TABLE legal_acceptances (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  document_type TEXT NOT NULL CHECK (document_type IN ('TERMS', 'PRIVACY')),
  document_version TEXT NOT NULL,
  identity_id TEXT NOT NULL REFERENCES auth_identities(id) ON DELETE RESTRICT,
  ip_hash TEXT,
  user_agent_hash TEXT,
  accepted_at INTEGER NOT NULL,
  UNIQUE(user_id, document_type, document_version)
);

CREATE INDEX legal_acceptances_user_idx
  ON legal_acceptances(user_id, accepted_at DESC);

CREATE TABLE account_recovery_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  code_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  consumed_at INTEGER,
  revoked_at INTEGER,
  CHECK (expires_at IS NULL OR expires_at > created_at),
  CHECK (NOT (consumed_at IS NOT NULL AND revoked_at IS NOT NULL))
);

CREATE UNIQUE INDEX account_recovery_codes_one_active_per_user
  ON account_recovery_codes(user_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE TABLE node_pairings (
  id TEXT PRIMARY KEY,
  device_code_hash TEXT NOT NULL UNIQUE,
  user_code TEXT NOT NULL UNIQUE,
  device_label TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('WINDOWS')),
  client_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'CONSUMED', 'CANCELLED', 'EXPIRED')),
  approved_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_ip_hash TEXT,
  created_at INTEGER NOT NULL,
  approved_at INTEGER,
  consumed_at INTEGER,
  expires_at INTEGER NOT NULL,
  CHECK (expires_at > created_at),
  CHECK (
    (status = 'PENDING' AND approved_user_id IS NULL AND approved_at IS NULL AND consumed_at IS NULL)
    OR
    (status = 'APPROVED' AND approved_user_id IS NOT NULL AND approved_at IS NOT NULL AND consumed_at IS NULL)
    OR
    (status = 'CONSUMED' AND approved_user_id IS NOT NULL AND approved_at IS NOT NULL AND consumed_at IS NOT NULL)
    OR
    (status IN ('CANCELLED', 'EXPIRED'))
  )
);

CREATE INDEX node_pairings_user_code_status_idx
  ON node_pairings(user_code, status, expires_at);

CREATE INDEX node_pairings_expiry_idx
  ON node_pairings(status, expires_at);

CREATE TABLE node_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  pairing_id TEXT NOT NULL UNIQUE REFERENCES node_pairings(id) ON DELETE RESTRICT,
  device_label TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('WINDOWS')),
  client_version TEXT NOT NULL,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  token_version INTEGER NOT NULL DEFAULT 1 CHECK (token_version > 0),
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED')),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  refresh_expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  CHECK (last_seen_at >= created_at),
  CHECK (refresh_expires_at > created_at),
  CHECK (
    (status = 'ACTIVE' AND revoked_at IS NULL)
    OR
    (status <> 'ACTIVE' AND revoked_at IS NOT NULL)
  )
);

CREATE INDEX node_sessions_user_status_idx
  ON node_sessions(user_id, status, last_seen_at DESC);

CREATE INDEX node_sessions_refresh_expiry_idx
  ON node_sessions(status, refresh_expires_at);

CREATE TABLE user_runtime_state (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  active_node_session_id TEXT UNIQUE REFERENCES node_sessions(id) ON DELETE SET NULL,
  executor_epoch INTEGER NOT NULL DEFAULT 0 CHECK (executor_epoch >= 0),
  executor_lease_expires_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK (
    (active_node_session_id IS NULL AND executor_lease_expires_at IS NULL)
    OR
    (active_node_session_id IS NOT NULL AND executor_lease_expires_at IS NOT NULL)
  )
);

CREATE TABLE security_events (
  id TEXT PRIMARY KEY,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('USER', 'NODE_SESSION', 'ADMIN', 'SYSTEM', 'ANONYMOUS')),
  actor_id TEXT,
  event_type TEXT NOT NULL,
  target_kind TEXT,
  target_id TEXT,
  ip_hash TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  created_at INTEGER NOT NULL
);

CREATE INDEX security_events_actor_idx
  ON security_events(actor_kind, actor_id, created_at DESC);

CREATE INDEX security_events_target_idx
  ON security_events(target_kind, target_id, created_at DESC);

CREATE INDEX security_events_type_idx
  ON security_events(event_type, created_at DESC);

CREATE TABLE rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY,
  request_count INTEGER NOT NULL CHECK (request_count > 0),
  expires_at INTEGER NOT NULL
);

CREATE INDEX rate_limit_buckets_expiry_idx
  ON rate_limit_buckets(expires_at);

CREATE TRIGGER user_runtime_state_session_owner_insert
BEFORE INSERT ON user_runtime_state
WHEN NEW.active_node_session_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM node_sessions
    WHERE id = NEW.active_node_session_id AND user_id = NEW.user_id
  )
BEGIN
  SELECT RAISE(ABORT, 'active Node session belongs to another user');
END;

CREATE TRIGGER user_runtime_state_session_owner_update
BEFORE UPDATE OF active_node_session_id ON user_runtime_state
WHEN NEW.active_node_session_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM node_sessions
    WHERE id = NEW.active_node_session_id AND user_id = NEW.user_id
  )
BEGIN
  SELECT RAISE(ABORT, 'active Node session belongs to another user');
END;

CREATE TRIGGER users_username_history_update
AFTER UPDATE OF username, username_normalized ON users
WHEN OLD.username_normalized IS NOT NEW.username_normalized
BEGIN
  INSERT INTO username_history (
    id, user_id, username, username_normalized, event_type, reason, created_at
  )
  SELECT lower(hex(randomblob(16))), OLD.id, OLD.username, OLD.username_normalized,
         'RELEASED',
         CASE WHEN NEW.status = 'DELETED' THEN 'ACCOUNT_DELETION' ELSE 'USER_CHANGE' END,
         NEW.updated_at
  WHERE OLD.username IS NOT NULL AND OLD.username_normalized IS NOT NULL;

  INSERT INTO username_history (
    id, user_id, username, username_normalized, event_type, reason, created_at
  )
  SELECT lower(hex(randomblob(16))), NEW.id, NEW.username, NEW.username_normalized,
         'CLAIMED', 'USER_CHANGE', NEW.updated_at
  WHERE NEW.username IS NOT NULL AND NEW.username_normalized IS NOT NULL;
END;

CREATE TRIGGER username_history_no_update
BEFORE UPDATE ON username_history
BEGIN
  SELECT RAISE(ABORT, 'username_history is append-only');
END;

CREATE TRIGGER username_history_no_delete
BEFORE DELETE ON username_history
BEGIN
  SELECT RAISE(ABORT, 'username_history is append-only');
END;

CREATE TRIGGER legal_acceptances_no_update
BEFORE UPDATE ON legal_acceptances
BEGIN
  SELECT RAISE(ABORT, 'legal_acceptances is append-only');
END;

CREATE TRIGGER legal_acceptances_no_delete
BEFORE DELETE ON legal_acceptances
BEGIN
  SELECT RAISE(ABORT, 'legal_acceptances is append-only');
END;

CREATE TRIGGER security_events_no_update
BEFORE UPDATE ON security_events
BEGIN
  SELECT RAISE(ABORT, 'security_events is append-only');
END;

CREATE TRIGGER security_events_no_delete
BEFORE DELETE ON security_events
BEGIN
  SELECT RAISE(ABORT, 'security_events is append-only');
END;
