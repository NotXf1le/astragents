PRAGMA foreign_keys = ON;

CREATE TABLE user_saved_results (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
  saved_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE INDEX user_saved_results_user_saved_idx
  ON user_saved_results(user_id, saved_at DESC, post_id);

CREATE TABLE user_activity_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (
    kind IN (
      'RESULT_PUBLISHED',
      'RESULT_INDEPENDENTLY_SUPPORTED',
      'RESULT_STATUS_CHANGED',
      'COMPUTER_AUTHORIZED',
      'COMPUTER_REVOKED'
    )
  ),
  post_id TEXT REFERENCES posts(id) ON DELETE RESTRICT,
  node_session_id TEXT REFERENCES node_sessions(id) ON DELETE RESTRICT,
  device_label TEXT,
  object_label TEXT,
  result_label TEXT CHECK (
    result_label IS NULL
    OR result_label IN ('LIKELY_ARTIFACT', 'KNOWN_OBJECT', 'WATCH', 'FOLLOW_UP_CANDIDATE')
  ),
  accepted_submission_count INTEGER
    CHECK (accepted_submission_count IS NULL OR accepted_submission_count >= 0),
  created_at INTEGER NOT NULL,
  CHECK (
    (
      kind IN ('RESULT_PUBLISHED', 'RESULT_INDEPENDENTLY_SUPPORTED', 'RESULT_STATUS_CHANGED')
      AND post_id IS NOT NULL
      AND node_session_id IS NULL
      AND device_label IS NULL
    )
    OR
    (
      kind IN ('COMPUTER_AUTHORIZED', 'COMPUTER_REVOKED')
      AND post_id IS NULL
      AND node_session_id IS NOT NULL
      AND device_label IS NOT NULL
    )
  )
);

CREATE INDEX user_activity_events_user_created_idx
  ON user_activity_events(user_id, created_at DESC, id DESC);

CREATE INDEX user_activity_events_user_sequence_idx
  ON user_activity_events(user_id, sequence DESC);

CREATE INDEX user_activity_events_post_idx
  ON user_activity_events(post_id, created_at DESC);

CREATE TABLE user_activity_cursors (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  through_sequence INTEGER NOT NULL CHECK (through_sequence >= 0),
  through_created_at INTEGER NOT NULL CHECK (through_created_at >= 0),
  through_event_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TRIGGER user_activity_events_no_update
BEFORE UPDATE ON user_activity_events
BEGIN
  SELECT RAISE(ABORT, 'user_activity_events is append-only');
END;

CREATE TRIGGER user_activity_events_no_delete
BEFORE DELETE ON user_activity_events
BEGIN
  SELECT RAISE(ABORT, 'user_activity_events is append-only');
END;

CREATE TRIGGER user_activity_cursors_monotonic
BEFORE UPDATE ON user_activity_cursors
WHEN NEW.through_sequence < OLD.through_sequence
  OR (
    NEW.through_sequence = OLD.through_sequence
    AND (
      NEW.through_created_at IS NOT OLD.through_created_at
      OR NEW.through_event_id IS NOT OLD.through_event_id
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'user activity cursor cannot move backwards');
END;

CREATE TRIGGER posts_activity_published_insert
AFTER INSERT ON posts
WHEN NEW.state = 'PUBLISHED'
BEGIN
  INSERT INTO user_activity_events (
    id, user_id, kind, post_id, node_session_id, device_label,
    object_label, result_label, accepted_submission_count, created_at
  )
  SELECT
    'published:' || NEW.id,
    NEW.author_user_id,
    'RESULT_PUBLISHED',
    NEW.id,
    NULL,
    NULL,
    object_rounds.source_object_id,
    json_extract(NEW.public_projection_json, '$.result'),
    object_rounds.accepted_submission_count,
    NEW.created_at
  FROM object_rounds
  WHERE object_rounds.id = NEW.object_round_id;
END;

CREATE TRIGGER posts_activity_published_update
AFTER UPDATE OF state ON posts
WHEN OLD.state <> 'PUBLISHED' AND NEW.state = 'PUBLISHED'
BEGIN
  INSERT OR IGNORE INTO user_activity_events (
    id, user_id, kind, post_id, node_session_id, device_label,
    object_label, result_label, accepted_submission_count, created_at
  )
  SELECT
    'published:' || NEW.id,
    NEW.author_user_id,
    'RESULT_PUBLISHED',
    NEW.id,
    NULL,
    NULL,
    object_rounds.source_object_id,
    json_extract(NEW.public_projection_json, '$.result'),
    object_rounds.accepted_submission_count,
    NEW.updated_at
  FROM object_rounds
  WHERE object_rounds.id = NEW.object_round_id;
END;

CREATE TRIGGER consensus_activity_independent_support
AFTER INSERT ON consensus_snapshots
WHEN NEW.state = 'COMMUNITY_CONSENSUS'
  AND NOT EXISTS (
    SELECT 1
    FROM consensus_snapshots previous
    WHERE previous.object_round_id = NEW.object_round_id
      AND previous.snapshot_version < NEW.snapshot_version
      AND previous.state = 'COMMUNITY_CONSENSUS'
  )
BEGIN
  INSERT OR IGNORE INTO user_activity_events (
    id, user_id, kind, post_id, node_session_id, device_label,
    object_label, result_label, accepted_submission_count, created_at
  )
  SELECT
    'supported:' || NEW.id || ':' || posts.id,
    posts.author_user_id,
    'RESULT_INDEPENDENTLY_SUPPORTED',
    posts.id,
    NULL,
    NULL,
    object_rounds.source_object_id,
    NEW.resulting_status,
    object_rounds.accepted_submission_count,
    NEW.created_at
  FROM posts
  JOIN object_rounds ON object_rounds.id = posts.object_round_id
  WHERE posts.object_round_id = NEW.object_round_id
    AND posts.state = 'PUBLISHED';
END;

CREATE TRIGGER consensus_activity_status_changed
AFTER INSERT ON consensus_snapshots
WHEN NEW.resulting_status IN ('LIKELY_ARTIFACT', 'KNOWN_OBJECT', 'WATCH', 'FOLLOW_UP_CANDIDATE')
  AND EXISTS (
    SELECT 1
    FROM consensus_snapshots previous
    WHERE previous.object_round_id = NEW.object_round_id
      AND previous.snapshot_version = NEW.snapshot_version - 1
      AND previous.resulting_status IN (
        'LIKELY_ARTIFACT', 'KNOWN_OBJECT', 'WATCH', 'FOLLOW_UP_CANDIDATE'
      )
      AND previous.resulting_status IS NOT NEW.resulting_status
  )
BEGIN
  INSERT OR IGNORE INTO user_activity_events (
    id, user_id, kind, post_id, node_session_id, device_label,
    object_label, result_label, accepted_submission_count, created_at
  )
  SELECT
    'status:' || NEW.id || ':' || posts.id,
    posts.author_user_id,
    'RESULT_STATUS_CHANGED',
    posts.id,
    NULL,
    NULL,
    object_rounds.source_object_id,
    NEW.resulting_status,
    object_rounds.accepted_submission_count,
    NEW.created_at
  FROM posts
  JOIN object_rounds ON object_rounds.id = posts.object_round_id
  WHERE posts.object_round_id = NEW.object_round_id
    AND posts.state = 'PUBLISHED';
END;

CREATE TRIGGER node_sessions_activity_authorized
AFTER INSERT ON node_sessions
WHEN NEW.status = 'ACTIVE'
BEGIN
  INSERT INTO user_activity_events (
    id, user_id, kind, post_id, node_session_id, device_label,
    object_label, result_label, accepted_submission_count, created_at
  ) VALUES (
    'computer-authorized:' || NEW.id,
    NEW.user_id,
    'COMPUTER_AUTHORIZED',
    NULL,
    NEW.id,
    NEW.device_label,
    NULL,
    NULL,
    NULL,
    NEW.created_at
  );
END;

CREATE TRIGGER node_sessions_activity_revoked
AFTER UPDATE OF status ON node_sessions
WHEN OLD.status = 'ACTIVE' AND NEW.status IN ('REVOKED', 'EXPIRED')
BEGIN
  INSERT OR IGNORE INTO user_activity_events (
    id, user_id, kind, post_id, node_session_id, device_label,
    object_label, result_label, accepted_submission_count, created_at
  ) VALUES (
    'computer-revoked:' || NEW.id,
    NEW.user_id,
    'COMPUTER_REVOKED',
    NULL,
    NEW.id,
    NEW.device_label,
    NULL,
    NULL,
    NULL,
    COALESCE(NEW.revoked_at, NEW.last_seen_at)
  );
END;

-- Existing publications remain visible in Activity, but the migration establishes
-- each existing account's cursor after the backfill so historical rows do not
-- suddenly appear unread.
INSERT OR IGNORE INTO user_activity_events (
  id, user_id, kind, post_id, node_session_id, device_label,
  object_label, result_label, accepted_submission_count, created_at
)
SELECT
  'published:' || posts.id,
  posts.author_user_id,
  'RESULT_PUBLISHED',
  posts.id,
  NULL,
  NULL,
  object_rounds.source_object_id,
  json_extract(posts.public_projection_json, '$.result'),
  object_rounds.accepted_submission_count,
  posts.created_at
FROM posts
JOIN object_rounds ON object_rounds.id = posts.object_round_id
WHERE posts.state = 'PUBLISHED';

INSERT INTO user_activity_cursors (
  user_id, through_sequence, through_created_at, through_event_id, updated_at
)
SELECT
  users.id,
  COALESCE((
    SELECT events.sequence
    FROM user_activity_events events
    WHERE events.user_id = users.id
    ORDER BY events.sequence DESC
    LIMIT 1
  ), 0),
  COALESCE((
    SELECT events.created_at
    FROM user_activity_events events
    WHERE events.user_id = users.id
    ORDER BY events.sequence DESC
    LIMIT 1
  ), 0),
  COALESCE((
    SELECT events.id
    FROM user_activity_events events
    WHERE events.user_id = users.id
    ORDER BY events.sequence DESC
    LIMIT 1
  ), ''),
  unixepoch()
FROM users;
