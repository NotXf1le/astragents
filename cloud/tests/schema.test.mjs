import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { SqliteD1Database, applyMigrations } from "./support/sqlite-d1.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.resolve(HERE, "../migrations");
const NOW = 1_800_000_000;

function setup() {
  const db = new SqliteD1Database();
  applyMigrations(db, MIGRATIONS, 18);
  return db;
}

function setupThroughMigration(lastMigration) {
  const db = new SqliteD1Database();
  const files = fs.readdirSync(MIGRATIONS)
    .filter((name) => /^\d+_.+\.sql$/u.test(name) && name <= lastMigration)
    .sort();
  for (const file of files) {
    db.database.exec(fs.readFileSync(path.join(MIGRATIONS, file), "utf8"));
  }
  return db;
}

function insertUser(db, id, username) {
  db.database.prepare(`
    INSERT INTO users (
      id, status, username, username_normalized, username_changed_at,
      calibration_score, completed_count, consensus_contribution_count,
      row_version, created_at, updated_at, deleted_at
    ) VALUES (?, 'ACTIVE', ?, ?, ?, 1.0, 0, 0, 1, ?, ?, NULL)
  `).run(id, username, username, NOW, NOW, NOW);
  db.database.prepare(`
    INSERT INTO user_profiles (user_id, display_name, palette_json, updated_at)
    VALUES (?, ?, '["#ff765c","#7148db","#ffd85f"]', ?)
  `).run(id, username, NOW);
  db.database.prepare(`
    INSERT INTO user_runtime_state (
      user_id, active_node_session_id, executor_epoch, executor_lease_expires_at, updated_at
    ) VALUES (?, NULL, 0, NULL, ?)
  `).run(id, NOW);
}

function insertNodeSession(db, userId, suffix) {
  const pairingId = `pairing-${suffix}`;
  const sessionId = `session-${suffix}`;
  db.database.prepare(`
    INSERT INTO node_pairings (
      id, device_code_hash, user_code, device_label, platform, client_version,
      status, approved_user_id, created_ip_hash, created_at, approved_at,
      consumed_at, expires_at
    ) VALUES (?, ?, ?, 'PC', 'WINDOWS', '0.3.0', 'CONSUMED', ?, NULL, ?, ?, ?, ?)
  `).run(pairingId, `device-${suffix}`, `CODE-${suffix}`, userId, NOW, NOW, NOW, NOW + 600);
  db.database.prepare(`
    INSERT INTO node_sessions (
      id, user_id, pairing_id, device_label, platform, client_version,
      refresh_token_hash, token_version, status, created_at, last_seen_at,
      refresh_expires_at, revoked_at
    ) VALUES (?, ?, ?, 'PC', 'WINDOWS', '0.3.0', ?, 1, 'ACTIVE', ?, ?, ?, NULL)
  `).run(sessionId, userId, pairingId, `refresh-${suffix}`, NOW, NOW, NOW + 100_000);
  return sessionId;
}

function insertArtifact(db, hash, kind, byteLength = 1) {
  db.database.prepare(`
    INSERT INTO artifacts (sha256, storage_key, artifact_kind, media_type, byte_length, created_at)
    VALUES (?, ?, ?, 'application/json', ?, ?)
  `).run(hash, `artifacts/${hash}`, kind, byteLength, NOW);
}

function insertRound(db, suffix, sourceObjectId, objectFingerprint = null) {
  insertArtifact(db, `receipt-${suffix}`, "SOURCE_RECEIPT");
  insertArtifact(db, `snapshot-${suffix}`, "SOURCE_SNAPSHOT");
  insertArtifact(db, `archive-${suffix}`, "PACKET_ARCHIVE");
  insertArtifact(db, `manifest-${suffix}`, "PACKET_MANIFEST");
  insertArtifact(db, `sso-evidence-${suffix}`, "SSO_EVIDENCE");
  insertArtifact(db, `sso-summary-${suffix}`, "SSO_SUMMARY");
  insertArtifact(db, `protocol-${suffix}`, "PROTOCOL_MANIFEST");
  const receiptId = `receipt-row-${suffix}`;
  const roundId = `round-${suffix}`;
  db.database.prepare(`
    INSERT INTO source_receipts (
      id, source, survey, source_object_id, object_fingerprint, trigger_candid, trigger_jd,
      query_window_start_jd, query_window_end_jd, live_filter_version,
      live_filter_sha256, protocol_version, receipt_artifact_sha256,
      snapshot_artifact_sha256, fetched_at, created_at
    ) VALUES (?, 'BABAMUL', 'ZTF', ?, ?, ?, 2460000.5, 2459999.5, 2460000.5,
              'live-v1', 'filter-hash', 'live-sso-v2', ?, ?, ?, ?)
  `).run(receiptId, sourceObjectId, objectFingerprint, `candid-${suffix}`, `receipt-${suffix}`, `snapshot-${suffix}`, NOW, NOW);
  db.database.prepare(`
    INSERT INTO object_rounds (
      id, source_receipt_id, source, survey, source_object_id, object_fingerprint, protocol_version,
      state, introduced_by_user_id, first_valid_analysis_by_user_id,
      accepted_submission_count, created_at, closed_at, invalidation_reason
    ) VALUES (?, ?, 'BABAMUL', 'ZTF', ?, ?, 'live-sso-v2', 'ACTIVE', NULL, NULL, 0, ?, NULL, NULL)
  `).run(roundId, receiptId, sourceObjectId, objectFingerprint, NOW);
  db.database.prepare(`
    INSERT INTO scientific_bundles (
      object_round_id, packet_id, packet_content_sha256, packet_archive_sha256,
      packet_manifest_sha256, sso_evidence_sha256, sso_summary_sha256,
      protocol_manifest_sha256, state, created_at, invalidated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'READY', ?, NULL)
  `).run(
    roundId,
    `packet-${suffix}`,
    `content-${suffix}`,
    `archive-${suffix}`,
    `manifest-${suffix}`,
    `sso-evidence-${suffix}`,
    `sso-summary-${suffix}`,
    `protocol-${suffix}`,
    NOW,
  );
  if (db.database.prepare(`
    SELECT 1 AS present FROM sqlite_master
    WHERE type = 'table' AND name = 'object_round_order'
  `).get()) {
    db.database.prepare(`
      INSERT INTO object_round_order (object_round_id) VALUES (?)
    `).run(roundId);
  }
  return { receiptId, roundId, packetHash: `content-${suffix}` };
}

test("scientific inputs and consensus snapshots are immutable", (t) => {
  const db = setup();
  t.after(() => db.close());
  const round = insertRound(db, "a", "ZTF-A");

  assert.throws(() => db.database.prepare("UPDATE source_receipts SET source_object_id = 'tampered' WHERE id = ?")
    .run(round.receiptId), /immutable/u);

  insertArtifact(db, "consensus-a", "CONSENSUS_SNAPSHOT");
  db.database.prepare(`
    INSERT INTO consensus_snapshots (
      id, object_round_id, snapshot_version, engine_version, state, resulting_status,
      confidence_score, included_submission_ids_json, included_report_hashes_json,
      weights_json, snapshot_artifact_sha256, created_at
    ) VALUES ('consensus-row-a', ?, 1, 'engine-v1', 'NEEDS_MORE', NULL, NULL,
              '[]', '[]', '[]', 'consensus-a', ?)
  `).run(round.roundId, NOW);
  assert.throws(() => db.database.prepare("DELETE FROM consensus_snapshots WHERE id = 'consensus-row-a'").run(), /immutable/u);
  assert.throws(() => db.database.prepare("UPDATE scientific_bundles SET packet_id = 'tampered' WHERE object_round_id = ?")
    .run(round.roundId), /immutable/u);
});

test("published result projections are write-once display derivatives", (t) => {
  const db = setup();
  t.after(() => db.close());
  const column = db.database.prepare(`
    SELECT name
    FROM pragma_table_info('posts')
    WHERE name = 'public_projection_json'
  `).get();
  assert.equal(column.name, "public_projection_json");
  const trigger = db.database.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'trigger' AND name = 'posts_public_projection_immutable'
  `).get();
  assert.equal(trigger.name, "posts_public_projection_immutable");
});

test("existing accepted publications become community analyses without rerunning science", (t) => {
  const db = setupThroughMigration("0011_object_posts_and_analysis_labels.sql");
  t.after(() => db.close());
  insertUser(db, "user-backfill", "backfill_user");
  const sessionId = insertNodeSession(db, "user-backfill", "backfill");
  const fingerprint = "b".repeat(64);
  const round = insertRound(db, "backfill", "ZTF-BACKFILL", fingerprint);
  for (const [hash, kind] of [
    ["reasoner-backfill", "REASONER_OUTPUT"],
    ["tool-backfill", "TOOL_LOG"],
    ["canonical-backfill", "CANONICAL_REPORT"],
    ["completion-backfill", "COMPLETION_MARKER"],
  ]) {
    insertArtifact(db, hash, kind);
  }
  db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES (
      'assignment-backfill', 'user-backfill', ?, ?, ?,
      'cloud-analysis-protocol-v2', 'RESEARCH', 'SUBMITTED',
      'assignment-backfill-idem', ?, ?, ?, NULL
    )
  `).run(sessionId, round.roundId, round.packetHash, NOW - 10, NOW + 100, NOW);
  db.database.prepare(`
    INSERT INTO submissions (
      id, assignment_id, user_id, object_round_id, protocol_version,
      packet_content_sha256, reasoner_output_sha256, tool_log_sha256,
      proposed_report_sha256, canonical_report_sha256, completion_marker_sha256,
      validation_state, validation_code, model_claimed, reasoning_effort_claimed,
      node_version, codex_version, prompt_version_claimed,
      calibration_score_snapshot, consensus_weight, submitted_at, validated_at,
      invalidated_at, submission_idempotency_key, public_result_label
    ) VALUES (
      'submission-backfill', 'assignment-backfill', 'user-backfill', ?,
      'cloud-analysis-protocol-v2', ?, 'reasoner-backfill', 'tool-backfill', NULL,
      'canonical-backfill', 'completion-backfill', 'ACCEPTED', 'PASS',
      'gpt-5.6-sol', 'xhigh', '0.4.0-alpha.1', '0.1.0', 'prompt-v1',
      1.0, 1.0, ?, ?, NULL, 'submission-backfill-idem', NULL
    )
  `).run(round.roundId, round.packetHash, NOW, NOW);
  db.database.prepare(`
    INSERT INTO posts (
      id, submission_id, author_user_id, object_round_id, state,
      public_projection_json, created_at, updated_at,
      object_fingerprint, current_object_round_id
    ) VALUES (
      'post-backfill', 'submission-backfill', 'user-backfill', ?, 'PUBLISHED',
      '{"schemaVersion":"cloud-public-result-projection-v1","result":"WATCH"}',
      ?, ?, NULL, NULL
    )
  `).run(round.roundId, NOW, NOW);

  db.database.exec(fs.readFileSync(
    path.join(MIGRATIONS, "0012_backfill_existing_community_posts.sql"),
    "utf8",
  ));

  assert.deepEqual({ ...db.database.prepare(`
    SELECT submissions.public_result_label, posts.object_fingerprint,
           posts.current_object_round_id
    FROM submissions
    JOIN posts ON posts.submission_id = submissions.id
    WHERE submissions.id = 'submission-backfill'
  `).get() }, {
    public_result_label: "WATCH",
    object_fingerprint: fingerprint,
    current_object_round_id: round.roundId,
  });
  assert.throws(() => db.database.prepare(`
    UPDATE posts
    SET object_fingerprint = ?
    WHERE id = 'post-backfill'
  `).run("c".repeat(64)), /published post identity is immutable/u);

  for (const file of fs.readdirSync(MIGRATIONS).filter(name => name > "0012_backfill_existing_community_posts.sql" && name < "0036_retire_windows_publications.sql").sort()) {
    db.database.exec(fs.readFileSync(path.join(MIGRATIONS, file), "utf8"));
  }
  db.database.prepare("INSERT INTO web_research_jobs(id,user_id,request_key,phase,snapshot,max_model_calls,created_at,updated_at) VALUES('current-web','user-backfill','request-current-web','QUEUED','{}',5,?,?)").run(NOW,NOW);
  const beforeCredits=db.database.prepare("SELECT * FROM web_research_credits").all();
  const beforeJob=db.database.prepare("SELECT * FROM web_research_jobs").all();
  db.database.prepare("INSERT INTO user_saved_results(user_id,post_id,saved_at) VALUES('user-backfill','post-backfill',?)").run(NOW);
  db.database.exec(fs.readFileSync(path.join(MIGRATIONS, "0036_retire_windows_publications.sql"), "utf8"));
  assert.equal(db.database.prepare("SELECT state FROM posts WHERE id='post-backfill'").get().state,'HIDDEN_BY_ADMIN');
  assert.throws(()=>db.database.exec("UPDATE posts SET state='PUBLISHED' WHERE id='post-backfill'"),/WINDOWS_PUBLICATIONS_RETIRED/);
  assert.equal(db.database.prepare("SELECT COUNT(*) AS count FROM user_saved_results").get().count,0);
  assert.deepEqual(db.database.prepare("SELECT * FROM web_research_credits").all(),beforeCredits);
  assert.deepEqual(db.database.prepare("SELECT * FROM web_research_jobs").all(),beforeJob);
  assert.equal(db.database.prepare("SELECT COUNT(*) AS count FROM submissions WHERE id='submission-backfill'").get().count,1);
  assert.deepEqual(db.database.prepare("PRAGMA foreign_key_check").all(),[]);
});

test("multiwavelength artifact bindings enforce the aggregate 128 MiB boundary atomically", (t) => {
  const db = setup();
  t.after(() => db.close());
  insertUser(db, "user-mw-bound", "mw_bound_user");
  const session = insertNodeSession(db, "user-mw-bound", "mw-bound");
  const round = insertRound(db, "mw-bound", "ZTF-MW-BOUND");
  db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES ('assignment-mw-bound', 'user-mw-bound', ?, ?, ?,
              'cloud-analysis-protocol-v2', 'RESEARCH', 'OPEN',
              'mw-bound-idem', ?, ?, NULL, NULL)
  `).run(session, round.roundId, round.packetHash, NOW, NOW + 1800);
  insertArtifact(db, "mw-bound-x", "REASONER_OUTPUT", 64 * 1024 * 1024);
  insertArtifact(db, "mw-bound-ir", "REASONER_OUTPUT", 64 * 1024 * 1024);
  insertArtifact(db, "mw-bound-uv", "REASONER_OUTPUT", 1);
  const insertBinding = db.database.prepare(`
    INSERT INTO assignment_scientific_artifacts (
      assignment_id, user_id, node_session_id, artifact_sha256,
      role, domain, submission_id, created_at, sealed_at
    ) VALUES ('assignment-mw-bound', 'user-mw-bound', ?, ?,
              'MULTIWAVELENGTH_EVIDENCE', ?, NULL, ?, NULL)
  `);
  insertBinding.run(session, "mw-bound-x", "X_RAY", NOW);
  insertBinding.run(session, "mw-bound-ir", "INFRARED", NOW);
  assert.throws(
    () => insertBinding.run(session, "mw-bound-uv", "ULTRAVIOLET", NOW),
    /exceeds 128 MiB/u,
  );
  assert.equal(db.database.prepare(`
    SELECT COUNT(*) AS count
    FROM assignment_scientific_artifacts
    WHERE assignment_id = 'assignment-mw-bound'
  `).get().count, 2);
});

test("saved results and account activity are durable, append-only, and cursor-monotonic", (t) => {
  const db = setupThroughMigration("0008_public_result_projection_cache.sql");
  t.after(() => db.close());
  insertUser(db, "user-activity", "activity_user");
  const sessionId = insertNodeSession(db, "user-activity", "activity");
  const round = insertRound(db, "activity", "ZTF-ACTIVITY");
  for (const [hash, kind] of [
    ["reasoner-activity", "REASONER_OUTPUT"],
    ["tool-activity", "TOOL_LOG"],
    ["canonical-activity", "CANONICAL_REPORT"],
    ["completion-activity", "COMPLETION_MARKER"],
  ]) {
    insertArtifact(db, hash, kind);
  }
  db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES (
      'assignment-activity', 'user-activity', ?, ?, ?, 'live-sso-v2',
      'RESEARCH', 'SUBMITTED', 'activity-idem', ?, ?, ?, NULL
    )
  `).run(sessionId, round.roundId, round.packetHash, NOW - 10, NOW + 100, NOW);
  db.database.prepare(`
    INSERT INTO submissions (
      id, assignment_id, user_id, object_round_id, protocol_version,
      packet_content_sha256, reasoner_output_sha256, tool_log_sha256,
      proposed_report_sha256, canonical_report_sha256, completion_marker_sha256,
      validation_state, validation_code, model_claimed, reasoning_effort_claimed,
      node_version, codex_version, prompt_version_claimed,
      calibration_score_snapshot, consensus_weight, submitted_at, validated_at,
      invalidated_at, submission_idempotency_key
    ) VALUES (
      'submission-activity', 'assignment-activity', 'user-activity', ?,
      'live-sso-v2', ?, 'reasoner-activity', 'tool-activity', NULL,
      'canonical-activity', 'completion-activity', 'ACCEPTED', 'PASS',
      'gpt-5.6-sol', 'xhigh', '0.3.0', '0.1.0', 'prompt-v1',
      1.0, 1.0, ?, ?, NULL, 'submission-activity-idem'
    )
  `).run(round.roundId, round.packetHash, NOW, NOW);
  db.database.prepare(`
    UPDATE object_rounds
    SET accepted_submission_count = 1, first_valid_analysis_by_user_id = 'user-activity'
    WHERE id = ?
  `).run(round.roundId);
  db.database.prepare(`
    INSERT INTO posts (
      id, submission_id, author_user_id, object_round_id, state,
      public_projection_json, created_at, updated_at
    ) VALUES (
      'post-activity', 'submission-activity', 'user-activity', ?, 'PUBLISHED',
      '{"schemaVersion":"cloud-public-result-projection-v1","result":"WATCH"}',
      ?, ?
    )
  `).run(round.roundId, NOW, NOW);

  db.database.exec(fs.readFileSync(
    path.join(MIGRATIONS, "0009_account_saved_activity.sql"),
    "utf8",
  ));

  const publication = db.database.prepare(`
    SELECT id, kind, object_label, result_label
    FROM user_activity_events
    WHERE user_id = 'user-activity'
  `).get();
  assert.deepEqual({ ...publication }, {
    id: "published:post-activity",
    kind: "RESULT_PUBLISHED",
    object_label: "ZTF-ACTIVITY",
    result_label: "WATCH",
  });
  const cursor = db.database.prepare(`
    SELECT through_sequence, through_created_at, through_event_id
    FROM user_activity_cursors
    WHERE user_id = 'user-activity'
  `).get();
  assert.deepEqual({ ...cursor }, {
    through_sequence: 1,
    through_created_at: NOW,
    through_event_id: "published:post-activity",
  });
  assert.equal(db.database.prepare(`
    SELECT COUNT(*) AS count
    FROM user_activity_events event
    JOIN user_activity_cursors cursor ON cursor.user_id = event.user_id
    WHERE event.user_id = 'user-activity'
      AND event.sequence > cursor.through_sequence
  `).get().count, 0, "backfilled publications start read for existing accounts");

  db.database.prepare(`
    INSERT INTO user_activity_events (
      id, user_id, kind, post_id, node_session_id, device_label,
      object_label, result_label, accepted_submission_count, created_at
    ) VALUES (
      'aaaa-late-same-second', 'user-activity', 'COMPUTER_AUTHORIZED',
      NULL, ?, 'PC', NULL, NULL, NULL, ?
    )
  `).run(sessionId, NOW);
  assert.equal(db.database.prepare(`
    SELECT COUNT(*) AS count
    FROM user_activity_events event
    JOIN user_activity_cursors cursor ON cursor.user_id = event.user_id
    WHERE event.user_id = 'user-activity'
      AND event.sequence > cursor.through_sequence
  `).get().count, 1, "a later same-second event with a lower lexical id remains unread");
  db.database.prepare(`
    UPDATE user_activity_cursors
    SET through_sequence = 2, through_created_at = ?,
        through_event_id = 'aaaa-late-same-second', updated_at = ?
    WHERE user_id = 'user-activity'
  `).run(NOW, NOW + 1);
  assert.throws(() => db.database.prepare(`
    UPDATE user_activity_cursors
    SET through_sequence = 1, through_created_at = ?,
        through_event_id = 'published:post-activity', updated_at = ?
    WHERE user_id = 'user-activity'
  `).run(NOW, NOW + 2), /cannot move backwards/u);

  assert.throws(() => db.database.prepare(`
    UPDATE user_activity_events SET device_label = 'changed'
    WHERE id = 'aaaa-late-same-second'
  `).run(), /append-only/u);
  assert.throws(() => db.database.prepare(`
    DELETE FROM user_activity_events WHERE id = 'aaaa-late-same-second'
  `).run(), /append-only/u);

  insertArtifact(db, "consensus-activity-1", "CONSENSUS_SNAPSHOT");
  insertArtifact(db, "consensus-activity-2", "CONSENSUS_SNAPSHOT");
  insertArtifact(db, "consensus-activity-3", "CONSENSUS_SNAPSHOT");
  const insertConsensus = db.database.prepare(`
    INSERT INTO consensus_snapshots (
      id, object_round_id, snapshot_version, engine_version, state, resulting_status,
      confidence_score, included_submission_ids_json, included_report_hashes_json,
      weights_json, snapshot_artifact_sha256, created_at
    ) VALUES (?, ?, ?, 'engine-v1', ?, ?, 0.9, '[]', '[]', '[]', ?, ?)
  `);
  insertConsensus.run(
    "consensus-activity-1",
    round.roundId,
    1,
    "COMMUNITY_CONSENSUS",
    "WATCH",
    "consensus-activity-1",
    NOW + 2,
  );
  insertConsensus.run(
    "consensus-activity-2",
    round.roundId,
    2,
    "COMMUNITY_CONSENSUS",
    "KNOWN_OBJECT",
    "consensus-activity-2",
    NOW + 3,
  );
  insertConsensus.run(
    "consensus-activity-3",
    round.roundId,
    3,
    "NEEDS_MORE",
    "KNOWN_OBJECT",
    "consensus-activity-3",
    NOW + 4,
  );
  assert.deepEqual(
    db.database.prepare(`
      SELECT kind, result_label
      FROM user_activity_events
      WHERE post_id = 'post-activity' AND kind <> 'RESULT_PUBLISHED'
      ORDER BY created_at, id
    `).all().map((row) => ({ ...row })),
    [
      { kind: "RESULT_INDEPENDENTLY_SUPPORTED", result_label: "WATCH" },
      { kind: "RESULT_STATUS_CHANGED", result_label: "KNOWN_OBJECT" },
    ],
    "a supported label change is recorded once, while a state-only change is not",
  );

  db.database.prepare(`
    INSERT INTO user_saved_results (user_id, post_id, saved_at)
    VALUES ('user-activity', 'post-activity', ?)
  `).run(NOW);
  assert.throws(() => db.database.prepare(`
    INSERT INTO user_saved_results (user_id, post_id, saved_at)
    VALUES ('user-activity', 'post-activity', ?)
  `).run(NOW + 1), /UNIQUE constraint failed/u);
});

test("cutover schema keeps protocol, assignment events, legacy imports, and policy evaluations append-only", (t) => {
  const db = setup();
  t.after(() => db.close());
  insertUser(db, "user-cutover", "cutover_user");
  const session = insertNodeSession(db, "user-cutover", "cutover");
  const round = insertRound(db, "cutover", "ZTF-CUTOVER");

  db.database.prepare(`
    INSERT INTO protocol_releases (
      analysis_protocol_version, protocol_manifest_sha256, pipeline_package_version,
      required_model, reasoning_effort, created_at
    ) VALUES ('live-sso-cloud-v1', 'protocol-cutover', '0.2.0', 'gpt-5.6-sol', 'xhigh', ?)
  `).run(NOW);
  assert.throws(() => db.database.prepare(`
    UPDATE protocol_releases SET required_model = 'fallback'
    WHERE analysis_protocol_version = 'live-sso-cloud-v1'
  `).run(), /append-only/u);

  db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES ('assignment-cutover', 'user-cutover', ?, ?, ?, 'live-sso-v2',
              'RESEARCH', 'OPEN', 'cutover-idem', ?, ?, NULL, NULL)
  `).run(session, round.roundId, round.packetHash, NOW, NOW + 1800);
  db.database.prepare(`
    INSERT INTO assignment_events (
      id, assignment_id, event_type, actor_kind, actor_id, metadata_json, created_at
    ) VALUES ('event-cutover', 'assignment-cutover', 'ISSUED', 'SYSTEM', NULL, '{}', ?)
  `).run(NOW);
  assert.throws(() => db.database.prepare("DELETE FROM assignment_events WHERE id = 'event-cutover'").run(), /append-only/u);

  insertArtifact(db, "canonical-cutover", "CANONICAL_REPORT");
  insertArtifact(db, "completion-cutover", "COMPLETION_MARKER");
  db.database.prepare(`
    INSERT INTO legacy_imports (
      id, user_id, packet_id, candid, protocol_version, report_sha256,
      completion_marker_sha256, manifest_sha256, manifest_storage_key,
      origin, consensus_eligible, imported_at
    ) VALUES ('legacy-cutover', 'user-cutover', 'agpkt_aaaaaaaaaaaaaaaa', '1',
              'legacy-v1', 'canonical-cutover', 'completion-cutover', ?, ?,
              'LEGACY_LOCAL', 0, ?)
  `).run("f".repeat(64), "legacy/f.json", NOW);
  assert.throws(() => db.database.prepare("DELETE FROM legacy_imports WHERE id = 'legacy-cutover'").run(), /append-only/u);
});

test("database constraints enforce one open assignment and never expose the same source object twice to a user", (t) => {
  const db = setup();
  t.after(() => db.close());
  insertUser(db, "user-a", "user_a");
  insertUser(db, "user-b", "user_b");
  const sessionA = insertNodeSession(db, "user-a", "a");
  const sessionB = insertNodeSession(db, "user-b", "b");
  const first = insertRound(db, "first", "ZTF-SAME");
  const second = insertRound(db, "second", "ZTF-SAME");

  db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES ('assignment-1', 'user-a', ?, ?, ?, 'live-sso-v2', 'RESEARCH',
              'OPEN', 'idem-1', ?, ?, NULL, NULL)
  `).run(sessionA, first.roundId, first.packetHash, NOW, NOW + 1800);

  assert.throws(() => db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES ('assignment-2', 'user-a', ?, ?, ?, 'live-sso-v2', 'RESEARCH',
              'OPEN', 'idem-2', ?, ?, NULL, NULL)
  `).run(sessionA, second.roundId, second.packetHash, NOW, NOW + 1800), /UNIQUE constraint failed/u);

  assert.throws(() => db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES ('assignment-3', 'user-b', ?, ?, ?, 'live-sso-v2', 'RESEARCH',
              'OPEN', 'idem-3', ?, ?, NULL, NULL)
  `).run(sessionB, first.roundId, first.packetHash, NOW, NOW + 1800), /UNIQUE constraint failed/u);

  db.database.prepare(`
    INSERT INTO user_object_exposures (
      user_id, source, survey, source_object_id, first_object_round_id,
      first_assignment_id, exposed_at
    ) VALUES ('user-a', 'BABAMUL', 'ZTF', 'ZTF-SAME', ?, 'assignment-1', ?)
  `).run(first.roundId, NOW);

  db.database.prepare("UPDATE assignments SET state = 'EXPIRED', closed_at = ? WHERE id = 'assignment-1'")
    .run(NOW + 1800);
  const expiryEvent = db.database.prepare(`
    SELECT event_type, actor_kind
    FROM assignment_events
    WHERE assignment_id = 'assignment-1' AND event_type = 'EXPIRED'
  `).get();
  assert.equal(expiryEvent.event_type, "EXPIRED");
  assert.equal(expiryEvent.actor_kind, "SYSTEM");
  db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES ('assignment-4', 'user-a', ?, ?, ?, 'live-sso-v2', 'RESEARCH',
              'OPEN', 'idem-4', ?, ?, NULL, NULL)
  `).run(sessionA, second.roundId, second.packetHash, NOW + 1801, NOW + 3601);

  assert.throws(() => db.database.prepare(`
    INSERT INTO user_object_exposures (
      user_id, source, survey, source_object_id, first_object_round_id,
      first_assignment_id, exposed_at
    ) VALUES ('user-a', 'BABAMUL', 'ZTF', 'ZTF-SAME', ?, 'assignment-4', ?)
  `).run(second.roundId, NOW + 1801), /UNIQUE constraint failed/u);
});

test("assignment start migration backfills populated OPEN rows without starting them", (t) => {
  const db = setupThroughMigration("0012_backfill_existing_community_posts.sql");
  t.after(() => db.close());
  insertUser(db, "user-migration", "migration_user");
  const session = insertNodeSession(db, "user-migration", "migration");
  const round = insertRound(db, "migration", "ZTF-MIGRATION");
  db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES ('assignment-migration', 'user-migration', ?, ?, ?, 'live-sso-v2',
              'RESEARCH', 'OPEN', 'migration-idem', ?, ?, NULL, NULL)
  `).run(session, round.roundId, round.packetHash, NOW, NOW + 600);

  for (const index of [1, 2, 3, 4]) {
    insertArtifact(db, `reasoner-migration-${index}`, "REASONER_OUTPUT");
    insertArtifact(db, `tool-migration-${index}`, "TOOL_LOG");
    db.database.prepare(`
      INSERT INTO assignments (
        id, user_id, node_session_id, object_round_id, packet_content_sha256,
        protocol_version, assignment_kind, state, idempotency_key,
        issued_at, expires_at, closed_at, rejection_reason
      ) VALUES (?, 'user-migration', ?, ?, ?, 'live-sso-v2',
                'RESEARCH', 'SUBMITTED', ?, ?, ?, ?, NULL)
    `).run(
      `assignment-migration-${index}`,
      session,
      round.roundId,
      round.packetHash,
      `migration-idem-${index}`,
      NOW - 20 + index,
      NOW + 100 + index,
      NOW - 10 + index,
    );
  }
  for (const index of [1, 2, 3]) {
    db.database.prepare(`
      INSERT INTO submissions (
        id, assignment_id, user_id, object_round_id, protocol_version,
        packet_content_sha256, reasoner_output_sha256, tool_log_sha256,
        proposed_report_sha256, canonical_report_sha256, completion_marker_sha256,
        validation_state, validation_code, model_claimed, reasoning_effort_claimed,
        node_version, codex_version, prompt_version_claimed,
        calibration_score_snapshot, consensus_weight, submitted_at, validated_at,
        invalidated_at, submission_idempotency_key
      ) VALUES (?, ?, 'user-migration', ?, 'live-sso-v2', ?, ?, ?, NULL, NULL, NULL,
                ?, ?, 'gpt-5.6-sol', 'xhigh',
                '0.3.0', '0.1.0', 'prompt-v1', 1.0, 1.0, ?, ?, ?, ?)
    `).run(
      `submission-migration-${index}`,
      `assignment-migration-${index}`,
      round.roundId,
      round.packetHash,
      `reasoner-migration-${index}`,
      `tool-migration-${index}`,
      index === 3 ? "REJECTED" : "INVALIDATED",
      index === 3 ? "LEGACY_REJECTED" : "LEGACY",
      NOW - 3 + index,
      NOW - 2 + index,
      index === 3 ? null : NOW - 1 + index,
      `submission-migration-idem-${index}`,
    );
  }

  db.database.exec(fs.readFileSync(
    path.join(MIGRATIONS, "0013_assignment_start_and_eligibility.sql"),
    "utf8",
  ));

  const migrated = db.database.prepare(`
    SELECT start_by, started_at, expires_at
    FROM assignments WHERE id = 'assignment-migration'
  `).get();
  assert.equal(migrated.start_by, NOW + 600);
  assert.equal(migrated.started_at, null);

  assert.deepEqual(
    db.database.prepare(`
      SELECT id, participation_guard
      FROM submissions
      WHERE user_id = 'user-migration' AND object_round_id = ?
      ORDER BY submitted_at, id
    `).all(round.roundId).map((row) => ({ ...row })),
    [
      { id: "submission-migration-1", participation_guard: 1 },
      { id: "submission-migration-2", participation_guard: 0 },
      { id: "submission-migration-3", participation_guard: null },
    ],
  );
  assert.throws(() => db.database.prepare(`
    UPDATE submissions
    SET validation_state = 'PENDING', participation_guard = 0
    WHERE id = 'submission-migration-3'
  `).run());
  assert.deepEqual(
    { ...db.database.prepare(`
      SELECT validation_state, participation_guard FROM submissions
      WHERE id = 'submission-migration-3'
    `).get() },
    { validation_state: "REJECTED", participation_guard: null },
  );
  assert.throws(() => db.database.prepare(`
    INSERT INTO submissions (
      id, assignment_id, user_id, object_round_id, protocol_version,
      packet_content_sha256, reasoner_output_sha256, tool_log_sha256,
      proposed_report_sha256, canonical_report_sha256, completion_marker_sha256,
      validation_state, validation_code, model_claimed, reasoning_effort_claimed,
      node_version, codex_version, prompt_version_claimed,
      calibration_score_snapshot, consensus_weight, submitted_at, validated_at,
      invalidated_at, submission_idempotency_key
    ) VALUES (
      'submission-migration-4', 'assignment-migration-4', 'user-migration', ?,
      'live-sso-v2', ?, 'reasoner-migration-4', 'tool-migration-4', NULL, NULL, NULL,
      'PENDING', NULL, 'gpt-5.6-sol', 'xhigh', '0.4.0', '0.1.0', 'prompt-v1',
      1.0, 1.0, ?, NULL, NULL, 'submission-migration-idem-3'
    )
  `).run(round.roundId, round.packetHash, NOW + 1), /UNIQUE constraint failed/u);
  assert.throws(() => db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, start_by, started_at, closed_at, rejection_reason
    ) VALUES (
      'assignment-malformed-start', 'user-migration', ?, ?, ?, 'live-sso-v2',
      'RESEARCH', 'SUBMITTED', 'malformed-start-idem', ?, ?, ?, ?, ?, NULL
    )
  `).run(
    session, round.roundId, round.packetHash,
    NOW, NOW + 800, NOW + 1000, NOW, NOW,
  ));
  assert.equal(
    db.database.prepare("SELECT COUNT(*) AS count FROM assignments WHERE id = 'assignment-malformed-start'").get().count,
    0,
  );
  assert.equal(migrated.expires_at, NOW + 600);
});

test("scheduler migration backfills one active legacy refill without changing its lease", async (t) => {
  const db = setupThroughMigration("0015_serialized_round_mutations.sql");
  t.after(() => db.close());
  insertUser(db, "user-cycle-backfill", "cycle_backfill");
  const sessionId = insertNodeSession(db, "user-cycle-backfill", "cycle-backfill");
  db.database.prepare(`
    UPDATE user_runtime_state
    SET active_node_session_id = ?, executor_epoch = 1,
        executor_lease_expires_at = ?, updated_at = ?
    WHERE user_id = 'user-cycle-backfill'
  `).run(sessionId, NOW + 1_000, NOW);
  const slot = db.database.prepare(`
    SELECT id, generation FROM pool_slots WHERE state = 'EMPTY' ORDER BY id LIMIT 1
  `).get();
  const refill = {
    id: "00000000-0000-4000-8000-000000000160",
    pool_slot_id: slot.id,
    slot_generation: slot.generation,
  };
  db.database.prepare(`
    UPDATE pool_slots
    SET state = 'BUILDING', reserved_for_user_id = 'user-cycle-backfill',
        claimed_by_node_session_id = ?, claim_expires_at = ?, updated_at = ?
    WHERE id = ? AND generation = ?
  `).run(sessionId, NOW + 500, NOW, slot.id, slot.generation);
  db.database.prepare(`
    INSERT INTO refill_jobs (
      id, pool_slot_id, slot_generation, reserved_for_user_id,
      requested_by_node_session_id, protocol_version, state, runner_id,
      claimed_at, lease_expires_at, object_round_id, failure_code,
      created_at, completed_at
    ) VALUES (?, ?, ?, 'user-cycle-backfill', ?, 'live-sso-v2', 'RUNNING',
              'runner-cycle-backfill', ?, ?, NULL, NULL, ?, NULL)
  `).run(refill.id, slot.id, slot.generation, sessionId, NOW, NOW + 300, NOW);

  db.database.exec(fs.readFileSync(
    path.join(MIGRATIONS, "0016_scheduler_claim_cycles.sql"),
    "utf8",
  ));
  assert.deepEqual(
    { ...db.database.prepare(`
      SELECT claim_id, user_id, owner_session_id, protocol_version,
             ratio_eligible, intended_branch, actual_branch, state,
             refill_job_id, assignment_id, expires_at
      FROM scheduler_claim_cycles
    `).get() },
    {
      claim_id: refill.id,
      user_id: "user-cycle-backfill",
      owner_session_id: sessionId,
      protocol_version: "live-sso-v2",
      ratio_eligible: 0,
      intended_branch: "NEW_OBJECT",
      actual_branch: "NEW_OBJECT",
      state: "ACTIVE",
      refill_job_id: refill.id,
      assignment_id: null,
      expires_at: NOW + 300,
    },
  );
  assert.throws(
    () => db.database.prepare("DELETE FROM scheduler_claim_cycles WHERE claim_id = ?").run(refill.id),
    /durable/u,
  );
});

test("scheduler migration blocks ambiguous legacy users with multiple active refills", (t) => {
  const db = setupThroughMigration("0015_serialized_round_mutations.sql");
  t.after(() => db.close());
  insertUser(db, "user-cycle-ambiguous", "cycle_ambiguous");
  const sessionId = insertNodeSession(db, "user-cycle-ambiguous", "cycle-ambiguous");
  const slots = db.database.prepare(`
    SELECT id, generation FROM pool_slots WHERE state = 'EMPTY' ORDER BY id LIMIT 2
  `).all();
  assert.equal(slots.length, 2);
  for (const [index, slot] of slots.entries()) {
    const refillId = `00000000-0000-4000-8000-00000000017${index}`;
    db.database.prepare(`
      UPDATE pool_slots
      SET state = 'REFILL_RESERVED', reserved_for_user_id = 'user-cycle-ambiguous',
          claimed_by_node_session_id = ?, claim_expires_at = ?, updated_at = ?
      WHERE id = ? AND generation = ?
    `).run(sessionId, NOW + 500, NOW, slot.id, slot.generation);
    db.database.prepare(`
      INSERT INTO refill_jobs (
        id, pool_slot_id, slot_generation, reserved_for_user_id,
        requested_by_node_session_id, protocol_version, state, runner_id,
        claimed_at, lease_expires_at, object_round_id, failure_code,
        created_at, completed_at
      ) VALUES (?, ?, ?, 'user-cycle-ambiguous', ?, 'live-sso-v2', 'QUEUED',
                NULL, NULL, NULL, NULL, NULL, ?, NULL)
    `).run(refillId, slot.id, slot.generation, sessionId, NOW + index);
  }

  assert.throws(
    () => db.database.exec(fs.readFileSync(
      path.join(MIGRATIONS, "0016_scheduler_claim_cycles.sql"),
      "utf8",
    )),
    /UNIQUE constraint failed: refill_jobs\.reserved_for_user_id/u,
  );
  assert.equal(
    db.database.prepare(`
      SELECT COUNT(*) AS count FROM sqlite_master
      WHERE type = 'table' AND name = 'scheduler_claim_cycles'
    `).get().count,
    0,
  );
});

test("secret-keyed object fingerprints, not raw object names, own new exposure deduplication", (t) => {
  const db = setup();
  t.after(() => db.close());
  insertUser(db, "user-fingerprint", "fingerprint_user");
  const session = insertNodeSession(db, "user-fingerprint", "fingerprint");
  const fingerprint = "a".repeat(64);
  const first = insertRound(db, "fingerprint-first", "DISPLAY-NAME-A", fingerprint);
  const second = insertRound(db, "fingerprint-second", "DISPLAY-NAME-B", fingerprint);

  db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES ('assignment-fingerprint-1', 'user-fingerprint', ?, ?, ?, 'live-sso-v2',
              'RESEARCH', 'EXPIRED', 'fingerprint-idem-1', ?, ?, ?, 'TEST')
  `).run(session, first.roundId, first.packetHash, NOW, NOW + 10, NOW + 10);
  db.database.prepare(`
    INSERT INTO user_object_fingerprint_exposures (
      user_id, source, survey, object_fingerprint, first_object_round_id,
      first_assignment_id, exposed_at
    ) VALUES ('user-fingerprint', 'BABAMUL', 'ZTF', ?, ?,
              'assignment-fingerprint-1', ?)
  `).run(fingerprint, first.roundId, NOW);

  db.database.prepare(`
    INSERT INTO assignments (
      id, user_id, node_session_id, object_round_id, packet_content_sha256,
      protocol_version, assignment_kind, state, idempotency_key,
      issued_at, expires_at, closed_at, rejection_reason
    ) VALUES ('assignment-fingerprint-2', 'user-fingerprint', ?, ?, ?, 'live-sso-v2',
              'RESEARCH', 'EXPIRED', 'fingerprint-idem-2', ?, ?, ?, 'TEST')
  `).run(session, second.roundId, second.packetHash, NOW + 20, NOW + 30, NOW + 30);
  assert.throws(() => db.database.prepare(`
    INSERT INTO user_object_fingerprint_exposures (
      user_id, source, survey, object_fingerprint, first_object_round_id,
      first_assignment_id, exposed_at
    ) VALUES ('user-fingerprint', 'BABAMUL', 'ZTF', ?, ?,
              'assignment-fingerprint-2', ?)
  `).run(fingerprint, second.roundId, NOW + 20), /UNIQUE constraint failed/u);
  assert.throws(() => db.database.prepare(`
    DELETE FROM user_object_fingerprint_exposures
    WHERE user_id = 'user-fingerprint'
  `).run(), /append-only/u);
  assert.throws(() => db.database.prepare(`
    UPDATE object_rounds SET source_object_id = 'DISPLAY-NAME-C' WHERE id = ?
  `).run(first.roundId), /identity is immutable/u);
});

test("runtime state cannot point at another user's Node session", (t) => {
  const db = setup();
  t.after(() => db.close());
  insertUser(db, "user-a", "owner_a");
  insertUser(db, "user-b", "owner_b");
  const sessionA = insertNodeSession(db, "user-a", "owner");
  assert.throws(() => db.database.prepare(`
    UPDATE user_runtime_state
    SET active_node_session_id = ?, executor_lease_expires_at = ?, updated_at = ?
    WHERE user_id = 'user-b'
  `).run(sessionA, NOW + 90, NOW), /belongs to another user/u);
});

test("runner remote-control migration preserves populated runtime state and enforces one durable command", () => {
  const db = setupThroughMigration("0016_scheduler_claim_cycles.sql");
  try {
    insertUser(db, "user-runner-control", "runner_control");
    const sessionId = insertNodeSession(db, "user-runner-control", "runner-control");
    db.database.prepare(`
      UPDATE user_runtime_state
      SET active_node_session_id = ?, executor_epoch = 7,
          executor_lease_expires_at = ?, updated_at = ?
      WHERE user_id = ?
    `).run(sessionId, NOW + 90, NOW, "user-runner-control");

    db.database.exec(fs.readFileSync(
      path.join(MIGRATIONS, "0017_runner_remote_control.sql"),
      "utf8",
    ));

    const runtime = db.database.prepare(`
      SELECT runner_control_revision, runner_status_json,
             runner_status_revision, runner_status_updated_at
      FROM user_runtime_state WHERE user_id = ?
    `).get("user-runner-control");
    assert.equal(runtime.runner_control_revision, 0);
    assert.equal(runtime.runner_status_json, null);
    assert.equal(runtime.runner_status_revision, 0);
    assert.equal(runtime.runner_status_updated_at, null);

    db.database.prepare(`
      UPDATE user_runtime_state SET runner_control_revision = 1 WHERE user_id = ?
    `).run("user-runner-control");
    assert.throws(() => db.database.prepare(`
      UPDATE user_runtime_state SET runner_control_revision = 0 WHERE user_id = ?
    `).run("user-runner-control"), /runner revisions must be monotonic/u);

    const insert = db.database.prepare(`
      INSERT INTO runner_control_commands (
        command_id, user_id, revision, kind, target_node_session_id,
        target_executor_epoch, request_fingerprint, state, expires_at,
        safe_outcome_code, created_at, completed_at
      ) VALUES (?, ?, 1, 'START', ?, 7, 'fingerprint', 'PENDING', ?, NULL, ?, NULL)
    `);
    insert.run(
      "11111111-1111-4111-8111-111111111111",
      "user-runner-control",
      sessionId,
      NOW + 30,
      NOW,
    );
    assert.throws(() => insert.run(
      "22222222-2222-4222-8222-222222222222",
      "user-runner-control",
      sessionId,
      NOW + 30,
      NOW,
    ), /UNIQUE constraint failed/u);

    db.database.prepare(`
      UPDATE runner_control_commands
      SET state = 'APPLIED', completed_at = ?
      WHERE command_id = ?
    `).run(NOW + 1, "11111111-1111-4111-8111-111111111111");

    db.database.exec(fs.readFileSync(
      path.join(MIGRATIONS, "0018_runner_command_uuid_check.sql"),
      "utf8",
    ));
    assert.equal(
      db.database.prepare(`
        SELECT state FROM runner_control_commands WHERE command_id = ?
      `).get("11111111-1111-4111-8111-111111111111").state,
      "APPLIED",
    );

    assert.throws(() => db.database.prepare(`
      DELETE FROM runner_control_commands WHERE command_id = ?
    `).run("11111111-1111-4111-8111-111111111111"), /runner commands are durable/u);
  } finally {
    db.close();
  }
});
