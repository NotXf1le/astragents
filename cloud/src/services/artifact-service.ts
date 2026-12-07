import type { Env } from "../env.js";
import { sha256Hex, utf8 } from "../auth/crypto.js";
import type { ArtifactKind, ArtifactRow, ScientificRepository } from "../db/scientific-repository.js";
import { ApiError } from "../http/errors.js";

const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const MEDIA_TYPE_PATTERN = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*(?:; ?[A-Za-z0-9._=+-]+)*$/u;
const PUBLIC_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

const KIND_LIMITS: Record<ArtifactKind, number> = {
  SOURCE_RECEIPT: 2 * 1024 * 1024,
  SOURCE_SNAPSHOT: 64 * 1024 * 1024,
  PACKET_ARCHIVE: 64 * 1024 * 1024,
  PACKET_MANIFEST: 2 * 1024 * 1024,
  SSO_EVIDENCE: 64 * 1024 * 1024,
  SSO_SUMMARY: 2 * 1024 * 1024,
  PROTOCOL_MANIFEST: 256 * 1024,
  // Scientific ZIP roles are bound in migration v10; this immutable v2
  // storage discriminator remains the physical content-addressed blob kind.
  REASONER_OUTPUT: 64 * 1024 * 1024,
  TOOL_LOG: 512 * 1024,
  CANONICAL_REPORT: 4 * 1024 * 1024,
  COMPLETION_MARKER: 256 * 1024,
  CONSENSUS_SNAPSHOT: 2 * 1024 * 1024,
};

export class ArtifactService {
  constructor(
    private readonly env: Env,
    private readonly repository: ScientificRepository,
  ) {}

  maximumBytes(kind: ArtifactKind): number {
    return KIND_LIMITS[kind];
  }

  async putBytes(input: {
    bytes: Uint8Array;
    expectedSha256?: string;
    kind: ArtifactKind;
    mediaType: string;
    now: number;
  }): Promise<ArtifactRow> {
    if (!(input.kind in KIND_LIMITS)) {
      throw new ApiError(400, "ARTIFACT_KIND_INVALID", "Artifact kind is not allowed");
    }
    if (input.bytes.byteLength < 1 || input.bytes.byteLength > KIND_LIMITS[input.kind]) {
      throw new ApiError(413, "ARTIFACT_SIZE_INVALID", "Artifact size is outside the allowed bound");
    }
    if (!MEDIA_TYPE_PATTERN.test(input.mediaType) || input.mediaType.length > 128) {
      throw new ApiError(400, "ARTIFACT_MEDIA_TYPE_INVALID", "Artifact media type is invalid");
    }
    const sha256 = await sha256Hex(input.bytes);
    if (input.expectedSha256 && (!HASH_PATTERN.test(input.expectedSha256) || input.expectedSha256 !== sha256)) {
      throw new ApiError(400, "ARTIFACT_HASH_MISMATCH", "Artifact bytes do not match the declared SHA-256");
    }
    const storageKey = storageKeyFor(sha256);
    const existing = await this.repository.findArtifact(sha256);
    if (existing) {
      if (existing.artifact_kind !== input.kind
        || existing.media_type !== input.mediaType
        || existing.byte_length !== input.bytes.byteLength
        || existing.storage_key !== storageKey) {
        throw new ApiError(409, "ARTIFACT_METADATA_CONFLICT", "Artifact hash is already bound to different metadata");
      }
      const object = await this.env.ARTIFACTS.get(existing.storage_key);
      if (!object) {
        await this.store(storageKey, input.bytes, input.mediaType, sha256, input.kind);
      }
      return existing;
    }
    await this.store(storageKey, input.bytes, input.mediaType, sha256, input.kind);
    return this.repository.insertArtifact({
      sha256,
      storage_key: storageKey,
      artifact_kind: input.kind,
      media_type: input.mediaType,
      byte_length: input.bytes.byteLength,
      created_at: input.now,
    });
  }

  async putJson(input: {
    value: unknown;
    kind: ArtifactKind;
    now: number;
  }): Promise<ArtifactRow> {
    return this.putBytes({
      bytes: utf8(`${canonicalJson(input.value)}\n`),
      kind: input.kind,
      mediaType: "application/json",
      now: input.now,
    });
  }

  async read(row: ArtifactRow): Promise<Uint8Array> {
    const object = await this.env.ARTIFACTS.get(row.storage_key);
    if (!object) {
      throw new ApiError(503, "ARTIFACT_UNAVAILABLE", "Artifact storage is temporarily unavailable");
    }
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength !== row.byte_length || await sha256Hex(bytes) !== row.sha256) {
      throw new ApiError(503, "ARTIFACT_INTEGRITY_FAILURE", "Stored artifact failed integrity verification");
    }
    return bytes;
  }

  async cachePublicImage(bytes: Uint8Array, expectedSha256: string): Promise<void> {
    if (bytes.byteLength < 1
      || bytes.byteLength > PUBLIC_IMAGE_MAX_BYTES
      || !HASH_PATTERN.test(expectedSha256)
      || await sha256Hex(bytes) !== expectedSha256) {
      throw new ApiError(400, "PUBLIC_IMAGE_INTEGRITY_FAILURE", "Published image failed integrity verification");
    }
    await this.env.ARTIFACTS.put(publicImageStorageKeyFor(expectedSha256), bytes, {
      httpMetadata: { contentType: "image/png" },
      customMetadata: { sha256: expectedSha256, artifactKind: "PUBLIC_IMAGE_CACHE" },
    });
  }

  async readCachedPublicImage(sha256: string): Promise<Uint8Array | null> {
    if (!HASH_PATTERN.test(sha256)) return null;
    const object = await this.env.ARTIFACTS.get(publicImageStorageKeyFor(sha256));
    if (!object
      || object.size === 0
      || (typeof object.size === "number" && object.size > PUBLIC_IMAGE_MAX_BYTES)
      || (object.httpMetadata?.contentType && object.httpMetadata.contentType !== "image/png")) {
      return null;
    }
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (bytes.byteLength < 1
      || bytes.byteLength > PUBLIC_IMAGE_MAX_BYTES
      || await sha256Hex(bytes) !== sha256) {
      return null;
    }
    return bytes;
  }

  private async store(
    key: string,
    bytes: Uint8Array,
    mediaType: string,
    sha256: string,
    kind: ArtifactKind,
  ): Promise<void> {
    await this.env.ARTIFACTS.put(key, bytes, {
      httpMetadata: { contentType: mediaType },
      customMetadata: { sha256, artifactKind: kind },
    });
  }
}

export function artifactKind(value: unknown): ArtifactKind {
  if (typeof value !== "string" || !(value in KIND_LIMITS)) {
    throw new ApiError(400, "ARTIFACT_KIND_INVALID", "Artifact kind is not allowed");
  }
  return value as ArtifactKind;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function canonicalValue(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ApiError(400, "JSON_NON_FINITE", "JSON numbers must be finite");
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => {
      const child = record[key];
      if (child === undefined) throw new ApiError(400, "JSON_UNDEFINED", "JSON cannot contain undefined values");
      return [key, canonicalValue(child)];
    }));
  }
  throw new ApiError(400, "JSON_VALUE_INVALID", "Value cannot be represented as bounded JSON");
}

function storageKeyFor(sha256: string): string {
  return `artifacts/${sha256.slice(0, 2)}/${sha256}`;
}

function publicImageStorageKeyFor(sha256: string): string {
  return `public-images/${sha256.slice(0, 2)}/${sha256}.png`;
}
