import type { WebRefillJobRow } from "./web-candidate-repository.js";
import type { D1Database, D1Result } from "./d1.js";
import { changedRows } from "./d1.js";

export type ArtifactKind =
  | "SOURCE_RECEIPT"
  | "SOURCE_SNAPSHOT"
  | "PACKET_ARCHIVE"
  | "PACKET_MANIFEST"
  | "SSO_EVIDENCE"
  | "SSO_SUMMARY"
  | "PROTOCOL_MANIFEST"
  | "REASONER_OUTPUT"
  | "TOOL_LOG"
  | "CANONICAL_REPORT"
  | "COMPLETION_MARKER"
  | "CONSENSUS_SNAPSHOT";

export interface ArtifactRow {
  sha256: string;
  storage_key: string;
  artifact_kind: ArtifactKind;
  media_type: string;
  byte_length: number;
  created_at: number;
}

export class ScientificRepository {
  constructor(private readonly db: D1Database) {}

  async findArtifact(sha256: string): Promise<ArtifactRow | null> {
    return this.db.prepare(`
      SELECT sha256, storage_key, artifact_kind, media_type, byte_length, created_at
      FROM artifacts WHERE sha256 = ?
    `).bind(sha256).first<ArtifactRow>();
  }

  async findArtifacts(hashes: readonly string[]): Promise<ArtifactRow[]> {
    if (hashes.length === 0) return [];
    const rows = await this.db.prepare(`
      SELECT artifact.sha256, artifact.storage_key, artifact.artifact_kind,
             artifact.media_type, artifact.byte_length, artifact.created_at
      FROM json_each(?) requested
      JOIN artifacts artifact ON artifact.sha256 = requested.value
    `).bind(JSON.stringify(hashes)).all<ArtifactRow>();
    return rows.results ?? [];
  }

  async insertArtifact(input: ArtifactRow): Promise<ArtifactRow> {
    await this.db.prepare(`
      INSERT OR IGNORE INTO artifacts (
        sha256, storage_key, artifact_kind, media_type, byte_length, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
      input.sha256,
      input.storage_key,
      input.artifact_kind,
      input.media_type,
      input.byte_length,
      input.created_at,
    ).run();
    const stored = await this.findArtifact(input.sha256);
    if (!stored
      || stored.storage_key !== input.storage_key
      || stored.artifact_kind !== input.artifact_kind
      || stored.media_type !== input.media_type
      || stored.byte_length !== input.byte_length) {
      throw new Error("Artifact hash is already bound to different metadata");
    }
    return stored;
  }

  async registerProtocolRelease(input: {
    protocolVersion: string;
    protocolManifestSha256: string;
    pipelinePackageVersion: string;
    requiredModel: string;
    reasoningEffort: string;
    now: number;
  }): Promise<void> {
    await this.db.prepare(`
      INSERT OR IGNORE INTO protocol_releases (
        analysis_protocol_version, protocol_manifest_sha256, pipeline_package_version,
        required_model, reasoning_effort, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
      input.protocolVersion,
      input.protocolManifestSha256,
      input.pipelinePackageVersion,
      input.requiredModel,
      input.reasoningEffort,
      input.now,
    ).run();
    const stored = await this.db.prepare(`
      SELECT protocol_manifest_sha256, pipeline_package_version, required_model, reasoning_effort
      FROM protocol_releases WHERE analysis_protocol_version = ?
    `).bind(input.protocolVersion).first<{
      protocol_manifest_sha256: string;
      pipeline_package_version: string;
      required_model: string;
      reasoning_effort: string;
    }>();
    if (!stored
      || stored.protocol_manifest_sha256 !== input.protocolManifestSha256
      || stored.pipeline_package_version !== input.pipelinePackageVersion
      || stored.required_model !== input.requiredModel
      || stored.reasoning_effort !== input.reasoningEffort) {
      throw new Error("Protocol version is already bound to different immutable content");
    }
  }

  async completeRefill(input: {
    job: WebRefillJobRow;
    runnerId: string;
    sourceReceiptId: string;
    sourceObjectId: string;
    objectFingerprint: string;
    triggerCandid: string;
    triggerJd: number;
    queryWindowStartJd: number | null;
    queryWindowEndJd: number | null;
    liveFilterVersion: string;
    liveFilterSha256: string;
    receiptArtifactSha256: string;
    snapshotArtifactSha256: string;
    fetchedAt: number;
    objectRoundId: string;
    packetId: string;
    packetContentSha256: string;
    packetArchiveSha256: string;
    packetManifestSha256: string;
    ssoEvidenceSha256: string;
    ssoSummarySha256: string;
    protocolManifestSha256: string;
    now: number;
  }): Promise<boolean> {
    const results = await this.db.batch([
      this.db.prepare(`
        INSERT INTO source_receipts (
          id, source, survey, source_object_id, object_fingerprint, trigger_candid, trigger_jd,
          query_window_start_jd, query_window_end_jd, live_filter_version,
          live_filter_sha256, protocol_version, receipt_artifact_sha256,
          snapshot_artifact_sha256, fetched_at, created_at
        )
        SELECT ?, 'BABAMUL', 'ZTF', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM web_candidate_refills
          WHERE id = ? AND state = 'RUNNING' AND runner_id = ? AND lease_expires_at > ?
        )
      `).bind(
        input.sourceReceiptId,
        input.sourceObjectId,
        input.objectFingerprint,
        input.triggerCandid,
        input.triggerJd,
        input.queryWindowStartJd,
        input.queryWindowEndJd,
        input.liveFilterVersion,
        input.liveFilterSha256,
        input.job.protocol_version,
        input.receiptArtifactSha256,
        input.snapshotArtifactSha256,
        input.fetchedAt,
        input.now,
        input.job.id,
        input.runnerId,
        input.now,
      ),
      this.db.prepare(`
        INSERT INTO object_rounds (
          id, source_receipt_id, source, survey, source_object_id, object_fingerprint, protocol_version,
          state, introduced_by_user_id, first_valid_analysis_by_user_id,
          accepted_submission_count, created_at, closed_at, invalidation_reason
        )
        SELECT ?, ?, 'BABAMUL', 'ZTF', ?, ?, ?, 'ACTIVE', ?, NULL, 0, ?, NULL, NULL
        WHERE EXISTS (SELECT 1 FROM source_receipts WHERE id = ?)
      `).bind(
        input.objectRoundId,
        input.sourceReceiptId,
        input.sourceObjectId,
        input.objectFingerprint,
        input.job.protocol_version,
        input.job.reserved_for_user_id,
        input.now,
        input.sourceReceiptId,
      ),
      this.db.prepare(`
        INSERT INTO object_round_order (object_round_id)
        SELECT ? WHERE EXISTS (SELECT 1 FROM object_rounds WHERE id = ?)
      `).bind(input.objectRoundId, input.objectRoundId),
      this.db.prepare(`
        INSERT INTO scientific_bundles (
          object_round_id, packet_id, packet_content_sha256, packet_archive_sha256,
          packet_manifest_sha256, sso_evidence_sha256, sso_summary_sha256,
          protocol_manifest_sha256, state, created_at, invalidated_at
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'READY', ?, NULL
        WHERE EXISTS (SELECT 1 FROM object_rounds WHERE id = ?)
      `).bind(
        input.objectRoundId,
        input.packetId,
        input.packetContentSha256,
        input.packetArchiveSha256,
        input.packetManifestSha256,
        input.ssoEvidenceSha256,
        input.ssoSummarySha256,
        input.protocolManifestSha256,
        input.now,
        input.objectRoundId,
      ),
      this.db.prepare(`
        UPDATE web_candidate_refills
        SET state = 'SUCCEEDED', object_round_id = ?, completed_at = ?, lease_expires_at = NULL
        WHERE id = ? AND state = 'RUNNING' AND runner_id = ? AND lease_expires_at > ?
          AND EXISTS (SELECT 1 FROM scientific_bundles WHERE object_round_id = ?)
      `).bind(
        input.objectRoundId,
        input.now,
        input.job.id,
        input.runnerId,
        input.now,
        input.objectRoundId,
      ),

    ]);
    return (results as D1Result[]).every((result) => changedRows(result) === 1);
  }

  async recentTriggerCandids(protocolVersion: string, limit = 10_000): Promise<string[]> {
    const rows = await this.db.prepare(`
      SELECT trigger_candid FROM source_receipts
      WHERE protocol_version = ? ORDER BY created_at DESC LIMIT ?
    `).bind(protocolVersion, limit).all<{ trigger_candid: string }>();
    return (rows.results ?? []).map((row) => row.trigger_candid);
  }
}
