import { scientificResources as resources } from './scientific-resources.generated.mjs';
import { validateJsonSchema } from './schema.mjs';
import { parseJsonBytes, sha256Hex, stableJson } from './json.mjs';
import { verifyPacketMembers, packetContentHash } from './packet-integrity.mjs';
import { readBoundedZip } from './zip.mjs';
import { verifySciencePacket } from './verifier.mjs';
import { verifySsoZip } from './sso-artifact.mjs';

export const PROTOCOL_SCHEMA_VERSION = 'astragents-protocol-manifest-v2';
export const ANALYSIS_PROTOCOL_VERSION = 'cloud-analysis-protocol-v3';
const HASH = /^[a-f0-9]{64}$/u;
const PACKET_ID = /^agpkt_[a-f0-9]{16}$/u;
const CANDID = /^(?:0|[1-9][0-9]{0,31})$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && stableJson(Object.keys(value).sort()) === stableJson([...keys].sort());
}

function manifestRegistry() {
  return new Map([
    ['cloud_bundle.schema.json', resources.bundleSchema],
    ['cloud_scientific_summary.schema.json', resources.scientificSummarySchema],
    ['live_scientist_decision.schema.json', resources.decisionSchema],
    ['live_scientist_report.schema.json', resources.reportSchema],
    ['live_scientist_outcome.schema.json', resources.outcomeSchema],
    ['live_scientist_completion.schema.json', resources.completionSchema],
  ]);
}

function assertManifestHashes(manifest) {
  const expected = [
    ['live_filter', 'sha256', 'config/live_filter.json'],
    ['packet', 'schema_sha256', 'schemas/packet.schema.json'],
    ['sso', 'provider_contract_sha256', 'config/sso_provider_contract.json'],
    ['sso', 'matcher_policy_sha256', 'config/sso_matcher.json'],
    ['scientist', 'policy_sha256', 'config/live_scientist.json'],
    ['scientist', 'prompt_sha256', 'prompts/live_scientist.md'],
    ['scientist', 'decision_schema_sha256', 'schemas/live_scientist_decision.schema.json'],
    ['scientist', 'report_schema_sha256', 'schemas/live_scientist_report.schema.json'],
    ['scientist', 'outcome_schema_sha256', 'schemas/live_scientist_outcome.schema.json'],
    ['scientist', 'completion_schema_sha256', 'schemas/live_scientist_completion.schema.json'],
  ];
  for (const [section, field, path] of expected) {
    const declared = manifest?.[section]?.[field];
    const actual = resources.packageManifest?.files?.[path]?.sha256;
    if (!HASH.test(String(declared)) || !HASH.test(String(actual)) || declared !== actual) throw new Error(`PROTOCOL_MANIFEST_HASH_MISMATCH:${path}`);
  }
}

export function loadProtocolManifest() {
  const manifest = structuredClone(resources.protocolManifest);
  validateJsonSchema(manifest, resources.protocolSchema ?? manifestSchema(), { registry: manifestRegistry() });
  if (manifest.schema_version !== PROTOCOL_SCHEMA_VERSION
    || manifest.analysis_protocol_version !== ANALYSIS_PROTOCOL_VERSION
    || manifest.sso.parser_version !== 'skybot-votable-strict-v4'
    || manifest.sso.matcher_version !== 'sso-multiepoch-spherical-residual-v4-independent-confirmation'
    || manifest.sso.query_strategy_version !== 'sso-trigger-first-evidence-stability-v2'
    || manifest.scientist.required_model !== 'gpt-5.6-luna'
    || manifest.scientist.reasoning_effort !== 'max') throw new Error('PROTOCOL_MANIFEST_IMPLEMENTATION_MISMATCH');
  assertManifestHashes(manifest);
  return manifest;
}

function manifestSchema() {
  // The committed protocol schema is intentionally kept in the generated
  // registry once the resource builder has run. This fallback validates the
  // fields consumed by replay and rejects unknown top-level sections.
  return {
    type: 'object',
    required: ['schema_version', 'analysis_protocol_version', 'pipeline', 'live_filter', 'packet', 'sso', 'runner_replay', 'scientist'],
    properties: {
      schema_version: { const: PROTOCOL_SCHEMA_VERSION },
      analysis_protocol_version: { const: ANALYSIS_PROTOCOL_VERSION },
      pipeline: { type: 'object' }, live_filter: { type: 'object' }, packet: { type: 'object' },
      sso: { type: 'object' }, runner_replay: { type: 'object' }, scientist: { type: 'object' },
    },
    additionalProperties: false,
  };
}

function artifactMap(value) {
  if (value instanceof Map) return value;
  if (!value || typeof value !== 'object') throw new Error('CLOUD_BUNDLE_ARTIFACTS_INVALID');
  return new Map(Object.entries(value));
}

function requiredBytes(files, name) {
  const bytes = files.get(name);
  if (!(bytes instanceof Uint8Array) || bytes.length < 1) throw new Error(`CLOUD_BUNDLE_MISSING:${name}`);
  return bytes;
}

async function readJson(files, name) { return parseJsonBytes(requiredBytes(files, name), name); }

async function readCloudEvidence(bytes, label) {
  const files = await readBoundedZip(bytes, { maxEntries: 1000, maxBytes: 64 * 1024 * 1024, maxEntryBytes: 16 * 1024 * 1024 });
  for (const name of ['decision_binding.json', 'summary.json']) {
    if (!files.has(name)) throw new Error(`CLOUD_BUNDLE_SSO_INCOMPLETE:${label}`);
  }
  return files;
}

function validateBundleIdentity(bundle) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)
    || bundle.schema_version !== 'cloud-scientific-bundle-v2'
    || !UUID.test(String(bundle.object_round_id)) || !PACKET_ID.test(String(bundle.packet_id))
    || !HASH.test(String(bundle.packet_content_sha256)) || bundle.protocol_version !== ANALYSIS_PROTOCOL_VERSION
    || !CANDID.test(String(bundle.trigger_candid)) || typeof bundle.created_at_utc !== 'string'
    || !Number.isFinite(Date.parse(bundle.created_at_utc)) || !Array.isArray(bundle.artifacts) || bundle.artifacts.length !== 5) {
    throw new Error('CLOUD_BUNDLE_SCHEMA_INVALID');
  }
  const kinds = new Set(bundle.artifacts.map((item) => item?.kind));
  const expected = ['PACKET_ARCHIVE', 'PACKET_MANIFEST', 'SSO_EVIDENCE', 'SSO_SUMMARY', 'PROTOCOL_MANIFEST'];
  if (kinds.size !== expected.length || expected.some((kind) => !kinds.has(kind))) throw new Error('CLOUD_BUNDLE_ARTIFACT_SET_INVALID');
  for (const item of bundle.artifacts) if (!item || !HASH.test(String(item.sha256)) || typeof item.media_type !== 'string' || !item.media_type || !Number.isSafeInteger(item.byte_length) || item.byte_length < 1 || item.byte_length > 64 * 1024 * 1024) throw new Error('CLOUD_BUNDLE_ARTIFACT_DESCRIPTOR_INVALID');
}

function expectedArtifact(bundle, kind) { const item = bundle.artifacts.find((candidate) => candidate.kind === kind); if (!item) throw new Error(`CLOUD_BUNDLE_ARTIFACT_MISSING:${kind}`); return item; }

export async function verifyCloudBundle({ bundle, artifacts, protocolManifest = loadProtocolManifest(), quorum = resources.quorum } = {}) {
  validateBundleIdentity(bundle);
  validateJsonSchema(bundle, resources.bundleSchema, { registry: manifestRegistry() });
  const files = artifactMap(artifacts);
  const expectedKinds = new Set(bundle.artifacts.map((item) => item.kind));
  if (files.size !== expectedKinds.size || [...files.keys()].some((kind) => !expectedKinds.has(kind))) throw new Error('CLOUD_BUNDLE_ARTIFACT_SET_INVALID');
  for (const kind of expectedKinds) {
    const bytes = requiredBytes(files, kind), descriptor = expectedArtifact(bundle, kind);
    if (bytes.length !== descriptor.byte_length || await sha256Hex(bytes) !== descriptor.sha256) throw new Error(`CLOUD_BUNDLE_ARTIFACT_HASH_MISMATCH:${kind}`);
  }
  const bundledProtocol = parseJsonBytes(requiredBytes(files, 'PROTOCOL_MANIFEST'), 'protocol manifest');
  if (stableJson(bundledProtocol) !== stableJson(protocolManifest) || bundle.protocol_version !== protocolManifest.analysis_protocol_version) throw new Error('CLOUD_BUNDLE_PROTOCOL_MISMATCH');

  const packetZip = requiredBytes(files, 'PACKET_ARCHIVE');
  const packetFiles = await readBoundedZip(packetZip, { maxEntries: 1000, maxBytes: 64 * 1024 * 1024, maxEntryBytes: 16 * 1024 * 1024 });
  const packetIntegrity = await verifyPacketMembers(packetFiles);
  if (!packetIntegrity.valid) throw new Error('CLOUD_BUNDLE_PACKET_INTEGRITY_FAILED');
  const packetManifest = requiredBytes(packetFiles, 'SHA256SUMS');
  if (stableJson([...packetManifest]) !== stableJson([...requiredBytes(files, 'PACKET_MANIFEST')])) throw new Error('CLOUD_BUNDLE_PACKET_MANIFEST_MISMATCH');
  const contentHash = await packetContentHash(packetFiles);
  if (contentHash !== bundle.packet_content_sha256) throw new Error('CLOUD_BUNDLE_PACKET_CONTENT_HASH_MISMATCH');

  const declaredSummary = await readJson(files, 'SSO_SUMMARY');
  validateJsonSchema(declaredSummary, resources.scientificSummarySchema, { registry: manifestRegistry() });
  const deterministic = await verifySciencePacket(packetFiles, quorum);
  if (stableJson(declaredSummary.deterministic_verification) !== stableJson(deterministic)) throw new Error('CLOUD_BUNDLE_DETERMINISTIC_REPLAY_MISMATCH');
  if (declaredSummary.packet_id !== bundle.packet_id || declaredSummary.packet_content_sha256 !== bundle.packet_content_sha256 || deterministic.packet_id !== bundle.packet_id) throw new Error('CLOUD_BUNDLE_SCIENTIFIC_IDENTITY_MISMATCH');

  const ssoZip = requiredBytes(files, 'SSO_EVIDENCE');
  const ssoFiles = await readCloudEvidence(ssoZip, 'SSO_EVIDENCE');
  const binding = parseJsonBytes(ssoFiles.get('decision_binding.json'), 'SSO decision binding');
  const packetArchiveSha256 = await sha256Hex(packetZip);
  if (binding.packet_id !== bundle.packet_id || binding.packet_sha256 !== packetArchiveSha256 || binding.trigger_candid !== bundle.trigger_candid || !UUID.test(String(binding.decision_attempt_id))) throw new Error('CLOUD_BUNDLE_SSO_BINDING_MISMATCH');
  const packet = parseJsonBytes(requiredBytes(packetFiles, 'packet.json'), 'packet');
  const associationBytes = requiredBytes(packetFiles, 'timeline/association_epoch_index.json');
  const association = parseJsonBytes(associationBytes, 'association epoch index');
  const ssoVerification = await verifySsoZip(ssoZip, association, String(bundle.trigger_candid), binding.decision_attempt_id, {
    binding, packet, packetFiles, basePacketSha256: packetArchiveSha256, associationEpochIndexSha256: await sha256Hex(associationBytes),
  });
  const embeddedSummary = parseJsonBytes(ssoFiles.get('summary.json'), 'SSO summary');
  if (stableJson(embeddedSummary) !== stableJson(ssoVerification.summary) || stableJson(declaredSummary.sso_verification) !== stableJson(ssoVerification)) throw new Error('CLOUD_BUNDLE_SSO_REPLAY_MISMATCH');
  // The packet was already replay-verified. Keep the frozen observation
  // boundary distinct from the bundle's created_at_utc (availability), without
  // changing the sealed packet, deterministic report, or SSO summary schema.
  const epochDocument=parseJsonBytes(requiredBytes(packetFiles,'timeline/epoch_metrics.json'),'epoch metrics');
  const cutoffJd=packet.snapshot?.cutoff_jd,triggerRows=Array.isArray(epochDocument.epochs)?epochDocument.epochs.filter(row=>String(row?.candid)===String(packet.snapshot?.trigger_candid)):[];
  const triggerJd=triggerRows.length===1&&Number.isFinite(triggerRows[0].jd)&&triggerRows[0].jd<=cutoffJd?triggerRows[0].jd:null;
  return { ...bundle, deterministic_verification: deterministic, sso_verification: ssoVerification,
    observation_boundary:{observationCutoffJd:cutoffJd,triggerObservationJd:triggerJd} };
}

export { resources };
