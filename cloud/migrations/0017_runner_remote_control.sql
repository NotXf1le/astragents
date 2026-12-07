PRAGMA foreign_keys = ON;

ALTER TABLE user_runtime_state
  ADD COLUMN runner_control_revision INTEGER NOT NULL DEFAULT 0
  CHECK (runner_control_revision >= 0);

ALTER TABLE user_runtime_state
  ADD COLUMN runner_status_json TEXT
  CHECK (
    runner_status_json IS NULL
    OR (json_valid(runner_status_json) AND length(runner_status_json) <= 8192)
  );

ALTER TABLE user_runtime_state
  ADD COLUMN runner_status_revision INTEGER NOT NULL DEFAULT 0
  CHECK (runner_status_revision >= 0);

ALTER TABLE user_runtime_state
  ADD COLUMN runner_status_updated_at INTEGER;

CREATE TRIGGER user_runtime_runner_revisions_monotonic
BEFORE UPDATE OF runner_control_revision, runner_status_revision
ON user_runtime_state
WHEN NEW.runner_control_revision < OLD.runner_control_revision
  OR NEW.runner_status_revision < OLD.runner_status_revision
BEGIN
  SELECT RAISE(ABORT, 'runner revisions must be monotonic');
END;
CREATE TRIGGER user_runtime_runner_status_reset
AFTER UPDATE OF active_node_session_id, executor_epoch
ON user_runtime_state
WHEN NEW.active_node_session_id IS NOT OLD.active_node_session_id
  OR NEW.executor_epoch <> OLD.executor_epoch
BEGIN
  UPDATE user_runtime_state
  SET runner_status_json = NULL,
      runner_status_revision = runner_status_revision + 1,
      runner_status_updated_at = NULL
  WHERE user_id = NEW.user_id;
END;
CREATE TABLE runner_control_commands (
  command_id TEXT PRIMARY KEY
    CHECK (
      length(command_id) = 36
      AND command_id = lower(command_id)
      AND substr(command_id, 15, 1) = '4'
      AND substr(command_id, 20, 1) IN ('8', '9', 'a', 'b')
      AND command_id GLOB
        '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-4[0-9a-f][0-9a-f][0-9a-f]-[89ab][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
    ),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision > 0),
  kind TEXT NOT NULL CHECK (kind IN ('START', 'STOP')),
  target_node_session_id TEXT NOT NULL REFERENCES node_sessions(id) ON DELETE RESTRICT,
  target_executor_epoch INTEGER NOT NULL CHECK (target_executor_epoch >= 0),
  request_fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK (
    state IN ('PENDING', 'APPLIED', 'REJECTED', 'EXPIRED', 'SUPERSEDED')
  ),
  expires_at INTEGER,
  safe_outcome_code TEXT CHECK (
    safe_outcome_code IS NULL
    OR (
      length(safe_outcome_code) BETWEEN 1 AND 64
      AND safe_outcome_code NOT GLOB '*[^A-Z0-9_]*'
    )
  ),
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  UNIQUE (user_id, revision),
  CHECK (
    (kind = 'START' AND expires_at IS NOT NULL)
    OR (kind = 'STOP' AND expires_at IS NULL)
  ),
  CHECK (
    (state = 'PENDING' AND completed_at IS NULL AND safe_outcome_code IS NULL)
    OR (state <> 'PENDING' AND completed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX runner_control_commands_one_deliverable
  ON runner_control_commands(user_id)
  WHERE state = 'PENDING';

CREATE INDEX runner_control_commands_target_pending
  ON runner_control_commands(target_node_session_id, state, revision);

CREATE TRIGGER runner_control_commands_session_owner_insert
BEFORE INSERT ON runner_control_commands
WHEN NOT EXISTS (
  SELECT 1
  FROM node_sessions
  WHERE id = NEW.target_node_session_id AND user_id = NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'runner command session belongs to another user');
END;

CREATE TRIGGER runner_control_commands_identity_immutable
BEFORE UPDATE OF command_id, user_id, revision, kind, target_node_session_id,
  target_executor_epoch, request_fingerprint, expires_at, created_at
ON runner_control_commands
BEGIN
  SELECT RAISE(ABORT, 'runner command identity is immutable');
END;

CREATE TRIGGER runner_control_commands_terminal_immutable
BEFORE UPDATE OF state, safe_outcome_code, completed_at
ON runner_control_commands
WHEN OLD.state <> 'PENDING'
BEGIN
  SELECT RAISE(ABORT, 'terminal runner command is immutable');
END;

CREATE TRIGGER runner_control_commands_no_delete
BEFORE DELETE ON runner_control_commands
BEGIN
  SELECT RAISE(ABORT, 'runner commands are durable');
END;