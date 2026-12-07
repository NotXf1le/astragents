import { ApiError } from "../http/errors.js";
import { readBoundedZipEntry } from "./zip-entry.js";
import { CANDID } from "./scientific-validation.js";

export const MAX_PUBLIC_TIMELINE_BYTES = 1024 * 1024;

export async function authoritativeTriggerEpoch(packet: Uint8Array, triggerCandid: string): Promise<string> {
  try {
    const bytes = await readBoundedZipEntry(
      packet,
      "timeline/epoch_metrics.json",
      MAX_PUBLIC_TIMELINE_BYTES,
    );
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw invalidCurrentPublicEvidence();
    }
    const timeline = value as Record<string, unknown>;
    if (timeline.schema_version !== "1.0"
      || !Array.isArray(timeline.epochs)
      || timeline.epochs.length < 1
      || timeline.epochs.length > 1_000) {
      throw invalidCurrentPublicEvidence();
    }
    const epochIds = new Set<string>();
    const matches: string[] = [];
    for (const value of timeline.epochs) {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw invalidCurrentPublicEvidence();
      }
      const epoch = value as Record<string, unknown>;
      if (typeof epoch.epoch_id !== "string"
        || !/^epoch_[0-9]{3}$/u.test(epoch.epoch_id)
        || epochIds.has(epoch.epoch_id)
        || typeof epoch.candid !== "string"
        || !CANDID.test(epoch.candid)) {
        throw invalidCurrentPublicEvidence();
      }
      epochIds.add(epoch.epoch_id);
      if (epoch.candid === triggerCandid) matches.push(epoch.epoch_id);
    }
    if (matches.length !== 1) throw invalidCurrentPublicEvidence();
    return matches[0]!;
  } catch {
    throw invalidCurrentPublicEvidence();
  }
}

export function isPng(value: Uint8Array): boolean {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return value.byteLength >= signature.length
    && signature.every((byte, index) => value[index] === byte);
}

function invalidCurrentPublicEvidence(): ApiError {
  return new ApiError(400, "CANONICAL_PUBLIC_EVIDENCE_INVALID", "Current canonical public evidence is invalid");
}
