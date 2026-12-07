import { scientificResources as defaultResources } from './scientific-resources.generated.mjs';
import { validateJsonSchema } from './schema.mjs';
import { replayMwArtifact } from './mw-artifact.mjs';
import { buildLiveEvidenceArtifacts, packetEvidenceInputs } from './live-evidence.mjs';
import { verifySciencePacket } from './verifier.mjs';
import { executePacketScientificTool, ScientificToolError } from './packet-tools.mjs';
import { decodeUtf8, jsonBytes, parseJsonBytes, sha256Hex, stableJson, utf8 } from './json.mjs';

export const CURRENT_PROTOCOL_VERSION = 'cloud-analysis-protocol-v3';
export const CURRENT_MODEL = 'gpt-5.6-luna';
export const CURRENT_REASONING_EFFORT = 'max';
export const LIVE_REPORT_FILE = 'scientist-report.json';
export const LIVE_COMPLETION_FILE = 'scientist-completion.json';
export const LIVE_RAW_OUTPUT_FILE = 'scientist.raw.txt';
export const LIVE_OUTCOME_FILE = 'scientist-outcome.json';
const HASH = /^[a-f0-9]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const PACKET_ID = /^agpkt_[a-f0-9]{16}$/u;
const CANDID = /^(?:0|[1-9][0-9]{0,31})$/u;
const TOOL_ID = /^tool_[a-f0-9]{24}$/u;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/u;
const CODE = /^[A-Z][A-Z0-9_:-]{2,127}$/u;
const SESSION_MEMBER = /^(?:scientist-report\.json|scientist-completion\.json|attempts\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/(?:decision-binding\.json|scientist\.raw\.txt|scientist-outcome\.json|scientific-tool-journal\.json|scientific-tools\/[A-Za-z0-9_.:-]{1,192}\.result\.json))$/u;
const MAX_SESSION_ENTRIES = 128;
const MAX_SESSION_UNPACKED_BYTES = 128 * 1024 * 1024;
const MAX_REPORT_BYTES = 4 * 1024 * 1024;
const MAX_COMPLETION_BYTES = 256 * 1024;
const MAX_TOOL_RESULT_BYTES = 20 * 1024 * 1024;
const MAX_SESSION_RESULT_BYTES = 64 * 1024 * 1024;
const MAX_EXTERNAL_BYTES = 128 * 1024 * 1024;
const DOMAINS = new Set(['X_RAY', 'INFRARED', 'ULTRAVIOLET', 'RADIO']);

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (left, right) => { try { return stableJson(left) === stableJson(right); } catch { return false; } };
const clone = (value) => JSON.parse(stableJson(value));
const requireMember = (members, name) => {
  const bytes = members.get(name);
  if (!(bytes instanceof Uint8Array) || bytes.length < 1) throw new Error(`CLOUD_REPLAY_SESSION_MEMBER_MISSING:${name}`);
  return bytes;
};
const parseMember = (members, name, label) => parseJsonBytes(requireMember(members, name), label);
const exactKeys = (value, names) => record(value) && same(Object.keys(value).sort(), [...names].sort());
const isDate = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isCanonicalCompletionTimestamp = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
};

function schemaRegistry({ decisionSchema, reportSchema, outcomeSchema, completionSchema }) {
  return new Map([
    ['live_scientist_decision.schema.json', decisionSchema],
    ['live_scientist_report.schema.json', reportSchema],
    ['live_scientist_outcome.schema.json', outcomeSchema],
    ['live_scientist_completion.schema.json', completionSchema],
  ]);
}

function validateSessionMembers(members) {
  if (!(members instanceof Map)) throw new Error('CLOUD_REPLAY_SESSION_MEMBERS_INVALID');
  const names = new Set(), folded = new Set(), attempts = new Set();
  let total = 0;
  for (const [name, bytes] of members) {
    if (members.size > MAX_SESSION_ENTRIES || typeof name !== 'string' || !SESSION_MEMBER.test(name)
      || names.has(name) || folded.has(name.toLocaleLowerCase('en-US'))
      || !(bytes instanceof Uint8Array) || bytes.length < 1) throw new Error('CLOUD_REPLAY_SESSION_MEMBER_INVALID');
    if (name === LIVE_REPORT_FILE && bytes.length > MAX_REPORT_BYTES) throw new Error('CLOUD_REPLAY_REPORT_TOO_LARGE');
    if (name === LIVE_COMPLETION_FILE && bytes.length > MAX_COMPLETION_BYTES) throw new Error('CLOUD_REPLAY_COMPLETION_TOO_LARGE');
    total += bytes.length;
    if (total > MAX_SESSION_UNPACKED_BYTES) throw new Error('CLOUD_REPLAY_SESSION_ARCHIVE_BOUND_INVALID');
    names.add(name); folded.add(name.toLocaleLowerCase('en-US'));
    if (name.startsWith('attempts/')) attempts.add(name.slice(0, name.indexOf('/', 9)));
  }
  if (!names.has(LIVE_REPORT_FILE) || !names.has(LIVE_COMPLETION_FILE) || attempts.size !== 1) throw new Error('CLOUD_REPLAY_SESSION_MEMBERS_INCOMPLETE');
  const prefix = [...attempts][0];
  for (const suffix of ['decision-binding.json', LIVE_RAW_OUTPUT_FILE, LIVE_OUTCOME_FILE, 'scientific-tool-journal.json']) {
    if (!names.has(`${prefix}/${suffix}`)) throw new Error('CLOUD_REPLAY_SESSION_MEMBERS_INCOMPLETE');
  }
  return { names, attemptDirectory: prefix };
}

function parseBinding(value) {
  const keys = ['created_at_utc', 'decision_attempt_id', 'matcher_policy_sha256', 'mode', 'object_fingerprint', 'packet_id', 'packet_sha256', 'provider_contract_sha256', 'schema_version', 'session_id', 'trigger_candid', 'trigger_jd'];
  if (!exactKeys(value, keys) || value.schema_version !== 'live-decision-binding-v2' || value.mode !== 'live'
    || !PACKET_ID.test(String(value.packet_id)) || !HASH.test(String(value.packet_sha256)) || !CANDID.test(String(value.trigger_candid))
    || typeof value.trigger_jd !== 'number' || !Number.isFinite(value.trigger_jd) || !HASH.test(String(value.object_fingerprint))
    || typeof value.session_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(value.session_id) || !UUID.test(String(value.decision_attempt_id))
    || !HASH.test(String(value.provider_contract_sha256)) || !HASH.test(String(value.matcher_policy_sha256)) || !isDate(value.created_at_utc)) throw new Error('LIVE_SCIENTIST_DECISION_BINDING_INVALID');
  return value;
}

function parseCompletion(value) {
  const keys = ['candid', 'completed_at', 'decision_attempt_id', 'jd', 'object_fingerprint', 'packet_id', 'report_file', 'report_sha256', 'result', 'schema_version', 'session_id'];
  if (!exactKeys(value, keys) || value.schema_version !== 'live-scientist-completion-v1' || !CANDID.test(String(value.candid))
    || !HASH.test(String(value.object_fingerprint)) || typeof value.jd !== 'number' || !Number.isFinite(value.jd) || !PACKET_ID.test(String(value.packet_id))
    || !['LIKELY_ARTIFACT', 'KNOWN_OBJECT', 'WATCH', 'FOLLOW_UP_CANDIDATE'].includes(value.result) || !UUID.test(String(value.decision_attempt_id))
     || typeof value.session_id !== 'string' || !value.session_id || !isCanonicalCompletionTimestamp(value.completed_at)
    || value.report_file !== LIVE_REPORT_FILE || !HASH.test(String(value.report_sha256))) throw new Error('CLOUD_REPLAY_COMPLETION_BINDING_INVALID');
  return value;
}

function sameJd(left, right) {
  return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(right)) * 8;
}

function dynamicDecisionSchema(baseSchema, artifacts, policy, evidenceId, associationId) {
  const schema = clone(baseSchema);
  if (!record(schema.properties) || !record(schema.$defs?.hypothesis?.properties)) throw new Error('CLOUD_REPLAY_DECISION_SCHEMA_INVALID');
  const evidenceIds = [...new Set([...artifacts.evidence.evidence_items.map((item) => item.id), evidenceId])];
  const associationIds = [...new Set([...artifacts.evidence.associations.map((item) => item.id), associationId])];
  const sourceIds = artifacts.manifest.visible_sources.map((item) => item.source_id);
  const hypothesis = schema.$defs.hypothesis.properties;
  for (const key of ['supporting_evidence_ids', 'contradicting_evidence_ids']) hypothesis[key].items.enum = evidenceIds;
  schema.properties.next_test.properties.basis_evidence_ids.items.enum = evidenceIds;
  schema.properties.visual_observations.items.properties.source_id.enum = sourceIds;
  schema.properties.selected_association_id = { type: ['string', 'null'], enum: [...associationIds, null] };
  const terminalCodes = new Set(policy.terminal_artifact_claim_codes ?? []);
  const terminal = artifacts.evidence.evidence_items.some((item) => terminalCodes.has(item.claim_code) && item.reliability === 'VALID' && item.origin === 'ASTRAGENTS_DETERMINISTIC' && item.conclusion === 'SUPPORTS');
  schema.properties.result.enum = terminal ? ['LIKELY_ARTIFACT'] : ['WATCH', 'FOLLOW_UP_CANDIDATE', 'KNOWN_OBJECT'];
  return schema;
}

function validateToolResult(value) {
  if (!record(value) || !exactKeys(value, ['contentItems', 'success']) || typeof value.success !== 'boolean' || !Array.isArray(value.contentItems) || value.contentItems.length > 32) throw new Error('LIVE_SCIENTIFIC_TOOL_RESULT_INVALID');
  for (const item of value.contentItems) {
    if (!record(item)) throw new Error('LIVE_SCIENTIFIC_TOOL_RESULT_INVALID');
    if (item.type === 'inputText') { if (!exactKeys(item, ['text', 'type']) || typeof item.text !== 'string' || utf8(item.text).length > 4 * 1024 * 1024) throw new Error('LIVE_SCIENTIFIC_TOOL_RESULT_INVALID'); }
    else if (item.type === 'inputImage') { if (!exactKeys(item, ['imageUrl', 'type']) || typeof item.imageUrl !== 'string' || !item.imageUrl.startsWith('data:image/png;base64,')) throw new Error('LIVE_SCIENTIFIC_TOOL_RESULT_INVALID'); }
    else throw new Error('LIVE_SCIENTIFIC_TOOL_RESULT_INVALID');
  }
  return value;
}

function primaryPayload(result) {
  for (const item of result.contentItems) if (item.type === 'inputText') {
    try { const value = JSON.parse(item.text); if (record(value)) return value; } catch { /* other text can be explanatory */ }
  }
  throw new Error('LIVE_SCIENTIFIC_TOOL_PRIMARY_PAYLOAD_MISSING');
}

async function parseToolResult(members, attemptDirectory, item) {
  if (!item.result_file || !item.response_sha256 || item.result_file !== `scientific-tools/${item.artifact_id}.result.json`) throw new Error('LIVE_SCIENTIFIC_SESSION_RESULT_PATH_INVALID');
  const bytes = members.get(`${attemptDirectory}/${item.result_file}`);
  if (!(bytes instanceof Uint8Array) || bytes.length > MAX_TOOL_RESULT_BYTES || await sha256Hex(bytes) !== item.response_sha256) throw new Error(`LIVE_SCIENTIST_SESSION_RESULT_HASH_MISMATCH:${item.artifact_id}`);
  const result = validateToolResult(parseJsonBytes(bytes, 'scientific tool result'));
  if ((item.status === 'COMPLETED') !== result.success || (item.status === 'FAILED') !== !result.success) throw new Error('LIVE_SCIENTIFIC_TOOL_RESULT_STATUS_MISMATCH');
  return result;
}

async function artifactId(attemptId, tool, requestSha) { return `tool_${(await sha256Hex(utf8(`${attemptId}\0${tool}\0${requestSha}`))).slice(0, 24)}`; }

async function validateJournal(journal, members, attemptDirectory) {
  const keys = ['access_mode', 'artifacts', 'consulted_tool_artifact_ids', 'decision_attempt_id', 'packet_id', 'schema_version', 'stopping_policy'];
  if (!exactKeys(journal, keys) || journal.schema_version !== 'live-scientific-tool-journal-v3' || journal.access_mode !== 'ON_DEMAND_PACKET_BOUND'
    || !PACKET_ID.test(String(journal.packet_id)) || !UUID.test(String(journal.decision_attempt_id)) || journal.stopping_policy !== 'EVIDENCE_STABILITY_AND_INFORMATION_DECAY'
    || !Array.isArray(journal.consulted_tool_artifact_ids) || journal.consulted_tool_artifact_ids.length > 29 || journal.consulted_tool_artifact_ids.some((item) => !TOOL_ID.test(String(item)))
    || new Set(journal.consulted_tool_artifact_ids).size !== journal.consulted_tool_artifact_ids.length || !Array.isArray(journal.artifacts) || jsonBytes(journal).length > 16 * 1024 * 1024) throw new Error('LIVE_SCIENTIFIC_TOOL_JOURNAL_INVALID');
  const callIds = new Set(), artifactIds = new Set();
  for (const item of journal.artifacts) {
    const itemKeys = ['artifact_id', 'call_id', 'completed_at_utc', 'decision_attempt_id', 'error_code', 'limitation_codes', 'packet_id', 'replay_count', 'request', 'request_sha256', 'response_content_types', 'response_sha256', 'result_file', 'source_ids', 'started_at_utc', 'status', 'thread_id', 'tool', 'turn_id'];
    if (!exactKeys(item, itemKeys) || !record(item.request) || !exactKeys(item.request, ['arguments', 'tool']) || !['STARTED', 'COMPLETED', 'FAILED'].includes(item.status)
      || !['inspect_timeline', 'inspect_epoch', 'investigate_sso', 'investigate_multiwavelength'].includes(item.tool) || item.packet_id !== journal.packet_id || item.decision_attempt_id !== journal.decision_attempt_id
      || !ID.test(String(item.call_id)) || !ID.test(String(item.thread_id)) || !ID.test(String(item.turn_id)) || !TOOL_ID.test(String(item.artifact_id)) || callIds.has(item.call_id) || artifactIds.has(item.artifact_id)
      || item.request.tool !== item.tool || !record(item.request.arguments) || typeof item.request.arguments.scientific_question !== 'string' || item.request.arguments.scientific_question.trim().length < 8 || item.request.arguments.scientific_question.length > 512
      || jsonBytes({ call_id: item.call_id, thread_id: item.thread_id, turn_id: item.turn_id, tool: item.tool, arguments: item.request.arguments }).length > 256 * 1024
      || !HASH.test(String(item.request_sha256)) || await sha256Hex(utf8(stableJson(item.request))) !== item.request_sha256
      || item.artifact_id !== await artifactId(item.decision_attempt_id, item.tool, item.request_sha256) || !isDate(item.started_at_utc) || !Number.isSafeInteger(item.replay_count) || item.replay_count < 0
      || !Array.isArray(item.source_ids) || item.source_ids.length > 2048 || item.source_ids.some((value) => typeof value !== 'string' || value.length > 512) || new Set(item.source_ids).size !== item.source_ids.length
      || !Array.isArray(item.limitation_codes) || item.limitation_codes.length > 256 || item.limitation_codes.some((value) => typeof value !== 'string' || value.length > 128 || !/^[A-Z0-9][A-Z0-9_:.\/-]{0,127}$/u.test(value)) || new Set(item.limitation_codes).size !== item.limitation_codes.length
      || !Array.isArray(item.response_content_types) || item.response_content_types.length > 32 || item.response_content_types.some((value) => !['inputText', 'inputImage'].includes(value))) throw new Error(`LIVE_SCIENTIFIC_TOOL_ARTIFACT_INVALID:${item.artifact_id}`);
    if (item.status === 'STARTED' && (item.completed_at_utc !== null || item.result_file !== null || item.response_sha256 !== null || item.error_code !== null || item.response_content_types.length || item.source_ids.length || item.limitation_codes.length)) throw new Error(`LIVE_SCIENTIFIC_TOOL_ARTIFACT_INVALID:${item.artifact_id}`);
    if (item.status !== 'STARTED' && (!isDate(item.completed_at_utc) || Date.parse(item.completed_at_utc) < Date.parse(item.started_at_utc) || !item.result_file || !HASH.test(String(item.response_sha256)))) throw new Error(`LIVE_SCIENTIFIC_TOOL_ARTIFACT_INVALID:${item.artifact_id}`);
    if (item.status === 'COMPLETED' && item.error_code !== null) throw new Error(`LIVE_SCIENTIFIC_TOOL_ARTIFACT_INVALID:${item.artifact_id}`);
    if (item.status === 'FAILED' && (!item.error_code || !CODE.test(item.error_code))) throw new Error(`LIVE_SCIENTIFIC_TOOL_ARTIFACT_INVALID:${item.artifact_id}`);
    if (item.status !== 'STARTED') await parseToolResult(members, attemptDirectory, item);
    callIds.add(item.call_id); artifactIds.add(item.artifact_id);
  }
  const consulted = journal.artifacts.filter((item) => item.status !== 'STARTED').map((item) => item.artifact_id);
  if (!same(consulted, journal.consulted_tool_artifact_ids)) throw new Error('LIVE_SCIENTIFIC_TOOL_DISCLOSURE_MISMATCH');
  return journal;
}

async function verifyPacketToolResults({ journal, members, attemptDirectory, loaded, artifacts, packetFiles }) {
  for (const item of journal.artifacts) {
    if (!['inspect_timeline', 'inspect_epoch'].includes(item.tool) || item.status === 'STARTED') continue;
    let expected, errorCode = null;
    try {
      expected = await executePacketScientificTool({
        tool: item.tool, id: item.artifact_id, args: item.request.arguments,
        loaded, baseArtifacts: artifacts, packetFiles,
      });
    } catch (error) {
      if (!(error instanceof ScientificToolError)) throw error;
      errorCode = error.code;
      expected = {
        response: {
          success: false,
          contentItems: [{ type: 'inputText', text: JSON.stringify({ artifact_id: item.artifact_id, state: 'FAILED', reason_code: errorCode }) }],
        },
        sourceIds: [], limitations: [errorCode],
      };
    }
    const result = await parseToolResult(members, attemptDirectory, item);
    if (!same(result, expected.response) || item.error_code !== errorCode
      || !same(item.response_content_types, expected.response.contentItems.map((content) => content.type))
      || !same(item.source_ids, [...new Set(expected.sourceIds)].sort())
      || !same(item.limitation_codes, [...new Set(expected.limitations)].sort())) {
      throw new Error('CLOUD_REPLAY_INSPECT_RESULT_MISMATCH');
    }
  }
}

function jsonPointer(value, pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('/')) throw new Error('LIVE_TOOL_FINDING_POINTER_INVALID');
  let current = value;
  for (const token of pointer.slice(1).split('/').map((part) => {
    if (/~(?:[^01]|$)/u.test(part)) throw new Error('LIVE_TOOL_FINDING_POINTER_INVALID');
    return part.replaceAll('~1', '/').replaceAll('~0', '~');
  })) {
    if (Array.isArray(current)) { if (!/^(?:0|[1-9][0-9]*)$/u.test(token) || Number(token) >= current.length) throw new Error('LIVE_TOOL_FINDING_POINTER_UNRESOLVED'); current = current[Number(token)]; }
    else if (record(current) && Object.hasOwn(current, token)) current = current[token];
    else throw new Error('LIVE_TOOL_FINDING_POINTER_UNRESOLVED');
  }
  return current;
}

async function verifyFindings(findings, journal, members, attemptDirectory) {
  const consulted = new Set(journal.artifacts.filter((item) => item.status === 'COMPLETED').map((item) => item.artifact_id));
  const covered = new Set(), seen = new Set(), resultCache = new Map();
  if (!Array.isArray(findings)) throw new Error('LIVE_STRUCTURED_TOOL_FINDING_INVALID');
  for (const finding of findings) {
    if (!record(finding) || !consulted.has(finding.artifact_id) || seen.has(stableJson(finding)) || !finding.subject?.trim() || !finding.predicate?.trim() || !Array.isArray(finding.limitations) || finding.limitations.some((item) => typeof item !== 'string' || !item.trim()) || (finding.scope !== null && typeof finding.scope !== 'string') || !same(finding.value, finding.reported_value)) throw new Error('LIVE_STRUCTURED_TOOL_FINDING_INVALID');
    seen.add(stableJson(finding)); covered.add(finding.artifact_id);
    const artifact = journal.artifacts.find((item) => item.artifact_id === finding.artifact_id);
    if (!artifact || artifact.status !== 'COMPLETED') throw new Error('LIVE_TOOL_FINDING_REQUIRES_COMPLETED_ARTIFACT');
    let result = resultCache.get(artifact.artifact_id);
    if (!result) { result = await parseToolResult(members, attemptDirectory, artifact); resultCache.set(artifact.artifact_id, result); }
    if (finding.kind === 'QUALITATIVE' && finding.result_pointer === null) { if (finding.reported_value !== null || !result.contentItems.some((item) => item.type === 'inputImage')) throw new Error('LIVE_QUALITATIVE_TOOL_FINDING_INVALID'); continue; }
    if (finding.result_pointer === null) throw new Error('LIVE_STRUCTURED_TOOL_FINDING_POINTER_REQUIRED');
    if (!same(jsonPointer(primaryPayload(result), finding.result_pointer), finding.reported_value)) throw new Error(`LIVE_TOOL_FINDING_VALUE_MISMATCH:${finding.artifact_id}:${finding.result_pointer}`);
  }
  if (covered.size !== consulted.size) throw new Error('LIVE_TOOL_FINDING_COVERAGE_MISMATCH');
}

function validateExtension(extension, decisionAttemptId) {
  if (!record(extension) || extension.schema_version !== 'live-scientist-session-v3' || extension.decision_attempt_id !== decisionAttemptId || extension.access_mode !== 'ON_DEMAND_PACKET_BOUND'
    || !/^attempts\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(String(extension.attempt_directory)) || extension.journal_file !== `${extension.attempt_directory}/scientific-tool-journal.json`
    || !HASH.test(String(extension.journal_sha256)) || extension.stopping_policy !== 'EVIDENCE_STABILITY_AND_INFORMATION_DECAY' || !['AVAILABLE', 'DISABLED', 'UNAVAILABLE', 'MISCONFIGURED'].includes(extension.sso_capability_state)
    || !['RUNNER_PREVERIFIED', 'CLIENT_ON_DEMAND'].includes(extension.sso_source) || !Array.isArray(extension.completed_evidence_artifact_ids) || extension.completed_evidence_artifact_ids.some((item) => !TOOL_ID.test(String(item)))
    || new Set(extension.completed_evidence_artifact_ids).size !== extension.completed_evidence_artifact_ids.length || !Array.isArray(extension.failed_tool_attempt_ids) || extension.failed_tool_attempt_ids.some((item) => !TOOL_ID.test(String(item)))
    || new Set(extension.failed_tool_attempt_ids).size !== extension.failed_tool_attempt_ids.length || !Number.isSafeInteger(extension.cumulative_result_bytes) || extension.cumulative_result_bytes < 0
    || extension.cumulative_result_bytes > MAX_SESSION_RESULT_BYTES || typeof extension.multiwavelength_consulted !== 'boolean' || !Array.isArray(extension.multiwavelength_tool_artifact_ids)
    || extension.multiwavelength_tool_artifact_ids.some((item) => !TOOL_ID.test(String(item))) || new Set(extension.multiwavelength_tool_artifact_ids).size !== extension.multiwavelength_tool_artifact_ids.length
    || extension.commit_gate?.schema_version !== 'live-commit-gate-v4' || extension.commit_gate?.policy_version !== 'live-commit-gate-v4' || extension.commit_gate?.evidence_bindings_verified !== true
    || extension.commit_gate?.structured_tool_findings_verified !== true || extension.commit_gate?.numerical_provenance_mode !== 'STRUCTURED_CLAIM_AND_EXACT_JSON_POINTER' || extension.commit_gate?.hidden_scientific_override !== false
    || extension.commit_gate?.result_changed !== false || extension.automatic_external_action !== false) throw new Error('LIVE_SCIENTIST_SESSION_EXTENSION_INVALID');
}

async function verifyExtension({ extension, report, journal, members, attemptDirectory, attempt, suppliedExternal }) {
  validateExtension(extension, report.scientist_session.decision_attempt_id);
  if (journal.packet_id !== report.packet_id || journal.decision_attempt_id !== extension.decision_attempt_id || journal.stopping_policy !== extension.stopping_policy || journal.artifacts.some((item) => item.thread_id !== attempt.thread_id || item.turn_id !== attempt.turn_id) || journal.artifacts.some((item) => item.status === 'STARTED')) throw new Error('LIVE_SCIENTIST_SESSION_EXECUTION_BINDING_MISMATCH');
  const completed = journal.artifacts.filter((item) => item.status === 'COMPLETED').map((item) => item.artifact_id), failed = journal.artifacts.filter((item) => item.status === 'FAILED').map((item) => item.artifact_id);
  if (!same(completed, extension.completed_evidence_artifact_ids) || !same(failed, extension.failed_tool_attempt_ids)) throw new Error('LIVE_SCIENTIST_SESSION_ARTIFACT_STATUS_MISMATCH');
  const resultBytes = new Map(), externalNames = new Set(), externalByName = new Map((suppliedExternal ?? []).map((item) => [item.name ?? item.file, item]));
  let cumulativeResultBytes = 0, wall = 0;
  for (const item of journal.artifacts) {
    if (item.status === 'STARTED') continue;
    wall += Date.parse(item.completed_at_utc) - Date.parse(item.started_at_utc);
    if (wall > 45 * 60 * 1000) throw new Error('LIVE_SCIENTIFIC_SESSION_TOOL_WALL_TIME_BUDGET_EXCEEDED');
    const result = await parseToolResult(members, attemptDirectory, item), bytes = jsonBytes(result).length;
    if (!resultBytes.has(item.response_sha256)) { resultBytes.set(item.response_sha256, bytes); cumulativeResultBytes += bytes; }
    if (cumulativeResultBytes > MAX_SESSION_RESULT_BYTES) throw new Error('LIVE_SCIENTIFIC_SESSION_RESULT_BUDGET_EXCEEDED');
    for (const source of item.source_ids) if (['investigate_sso', 'investigate_multiwavelength'].includes(item.tool) && source !== 'sso-investigation-terminal.json' && !source.includes('/') && source.length <= 255) externalNames.add(source);
    if (item.status === 'COMPLETED' && item.tool === 'investigate_multiwavelength') {
      const payload = primaryPayload(result); if (!record(payload) || typeof payload.investigation_artifact_file !== 'string' || !externalByName.has(payload.investigation_artifact_file) || !item.source_ids.includes(payload.investigation_artifact_file)) throw new Error('LIVE_SCIENTIFIC_EXTERNAL_ARTIFACT_REFERENCE_INVALID');
      externalNames.add(payload.investigation_artifact_file);
    }
  }
  let externalBytes = 0; const seenHashes = new Set();
  for (const name of externalNames) {
    const item = externalByName.get(name); if (!item || !(item.bytes instanceof Uint8Array) || item.bytes.length < 1 || item.bytes.length > MAX_EXTERNAL_BYTES || !HASH.test(String(item.sha256)) || await sha256Hex(item.bytes) !== item.sha256) throw new Error('LIVE_SCIENTIFIC_EXTERNAL_ARTIFACT_PATH_INVALID');
    if (!seenHashes.has(item.sha256)) { seenHashes.add(item.sha256); externalBytes += item.bytes.length; }
  }
  if (externalBytes > MAX_EXTERNAL_BYTES) throw new Error('LIVE_SCIENTIFIC_SESSION_EXTERNAL_ARTIFACT_BUDGET_EXCEEDED');
  if (cumulativeResultBytes !== extension.cumulative_result_bytes) throw new Error('LIVE_SCIENTIFIC_SESSION_RESULT_BYTE_COUNT_MISMATCH');
  await verifyFindings(report.decision.tool_findings, journal, members, attemptDirectory);
  const ssoArtifacts = journal.artifacts.filter((item) => item.tool === 'investigate_sso'), runner = extension.sso_source === 'RUNNER_PREVERIFIED';
  if (ssoArtifacts.length > 1 || (runner && (ssoArtifacts.length !== 0 || extension.sso_capability_state !== 'DISABLED' || extension.sso_consulted || !extension.sso_model_visible || extension.sso_tool_artifact_id !== null || extension.sso_terminal_state !== 'VERIFIED'))
    || (!runner && extension.sso_model_visible !== extension.sso_consulted) || extension.sso_tool_artifact_id !== (ssoArtifacts[0]?.artifact_id ?? null) || (!runner && !extension.sso_consulted && extension.sso_terminal_state !== 'NOT_CONSULTED')
    || (!runner && !extension.sso_consulted && extension.sso_display_overlay !== null) || (extension.sso_terminal_state !== 'VERIFIED' && extension.sso_display_overlay !== null) || (!runner && extension.sso_consulted && extension.sso_terminal_state === 'NOT_CONSULTED')) throw new Error('LIVE_SCIENTIST_SESSION_SSO_STATE_MISMATCH');
  const mw = journal.artifacts.filter((item) => item.tool === 'investigate_multiwavelength' && item.status !== 'STARTED');
  if (extension.multiwavelength_consulted !== (mw.length > 0) || !same(extension.multiwavelength_tool_artifact_ids, mw.map((item) => item.artifact_id))) throw new Error('LIVE_SCIENTIST_SESSION_MULTIWAVELENGTH_STATE_MISMATCH');
  if (ssoArtifacts[0]) { const result = await parseToolResult(members, attemptDirectory, ssoArtifacts[0]); const payload = primaryPayload(result); if ((ssoArtifacts[0].status === 'COMPLETED' ? payload.terminal_state : 'INDETERMINATE') !== extension.sso_terminal_state) throw new Error('LIVE_SCIENTIST_SESSION_SSO_TERMINAL_MISMATCH'); }
  return { cumulativeResultBytes, externalBytes };
}

function associationEvidence(evidence, associationId) { return evidence.evidence_items.filter((item) => Object.values(item.measurements ?? {}).includes(associationId)); }
function supporting(evidence, id) { return associationEvidence(evidence, id).filter((item) => item.reliability === 'VALID' && item.conclusion === 'SUPPORTS'); }
function contradicting(evidence, id) { return associationEvidence(evidence, id).filter((item) => item.reliability === 'VALID' && item.conclusion === 'CONTRADICTS'); }

function validateDecisionSemantics(decision, artifacts, policy, extension) {
  const evidenceById = new Map(artifacts.evidence.evidence_items.map((item) => [item.id, item])), associations = new Map(artifacts.evidence.associations.map((item) => [item.id, item])), sources = new Set(artifacts.manifest.visible_sources.map((item) => item.source_id));
  const refs = [...decision.primary_hypothesis.supporting_evidence_ids, ...decision.primary_hypothesis.contradicting_evidence_ids, ...decision.strongest_alternative.supporting_evidence_ids, ...decision.strongest_alternative.contradicting_evidence_ids, ...decision.next_test.basis_evidence_ids];
  if (refs.some((id) => !evidenceById.has(id)) || decision.visual_observations.some((item) => !sources.has(item.source_id)) || (decision.selected_association_id !== null && !associations.has(decision.selected_association_id)) || decision.primary_hypothesis.name.trim().toLowerCase() === decision.strongest_alternative.name.trim().toLowerCase()) throw new Error('LIVE_SCIENTIST_DECISION_SEMANTIC_INVALID');
  if (!same(decision.completed_evidence_artifact_ids ?? [], extension.completed_evidence_artifact_ids) || !same(decision.failed_tool_attempt_ids ?? [], extension.failed_tool_attempt_ids)) throw new Error('CLOUD_REPLAY_TOOL_DISCLOSURE_MISMATCH');
  const completion = decision.investigation_completion; if (!completion?.rationale?.trim()) throw new Error('LIVE_INVESTIGATION_STOPPING_RATIONALE_REQUIRED');
  if (completion.stopping_reason === 'ACTION_STABLE' && completion.action_stability !== 'STABLE') throw new Error('LIVE_INVESTIGATION_STABILITY_CONTRADICTION');
  if (completion.stopping_reason === 'TECHNICAL_LIMITATION' && !decision.unresolved_questions.length && !artifacts.evidence.missing_evidence.length) throw new Error('LIVE_TECHNICAL_STOP_WITHOUT_LIMITATION');
  if (completion.stopping_reason === 'FUTURE_OBSERVATION_REQUIRED' && decision.next_test.action === 'NONE') throw new Error('LIVE_FUTURE_OBSERVATION_STOP_WITHOUT_TEST');
  if (completion.stopping_reason === 'NO_APPLICABLE_TEST' && decision.next_test.action !== 'NONE') throw new Error('LIVE_NO_APPLICABLE_TEST_CONTRADICTION');
  const positiveCodes = new Set(policy.valid_positive_signal_claim_codes ?? []), terminalCodes = new Set(policy.terminal_artifact_claim_codes ?? []);
  const positive = artifacts.evidence.evidence_items.filter((item) => positiveCodes.has(item.claim_code) && item.reliability === 'VALID' && item.origin === 'ASTRAGENTS_DETERMINISTIC' && item.conclusion === 'SUPPORTS'), terminal = artifacts.evidence.evidence_items.filter((item) => terminalCodes.has(item.claim_code) && item.reliability === 'VALID' && item.origin === 'ASTRAGENTS_DETERMINISTIC' && item.conclusion === 'SUPPORTS');
  const eligible = artifacts.evidence.associations.filter((item) => item.eligible_to_explain_event), explanatory = eligible.filter((item) => supporting(artifacts.evidence, item.id).length && !contradicting(artifacts.evidence, item.id).length);
  if (terminal.length) { if (decision.result !== 'LIKELY_ARTIFACT' || !terminal.some((item) => decision.primary_hypothesis.supporting_evidence_ids.includes(item.id))) throw new Error('LIVE_TERMINAL_ARTIFACT_PRECEDENCE_REQUIRED'); }
  else if (explanatory.length === 1 && decision.result !== 'KNOWN_OBJECT') throw new Error('LIVE_EXPLAINING_ASSOCIATION_PRECEDENCE_REQUIRED');
  if (decision.result === 'LIKELY_ARTIFACT') { if (!terminal.length || decision.selected_association_id !== null) throw new Error('LIVE_ARTIFACT_SEMANTICS_INVALID'); }
  else if (decision.result === 'KNOWN_OBJECT') {
    const selected = decision.selected_association_id && associations.get(decision.selected_association_id), viable = [...associations.values()].filter((item) => item.eligible_to_explain_event && supporting(artifacts.evidence, item.id).length && !contradicting(artifacts.evidence, item.id).length);
    if (!selected?.eligible_to_explain_event || viable.length !== 1 || viable[0].id !== selected.id || !supporting(artifacts.evidence, selected.id).some((item) => decision.primary_hypothesis.supporting_evidence_ids.includes(item.id)) || contradicting(artifacts.evidence, selected.id).length) throw new Error('LIVE_KNOWN_OBJECT_ASSOCIATION_INVALID');
  } else if (decision.result === 'FOLLOW_UP_CANDIDATE') {
    const triggerEpoch = artifacts.manifest.selected_epoch_ids?.[0], planes = new Set(artifacts.manifest.visible_sources.filter((item) => item.epoch_id === triggerEpoch).map((item) => item.plane));
    if (!positive.length || !positive.some((item) => decision.primary_hypothesis.supporting_evidence_ids.includes(item.id)) || !['science', 'template', 'difference'].every((plane) => planes.has(plane)) || decision.selected_association_id !== null || ['NONE', 'WAIT_FOR_NEXT_ALERT'].includes(decision.next_test.action)) throw new Error('LIVE_FOLLOW_UP_SEMANTICS_INVALID');
  } else {
    if (decision.selected_association_id !== null || !decision.watch_plan || !Number.isFinite(decision.watch_plan.revisit_after_hours) || decision.watch_plan.revisit_after_hours <= 0 || decision.watch_plan.flip_condition.trim() !== decision.next_test.flip_condition.trim() || (!decision.unresolved_questions.length && !artifacts.evidence.missing_evidence.length && decision.next_test.action === 'NONE')) throw new Error('LIVE_WATCH_SEMANTICS_INVALID');
  }
  if (decision.result !== 'WATCH' && decision.watch_plan !== null) throw new Error('LIVE_NON_WATCH_PLAN_MUST_BE_NULL');
}

function projectedAssociation(association) {
  if (!association) return { type: 'none', distance_arcsec: null, explains_event: 'unresolved', hard_block: false };
  const type = association.type === 'SOLAR_SYSTEM_OBJECT' ? 'solar_system_object' : association.type === 'KNOWN_VARIABLE' ? 'known_variable' : 'ambiguous';
  return { type, distance_arcsec: association.angular_distance_arcsec, explains_event: association.eligible_to_explain_event ? true : 'unresolved', hard_block: association.eligible_to_explain_event };
}

function projectMotion(artifacts, association) {
  if (association?.type === 'SOLAR_SYSTEM_OBJECT') return 'known_sso';
  const motion = artifacts.evidence.evidence_items.filter((item) => item.domain === 'MOTION'); if (motion.length !== 1 || motion[0].reliability !== 'VALID') return 'unresolved';
  return motion[0].measurements.classification === 'moving_supported' ? 'moving_supported' : motion[0].measurements.classification === 'stationary_supported' ? 'stationary_supported' : 'unresolved';
}

function projectDecision(decision, artifacts, policy) {
  const association = decision.selected_association_id ? artifacts.evidence.associations.find((item) => item.id === decision.selected_association_id) : undefined, isSso = association?.type === 'SOLAR_SYSTEM_OBJECT';
  const mapping = decision.result === 'LIKELY_ARTIFACT' ? { signal: 'ARTIFACT', identity: 'UNRESOLVED', action: 'REJECT', status: 'REJECTED', quality: 'artifact_likely' } : decision.result === 'KNOWN_OBJECT' ? { signal: 'REAL', identity: isSso ? 'KNOWN_SOLAR_SYSTEM_OBJECT' : 'KNOWN_SOURCE', action: isSso ? 'ROUTE_MOVING' : 'WATCH', status: isSso ? 'ROUTED_MOVING' : 'WATCH', quality: 'valid' } : decision.result === 'FOLLOW_UP_CANDIDATE' ? { signal: 'UNCERTAIN', identity: 'UNRESOLVED', action: 'FOLLOW_UP', status: 'READY_FOR_FOLLOW_UP', quality: 'valid' } : { signal: 'UNCERTAIN', identity: 'UNRESOLVED', action: 'WATCH', status: 'WATCH', quality: 'unresolved' };
  const motion = projectMotion(artifacts, association);
  return { schema_version: '2.0', policy_version: policy.policy_version, packet_id: artifacts.evidence.packet_id, node_result: decision.result, ...mapping, motion, photometric_behavior: 'insufficient', context: 'unresolved', association: projectedAssociation(association), candidate_family: decision.result === 'LIKELY_ARTIFACT' ? 'artifact' : isSso || motion === 'moving_supported' ? 'moving_object' : 'unknown', follow_up_priority: decision.result === 'FOLLOW_UP_CANDIDATE' ? 'priority' : 'none', tns_readiness: 'not_ready', human_signoff_required: true, human_signoff_present: false, distinct_lineages: 0, role_summary: {}, blockers: [], report_files: [], diagnostic_confidences: [], reasons: [decision.primary_hypothesis.explanation, `Strongest alternative: ${decision.strongest_alternative.explanation}`, `Next discriminating test: ${decision.next_test.objective}`], missing_evidence: artifacts.evidence.missing_evidence.map((item) => item.code) };
}

function exactSsoCorroboration(verification, packetId, triggerCandid) {
  const c = verification.trigger_identity_corroboration;
  return verification.schema_version === 'sso-investigation-verification-result-v1' && verification.verifier_version === 'sso-investigation-evidence-verifier-v1' && verification.status === 'PASS' && verification.base_packet_id === packetId && c?.schema_version === 'sso-trigger-identity-corroboration-v1' && c.policy_version === 'sso-known-object-association-v1' && c.decision_eligibility === 'scientist_tool_only' && c.trigger_candid === triggerCandid && c.state === 'CORROBORATED' && c.query_state === 'COMPLETE' && c.response_completeness === 'complete' && c.compatible_trigger_identity_count === 1 && c.ztf_embedded_canonical_identity !== null && c.ztf_embedded_canonical_identity === c.skybot_compatible_canonical_identity && same(c.reason_codes, ['ZTF_SKYBOT_TRIGGER_IDENTITY_MATCH']);
}

async function expectedRunnerSso(artifacts, decisionAttemptId, verification, hasMotionProduct) {
  if (verification?.base_packet_id !== artifacts.evidence.packet_id || verification.status !== 'PASS') throw new Error('CLOUD_REPLAY_RUNNER_SSO_BINDING_INVALID');
  const exact = exactSsoCorroboration(verification, artifacts.evidence.packet_id, artifacts.evidence.trigger.candid), suffix = (await sha256Hex(utf8(decisionAttemptId))).slice(0, 12);
  const evidenceId = `ev_850_SSO_RUNNER_PREVERIFIED_${suffix.toUpperCase()}`, associationId = `assoc_sso_runner_${suffix}`, sourceIds = ['sso-evidence.zip', 'sso-investigation-terminal.json', ...(hasMotionProduct ? ['timeline/motion_fit.json'] : [])];
  const expectedEvidence = { id: evidenceId, domain: 'ASSOCIATION', claim_code: exact ? 'SSO_EXACT_TRIGGER_IDENTITY_CORROBORATED' : 'SSO_AND_MOTION_ON_DEMAND_INVESTIGATION', conclusion: exact ? 'SUPPORTS' : 'CONTEXT', reliability: 'VALID', origin: 'ASTRAGENTS_DETERMINISTIC', measurements: { tool_artifact_id: null, runner_artifact_sha256: verification.artifact_sha256, terminal_state: 'VERIFIED', conclusion: exact ? 'KNOWN_SSO_STRONG' : 'MOTION_AND_IDENTITY_UNRESOLVED', association_id: exact ? associationId : null, exact_identity_corroborated: exact }, provenance: { method: 'packet-bound-sso-investigation', version: 'live-sso-tool-v3', algorithm_dependencies: { sso_investigation: 'sso-investigation-evidence-verifier-v1' }, source_ids: sourceIds, as_of_jd: artifacts.evidence.cutoff_jd } };
  artifacts.evidence.evidence_items.push(expectedEvidence);
  if (exact) artifacts.evidence.associations.push({ id: associationId, type: 'SOLAR_SYSTEM_OBJECT', designation: verification.trigger_identity_corroboration.skybot_compatible_canonical_identity, angular_distance_arcsec: null, origin: 'AS_OF_CATALOG_SERVICE', source_ids: sourceIds, as_of_jd: artifacts.evidence.cutoff_jd, eligible_to_explain_event: true, limitation_codes: ['FULL_PHYSICAL_TRACK_NOT_ESTABLISHED'] });
  return { evidenceId, associationId };
}

async function packetArtifacts(packetContext, assignment, resources) {
  if (!record(packetContext?.packet) || !(packetContext.packetFiles instanceof Map)) throw new Error('CLOUD_REPLAY_PACKET_CONTEXT_MISSING');
  const { packet, packetFiles } = packetContext;
  if (!same(packet, parseJsonBytes(requireMember(packetFiles, 'packet.json'), 'Packet'))
    || packet.packet_id !== assignment.packetId || packet.snapshot?.trigger_candid !== assignment.triggerCandid
    || !sameJd(packet.snapshot?.cutoff_jd, assignment.triggerJd)) throw new Error('CLOUD_REPLAY_PACKET_CONTEXT_INVALID');
  const verification = await verifySciencePacket(packetFiles, resources.quorum);
  if (verification.status !== 'PASS') throw new Error('CLOUD_REPLAY_PACKET_VERIFICATION_FAILED');
  const artifacts = await buildLiveEvidenceArtifacts({ packet, packetFiles, verification, policy: resources.liveEvidence });
  if (artifacts.preflight.status !== 'READY') throw new Error('CLOUD_REPLAY_PACKET_PREFLIGHT_BLOCKED');
  return { artifacts, loaded: packetEvidenceInputs(packetContext) };
}

function boundRawDecision(rawBytes, journal) {
  // Match CodexAppServer's parseJsonDocument(..., { allowMarkdownFence: true })
  // and bindLiveScientistDecision: disclosure is controller-owned, not model-owned.
  let text = decodeUtf8(rawBytes).replace(/^\uFEFF/u, '').trim();
  const fenced = text.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/iu);
  if (fenced) text = fenced[1].trim();
  let model;
  try { model = JSON.parse(text); } catch { throw new Error('CLOUD_REPLAY_RAW_DECISION_MISMATCH'); }
  if (!record(model) || !record(model.next_test)) throw new Error('CLOUD_REPLAY_RAW_DECISION_MISMATCH');
  return {
    ...model,
    watch_plan: model.watch_plan ? { revisit_after_hours: model.watch_plan.revisit_after_hours, flip_condition: model.next_test.flip_condition } : null,
    completed_evidence_artifact_ids: journal.artifacts.filter((item) => item.status === 'COMPLETED').map((item) => item.artifact_id),
    failed_tool_attempt_ids: journal.artifacts.filter((item) => item.status === 'FAILED').map((item) => item.artifact_id),
  };
}

function verifyReportProjection(report, artifacts) {
  const decision = report.decision;
  const cited = new Set([
    ...decision.primary_hypothesis.supporting_evidence_ids, ...decision.primary_hypothesis.contradicting_evidence_ids,
    ...decision.strongest_alternative.supporting_evidence_ids, ...decision.strongest_alternative.contradicting_evidence_ids,
    ...decision.next_test.basis_evidence_ids,
  ]);
  const association = artifacts.evidence.associations.find((item) => item.id === decision.selected_association_id) ?? null;
  if (report.result !== decision.result || !same(report.resolved_evidence, artifacts.evidence.evidence_items.filter((item) => cited.has(item.id)))
    || !same(report.resolved_association, association) || !same(report.visual_observations, decision.visual_observations)
    || !same(report.missing_evidence, artifacts.evidence.missing_evidence)) throw new Error('CLOUD_REPLAY_REPORT_PROJECTION_MISMATCH');
}

function packetTarget(packet) {
  const coordinates = packet.coordinates ?? {};
  return { ra_deg: Number(coordinates.ra_deg), dec_deg: Number(coordinates.dec_deg), trigger_mjd: Number(packet.snapshot.cutoff_jd) - 2400000.5, trigger_jd: Number(packet.snapshot.cutoff_jd), trigger_candid: String(packet.snapshot.trigger_candid) };
}

async function verifyMultiwavelengthArtifacts({ journal, members, attemptDirectory, external, packetContext, binding, bindingBytes, trustedConfig }) {
  const expected = [];
  for (const item of journal.artifacts) {
    if (item.tool !== 'investigate_multiwavelength' || item.status !== 'COMPLETED') continue;
    const domains = item.request.arguments.domains;
    if (!Array.isArray(domains) || domains.length !== 1 || !DOMAINS.has(String(domains[0]))) throw new Error('CLOUD_REPLAY_MULTIWAVELENGTH_REQUEST_INVALID');
    const payload = primaryPayload(await parseToolResult(members, attemptDirectory, item));
    if (!record(payload) || typeof payload.investigation_artifact_file !== 'string' || !/^[A-Za-z0-9_.:-]{1,255}\.zip$/u.test(payload.investigation_artifact_file) || typeof payload.investigation_artifact_sha256 !== 'string' || !HASH.test(payload.investigation_artifact_sha256)) throw new Error('CLOUD_REPLAY_MULTIWAVELENGTH_RESULT_INVALID');
    expected.push({ item, domain: domains[0], name: payload.investigation_artifact_file, sha256: payload.investigation_artifact_sha256, payload });
  }
  if (expected.length > 4 || new Set(expected.map((item) => item.domain)).size !== expected.length || expected.length !== (external ?? []).length) throw new Error('CLOUD_REPLAY_MULTIWAVELENGTH_SET_INVALID');
  if (expected.some((item) => !(external ?? []).some((candidate) => candidate.domain === item.domain && candidate.sha256 === item.sha256 && (candidate.name ?? candidate.file) === item.name))) throw new Error('CLOUD_REPLAY_MULTIWAVELENGTH_SET_MISMATCH');
  if (!expected.length) return [];
  if (!packetContext?.packet || !packetContext?.packetFiles || !(bindingBytes instanceof Uint8Array)) throw new Error('CLOUD_REPLAY_MULTIWAVELENGTH_CONTEXT_MISSING');
  const output = [];
  for (const item of expected) {
    const artifact = (external ?? []).find((candidate) => candidate.domain === item.domain && candidate.sha256 === item.sha256 && (candidate.name ?? candidate.file) === item.name);
    if (!(artifact.bytes instanceof Uint8Array) || await sha256Hex(artifact.bytes) !== artifact.sha256) throw new Error('CLOUD_REPLAY_MULTIWAVELENGTH_ARTIFACT_INVALID');
    const replay = await replayMwArtifact(artifact.bytes, { packet: packetContext.packet, binding, bindingBytes, target: packetTarget(packetContext.packet), trustedConfig });
    if (!same(replay.modelPayload, item.payload.model_payload)) throw new Error('CLOUD_REPLAY_MULTIWAVELENGTH_REPLAY_MISMATCH');
    output.push(artifact.name ?? artifact.file);
  }
  return output;
}

export async function verifyCloudScientistSessionBytes({ members, assignment, resources = defaultResources, ssoVerification, multiwavelength = [], packetContext = null } = {}) {
  const inventory = validateSessionMembers(members), selectedResources = { ...defaultResources, ...resources, policy: resources.policy ?? resources.liveScientist, baseSchema: resources.baseSchema ?? resources.decisionSchema, reportSchema: resources.reportSchema ?? defaultResources.reportSchema, outcomeSchema: resources.outcomeSchema ?? defaultResources.outcomeSchema, completionSchema: resources.completionSchema ?? defaultResources.completionSchema, multiwavelength: resources.multiwavelength ?? defaultResources.multiwavelength };
  const policy = selectedResources.policy;
  if (!assignment || assignment.protocolVersion !== CURRENT_PROTOCOL_VERSION || policy?.schema_version !== 'live-scientist-policy-v3' || policy.policy_version !== 'live-scientist-session-v3-adaptive' || policy.requested_model !== CURRENT_MODEL || policy.reasoning_effort !== CURRENT_REASONING_EFFORT) throw new Error('CLOUD_REPLAY_PROTOCOL_UNSUPPORTED');
  const reportBytes = requireMember(members, LIVE_REPORT_FILE), report = parseJsonBytes(reportBytes, 'Scientist report');
  if (!record(report) || !record(report.execution) || !Array.isArray(report.execution.attempts) || !record(report.scientist_session) || report.schema_version !== 'live-scientist-report-v1' || report.packet_id !== assignment.packetId || report.execution.packet_sha256 !== assignment.packetArchiveSha256 || report.execution.attempt_count !== 1 || report.execution.requested_model !== CURRENT_MODEL || report.execution.runtime_model_identifier !== CURRENT_MODEL || report.execution.reasoning_effort !== CURRENT_REASONING_EFFORT) throw new Error('CLOUD_REPLAY_REPORT_BINDING_INVALID');
  const attempt = report.execution.attempts[0]; if (!attempt || attempt.attempt !== 1 || attempt.runtime_model_identifier !== CURRENT_MODEL || attempt.raw_output_file !== LIVE_RAW_OUTPUT_FILE) throw new Error('CLOUD_REPLAY_TURN_BINDING_INVALID');
  if (report.scientist_session.attempt_directory !== inventory.attemptDirectory) throw new Error('CLOUD_REPLAY_ATTEMPT_PATH_INVALID');
  const binding = parseBinding(parseMember(members, `${inventory.attemptDirectory}/decision-binding.json`, 'Scientist decision binding'));
  if (binding.packet_id !== assignment.packetId || binding.packet_sha256 !== assignment.packetArchiveSha256 || binding.trigger_candid !== assignment.triggerCandid || !sameJd(binding.trigger_jd, assignment.triggerJd) || binding.object_fingerprint !== assignment.objectFingerprint || binding.session_id !== assignment.assignmentId || binding.decision_attempt_id !== report.scientist_session.decision_attempt_id || binding.decision_attempt_id !== report.execution.run_id) throw new Error('CLOUD_REPLAY_DECISION_BINDING_INVALID');
  const outcome = parseMember(members, `${inventory.attemptDirectory}/${LIVE_OUTCOME_FILE}`, 'Scientist outcome'), rawBytes = requireMember(members, `${inventory.attemptDirectory}/${LIVE_RAW_OUTPUT_FILE}`);
  if (await sha256Hex(rawBytes) !== outcome.accepted_raw_output_sha256 || !same(outcome.report, report)) throw new Error('CLOUD_REPLAY_OUTCOME_BINDING_INVALID');
  if (report.scientist_session.sso_source !== 'RUNNER_PREVERIFIED') throw new Error('CLOUD_REPLAY_RUNNER_SSO_EVIDENCE_MISSING');
  const { artifacts, loaded } = await packetArtifacts(packetContext, assignment, selectedResources);
  const runner = await expectedRunnerSso(artifacts, binding.decision_attempt_id, ssoVerification, Boolean(loaded.timeline.motionFit));
  if (!same(artifacts.evidence, report.evidence_bundle) || !same(artifacts.manifest, report.model_visible_manifest)
    || !same(artifacts.preflight, report.preflight)) throw new Error('CLOUD_REPLAY_PACKET_ARTIFACT_MISMATCH');
  const decisionSchema = dynamicDecisionSchema(selectedResources.baseSchema, artifacts, policy, runner.evidenceId, runner.associationId), registry = schemaRegistry({ decisionSchema, reportSchema: selectedResources.reportSchema, outcomeSchema: selectedResources.outcomeSchema, completionSchema: selectedResources.completionSchema });
  validateJsonSchema(report, selectedResources.reportSchema, { registry });
  validateJsonSchema(outcome, selectedResources.outcomeSchema, { registry });
  const journalBytes = requireMember(members, report.scientist_session.journal_file);
  if (await sha256Hex(journalBytes) !== report.scientist_session.journal_sha256) throw new Error('LIVE_SCIENTIST_SESSION_JOURNAL_HASH_MISMATCH');
  const journal = parseJsonBytes(journalBytes, 'Scientific tool journal');
  await validateJournal(journal, members, inventory.attemptDirectory);
  await verifyPacketToolResults({ journal, members, attemptDirectory: inventory.attemptDirectory, loaded, artifacts, packetFiles: packetContext.packetFiles });
  if (!same(boundRawDecision(rawBytes, journal), report.decision)) throw new Error('CLOUD_REPLAY_RAW_DECISION_MISMATCH');
  await verifyMultiwavelengthArtifacts({ journal, members, attemptDirectory: inventory.attemptDirectory, external: multiwavelength, packetContext, binding, bindingBytes: members.get(`${inventory.attemptDirectory}/decision-binding.json`), trustedConfig: selectedResources.multiwavelength });
  await verifyExtension({ extension: report.scientist_session, report, journal, members, attemptDirectory: inventory.attemptDirectory, attempt, suppliedExternal: multiwavelength });
  validateDecisionSemantics(report.decision, artifacts, policy, report.scientist_session);
  verifyReportProjection(report, artifacts);
  if (!same(projectDecision(report.decision, artifacts, policy), report.public_result)) throw new Error('CLOUD_REPLAY_PUBLIC_RESULT_MISMATCH');
  const completionBytes = requireMember(members, LIVE_COMPLETION_FILE), completion = parseCompletion(parseJsonBytes(completionBytes, 'Scientist completion'));
  if (completion.packet_id !== assignment.packetId || completion.candid !== assignment.triggerCandid || !sameJd(Number(completion.jd), assignment.triggerJd) || completion.object_fingerprint !== assignment.objectFingerprint || completion.session_id !== assignment.assignmentId || completion.decision_attempt_id !== binding.decision_attempt_id || completion.result !== report.result || completion.report_sha256 !== await sha256Hex(reportBytes)) throw new Error('CLOUD_REPLAY_COMPLETION_BINDING_INVALID');
  return { reportBytes, completionBytes, report, completion, binding };
}

export { validateSessionMembers, parseBinding, parseCompletion, primaryPayload };
