import { ApiError } from "../http/errors.js";
import { requireRecord } from "./scientific-validation.js";

export function parseJsonArtifact(bytes: Uint8Array, code: string): Record<string, unknown> {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    return requireRecord(value, code, "Scientific JSON artifact is invalid");
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, code, "Scientific JSON artifact is invalid");
  }
}

export function validateSourceReceiptArtifact(
  receipt: Record<string, unknown>,
  expected: {
    id: string;
    sourceObjectId: string;
    objectFingerprint: string;
    triggerCandid: string;
    triggerJd: number;
    queryWindowStartJd: number | null;
    queryWindowEndJd: number | null;
    liveFilterVersion: string;
    liveFilterSha256: string;
    snapshotArtifactSha256: string;
    fetchedAtUtc: string;
  },
): void {
  const keys = [
    "schema_version", "id", "source", "survey", "source_object_id",
    "object_fingerprint", "trigger_candid", "trigger_jd",
    "query_window_start_jd", "query_window_end_jd", "live_filter_version",
    "live_filter_sha256", "snapshot_artifact_sha256", "fetched_at_utc",
  ];
  if (Object.keys(receipt).length !== keys.length || keys.some((key) => !(key in receipt))
    || receipt.schema_version !== "babamul-source-receipt-v1"
    || receipt.id !== expected.id
    || receipt.source !== "BABAMUL"
    || receipt.survey !== "ZTF"
    || receipt.source_object_id !== expected.sourceObjectId
    || receipt.object_fingerprint !== expected.objectFingerprint
    || receipt.trigger_candid !== expected.triggerCandid
    || receipt.trigger_jd !== expected.triggerJd
    || receipt.query_window_start_jd !== expected.queryWindowStartJd
    || receipt.query_window_end_jd !== expected.queryWindowEndJd
    || receipt.live_filter_version !== expected.liveFilterVersion
    || receipt.live_filter_sha256 !== expected.liveFilterSha256
    || receipt.snapshot_artifact_sha256 !== expected.snapshotArtifactSha256
    || receipt.fetched_at_utc !== expected.fetchedAtUtc) {
    throw new ApiError(400, "SOURCE_RECEIPT_BINDING_INVALID", "Source receipt metadata does not match its immutable artifact");
  }
}
