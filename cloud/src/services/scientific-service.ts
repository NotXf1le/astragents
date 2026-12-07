import type { Env } from "../env.js";
import type { ArtifactKind, ArtifactRow } from "../db/scientific-repository.js";
import { ScientificRepository } from "../db/scientific-repository.js";
import { WebCandidateRepository } from "../db/web-candidate-repository.js";
import { ApiError } from "../http/errors.js";
import { ArtifactService } from "./artifact-service.js";
import { parseJsonArtifact, validateSourceReceiptArtifact } from "./scientific-artifact-contract.js";
import { finiteNumber, nullableFinite, requireBoundedString, requireCandid, requireHash, requirePacketId, requireRecord, requireRunnerId, requireTimestamp, requireUuid } from "./scientific-validation.js";

export { authoritativeTriggerEpoch, isPng } from "./scientific-public-projection.js";

export class ScientificService {
  readonly artifacts: ArtifactService;
  constructor(private readonly env: Env, private readonly repository = new ScientificRepository(env.DB)) {
    this.artifacts = new ArtifactService(env, repository);
  }

  async registerBundle(runnerIdValue: unknown, value: unknown, now: number) {
    const runnerId = requireRunnerId(runnerIdValue);
    const body = requireRecord(value, "BUNDLE_REGISTRATION_INVALID", "Bundle registration must be an object");
    const jobId = requireUuid(body.jobId, "REFILL_JOB_ID_INVALID", "Refill job identifier is invalid");
    const job = await new WebCandidateRepository(this.env.DB).findWebRefillJob(jobId);
    if (!job || job.state !== "RUNNING" || job.runner_id !== runnerId || (job.lease_expires_at ?? 0) <= now) {
      throw new ApiError(409, "REFILL_JOB_LEASE_INVALID", "Refill job is not leased to this runner");
    }
    if (body.protocolVersion !== job.protocol_version || body.protocolVersion !== this.env.CURRENT_ANALYSIS_PROTOCOL_VERSION) {
      throw new ApiError(409, "PROTOCOL_VERSION_MISMATCH", "Bundle protocol version is not active");
    }
    const protocol = requireRecord(body.protocolRelease, "PROTOCOL_RELEASE_INVALID", "Protocol release is invalid");
    const protocolManifestSha256 = requireHash(protocol.manifestSha256, "PROTOCOL_MANIFEST_HASH_INVALID", "Protocol manifest hash is invalid");
    if (protocolManifestSha256 !== this.env.CURRENT_PROTOCOL_MANIFEST_SHA256
      || protocol.pipelinePackageVersion !== "0.4.0" || protocol.requiredModel !== "gpt-5.6-luna" || protocol.reasoningEffort !== "max") {
      throw new ApiError(409, "PROTOCOL_RELEASE_INVALID", "Protocol release metadata is unsupported");
    }
    await this.requireArtifact(protocolManifestSha256, "PROTOCOL_MANIFEST");
    await this.repository.registerProtocolRelease({
      protocolVersion: job.protocol_version,
      protocolManifestSha256,
      pipelinePackageVersion: protocol.pipelinePackageVersion,
      requiredModel: protocol.requiredModel,
      reasoningEffort: protocol.reasoningEffort,
      now,
    });

    const receipt = requireRecord(body.sourceReceipt, "SOURCE_RECEIPT_INVALID", "Source receipt is invalid");
    const bundle = requireRecord(body.bundle, "BUNDLE_REGISTRATION_INVALID", "Scientific bundle is invalid");
    const hashes = {
      receipt: requireHash(receipt.receiptArtifactSha256, "SOURCE_RECEIPT_INVALID", "Receipt artifact hash is invalid"),
      snapshot: requireHash(receipt.snapshotArtifactSha256, "SOURCE_RECEIPT_INVALID", "Snapshot artifact hash is invalid"),
      packetArchive: requireHash(bundle.packetArchiveSha256, "BUNDLE_REGISTRATION_INVALID", "Packet archive hash is invalid"),
      packetManifest: requireHash(bundle.packetManifestSha256, "BUNDLE_REGISTRATION_INVALID", "Packet manifest hash is invalid"),
      ssoEvidence: requireHash(bundle.ssoEvidenceSha256, "BUNDLE_REGISTRATION_INVALID", "SSO evidence hash is invalid"),
      ssoSummary: requireHash(bundle.ssoSummarySha256, "BUNDLE_REGISTRATION_INVALID", "SSO summary hash is invalid"),
    };
    const [receiptArtifact] = await Promise.all([
      this.requireArtifact(hashes.receipt, "SOURCE_RECEIPT"),
      this.requireArtifact(hashes.snapshot, "SOURCE_SNAPSHOT"),
      this.requireArtifact(hashes.packetArchive, "PACKET_ARCHIVE"),
      this.requireArtifact(hashes.packetManifest, "PACKET_MANIFEST"),
      this.requireArtifact(hashes.ssoEvidence, "SSO_EVIDENCE"),
      this.requireArtifact(hashes.ssoSummary, "SSO_SUMMARY"),
    ]);
    const sourceObjectId = requireBoundedString(receipt.sourceObjectId, 1, 256, "SOURCE_RECEIPT_INVALID");
    const objectFingerprint = requireHash(
      receipt.objectFingerprint,
      "SOURCE_RECEIPT_INVALID",
      "Secret-keyed object fingerprint is invalid",
    );
    const triggerCandid = requireCandid(receipt.triggerCandid);
    const triggerJd = finiteNumber(receipt.triggerJd, "SOURCE_RECEIPT_INVALID");
    const queryWindowStartJd = nullableFinite(receipt.queryWindowStartJd, "SOURCE_RECEIPT_INVALID");
    const queryWindowEndJd = nullableFinite(receipt.queryWindowEndJd, "SOURCE_RECEIPT_INVALID");
    const liveFilterVersion = requireBoundedString(receipt.liveFilterVersion, 1, 64, "SOURCE_RECEIPT_INVALID");
    const liveFilterSha256 = requireHash(receipt.liveFilterSha256, "SOURCE_RECEIPT_INVALID", "Live filter hash is invalid");
    const fetchedAtUtc = requireTimestamp(receipt.fetchedAt, "SOURCE_RECEIPT_INVALID");
    const fetchedAt = Math.floor(Date.parse(fetchedAtUtc) / 1000);
    const packetId = requirePacketId(bundle.packetId);
    const packetContentSha256 = requireHash(bundle.packetContentSha256, "BUNDLE_REGISTRATION_INVALID", "Packet-content hash is invalid");
    const objectRoundId = requireUuid(bundle.objectRoundId, "OBJECT_ROUND_ID_INVALID", "Object-round identifier is invalid");
    const sourceReceiptId = requireUuid(receipt.id, "SOURCE_RECEIPT_INVALID", "Source receipt identifier is invalid");
    validateSourceReceiptArtifact(
      parseJsonArtifact(await this.artifacts.read(receiptArtifact), "SOURCE_RECEIPT_INVALID"),
      {
        id: sourceReceiptId,
        sourceObjectId,
        objectFingerprint,
        triggerCandid,
        triggerJd,
        queryWindowStartJd,
        queryWindowEndJd,
        liveFilterVersion,
        liveFilterSha256,
        snapshotArtifactSha256: hashes.snapshot,
        fetchedAtUtc,
      },
    );
    const completed = await this.repository.completeRefill({
      job,
      runnerId,
      sourceReceiptId,
      sourceObjectId,
      objectFingerprint,
      triggerCandid,
      triggerJd,
      queryWindowStartJd,
      queryWindowEndJd,
      liveFilterVersion,
      liveFilterSha256,
      receiptArtifactSha256: hashes.receipt,
      snapshotArtifactSha256: hashes.snapshot,
      fetchedAt,
      objectRoundId,
      packetId,
      packetContentSha256,
      packetArchiveSha256: hashes.packetArchive,
      packetManifestSha256: hashes.packetManifest,
      ssoEvidenceSha256: hashes.ssoEvidence,
      ssoSummarySha256: hashes.ssoSummary,
      protocolManifestSha256,
      now,
    });
    if (!completed) {
      throw new ApiError(409, "REFILL_JOB_LEASE_INVALID", "Refill job lease changed before completion was recorded");
    }
    return { status: "READY" as const, objectRoundId, packetId, packetContentSha256 };
  }

  async readRunnerArtifact(sha256Value: unknown): Promise<{ row: ArtifactRow; bytes: Uint8Array }> {
    const sha256 = requireHash(sha256Value, "ARTIFACT_HASH_INVALID", "Artifact hash is invalid");
    const row = await this.repository.findArtifact(sha256);
    if (!row) throw new ApiError(404, "ARTIFACT_NOT_FOUND", "Artifact was not found");
    return { row, bytes: await this.artifacts.read(row) };
  }

  private async requireArtifact(sha256: string, kind: ArtifactKind): Promise<ArtifactRow> {
    const row = await this.repository.findArtifact(sha256);
    if (!row || row.artifact_kind !== kind) {
      throw new ApiError(409, "ARTIFACT_BINDING_INVALID", `Required ${kind} artifact is missing or has the wrong kind`);
    }
    return row;
  }
}
