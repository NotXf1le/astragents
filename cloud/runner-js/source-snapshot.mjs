import { canonical, compareText, parseJsonBytes, sha256Hex, stableJson, utf8 } from './json.mjs';
import { canonicalCandid } from './provider-boundaries.mjs';
import { readBoundedZip, writeStoredZip } from './zip.mjs';
import { HISTORY_NORMALIZATION_VERSION, LEGACY_HISTORY_NORMALIZATION } from './packet.mjs';

export const SOURCE_SNAPSHOT_SCHEMA_VERSION = 'babamul-packet-source-snapshot-v1';
export const SOURCE_SNAPSHOT_FORMAT_VERSION = 'astragents-source-snapshot-zip-v1';
export const SOURCE_SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024;
export const SOURCE_SNAPSHOT_MAX_ENTRY_BYTES = 16 * 1024 * 1024;
export const SOURCE_SNAPSHOT_MAX_ENTRIES = 64;

const HASH = /^[a-f0-9]{64}$/u;
const CANDID = /^(?:0|[1-9][0-9]{0,31})$/u;
const PACKET_ID = /^agpkt_[a-f0-9]{16}$/u;
const sameValue = (left, right) => stableJson(left) === stableJson(right);
const SENSITIVE_KEYS = new Set([
  'authorization', 'api_token', 'access_token', 'refresh_token', 'password',
  'cookie', 'credentials', 'secret',
]);

function valueOf(object, key, fallback = undefined) {
  if (object && typeof object === 'object') return Object.hasOwn(object, key) ? object[key] : fallback;
  return fallback;
}

function plain(value, depth = 0) {
  if (depth > 20) throw new Error('SOURCE_SNAPSHOT_DEPTH_LIMIT_EXCEEDED');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    if (typeof value === 'string' && new TextEncoder().encode(value).length > 1024 * 1024) {
      throw new Error('SOURCE_SNAPSHOT_STRING_LIMIT_EXCEEDED');
    }
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('SOURCE_SNAPSHOT_NONFINITE_NUMBER');
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 100_000) throw new Error('SOURCE_SNAPSHOT_ARRAY_LIMIT_EXCEEDED');
    return value.map((item) => plain(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length > 10_000) throw new Error('SOURCE_SNAPSHOT_OBJECT_LIMIT_EXCEEDED');
    return Object.fromEntries(keys.map((key) => [key, plain(value[key], depth + 1)]));
  }
  throw new Error('SOURCE_SNAPSHOT_UNSUPPORTED_VALUE');
}

function rejectSensitiveContent(value) {
  if (Array.isArray(value)) {
    for (const item of value) rejectSensitiveContent(item);
    return;
  }
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string' && (value.toLowerCase().startsWith('bearer ') || value.startsWith('ags_rt_'))) {
      throw new Error('SOURCE_SNAPSHOT_SENSITIVE_VALUE_REJECTED');
    }
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    const normalized = key.toLowerCase().replaceAll('-', '_');
    if (SENSITIVE_KEYS.has(normalized) || normalized.endsWith('_token')
      || normalized.endsWith('_password') || normalized.endsWith('_secret')) {
      throw new Error('SOURCE_SNAPSHOT_SENSITIVE_FIELD_REJECTED');
    }
    rejectSensitiveContent(item);
  }
}

function alertIdentity(alert) {
  if (!alert || typeof alert !== 'object' || !alert.candidate || typeof alert.candidate !== 'object') {
    throw new Error('SOURCE_SNAPSHOT_ALERT_INVALID');
  }
  const objectId = alert.objectId ?? alert.object_id;
  const candid = alert.candid ?? alert.candidate.candid;
  const jd = Number(alert.candidate.jd);
  if (typeof objectId !== 'string' || !objectId || !Number.isFinite(jd)) {
    throw new Error('SOURCE_SNAPSHOT_ALERT_IDENTITY_INVALID');
  }
  let normalized;
  try { normalized = canonicalCandid(candid); } catch { throw new Error('SOURCE_SNAPSHOT_CANDID_INVALID'); }
  return [objectId, normalized, jd];
}

function cutoutBytes(value, key) {
  const bytes = value && typeof value === 'object' ? value[key] : undefined;
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error(`SOURCE_SNAPSHOT_CUTOUT_INVALID:${key}`);
  if (bytes.length > SOURCE_SNAPSHOT_MAX_ENTRY_BYTES) throw new Error(`SOURCE_SNAPSHOT_CUTOUT_SIZE_INVALID:${key}`);
  return bytes.slice();
}

function requestRecord(survey, args, kwargs) {
  return plain({ survey, args: [...args], kwargs: { ...kwargs } });
}

function callProvider(provider, index, method, survey, args, kwargs) {
  if (Array.isArray(provider)) return provider[index](survey, ...args, ...Object.entries(kwargs).map(([key, value]) => ({ key, value })));
  const fn = provider?.[method];
  if (typeof fn !== 'function') throw new Error('SOURCE_SNAPSHOT_PROVIDER_CLIENT_INVALID');
  if (method === 'getAlerts') return fn.call(provider, args[0]);
  if (method === 'getCrossMatches') return fn.call(provider, args[0]);
  if (method === 'getCutouts') return fn.call(provider, args[0]);
  if (method === 'getObject') return fn.call(provider, args[0]);
  if (method === 'getProfile') return fn.call(provider);
  throw new Error('SOURCE_SNAPSHOT_PROVIDER_CLIENT_INVALID');
}

function callTuple(provider, index, method, survey, args, kwargs) {
  if (Array.isArray(provider)) return provider[index](survey, ...args, ...Object.entries(kwargs).map(([key, value]) => ({ key, value })));
  const fn = provider?.[method];
  if (typeof fn !== 'function') throw new Error('SOURCE_SNAPSHOT_PROVIDER_CLIENT_INVALID');
  return method === 'getAlerts' ? fn.call(provider, args[0])
    : method === 'getCrossMatches' ? fn.call(provider, args[0])
      : method === 'getCutouts' ? fn.call(provider, args[0])
        : method === 'getObject' ? fn.call(provider, args[0])
          : fn.call(provider);
}

// The tuple form mirrors the Python provider boundary exactly:
// (get_alerts, get_cross_matches, get_cutouts, get_object, get_profile).
export class PacketSourceRecorder {
  constructor({ providerClient, selectedTriggerAlert, scanWindows, query, fetchedAtUtc }) {
    if (!providerClient || (Array.isArray(providerClient) && providerClient.length !== 5)) {
      throw new Error('SOURCE_SNAPSHOT_PROVIDER_CLIENT_INVALID');
    }
    this.provider = providerClient;
    this.selectedTriggerAlert = plain(selectedTriggerAlert);
    this.scanWindows = plain(scanWindows);
    this.query = plain(query);
    this.fetchedAtUtc = fetchedAtUtc;
    this.objectResponse = null;
    this.alertsResponse = null;
    this.crossMatchesResponse = null;
    this.cutouts = new Map();
    this.objectRequest = null;
    this.alertsRequest = null;
    this.crossMatchesRequest = null;
  }

  providerClient() {
    const recorder = this;
    const recordedAlerts = async function recordedAlerts(survey, ...args) {
      const kwargs = {};
      const response = await callTuple(recorder.provider, 0, 'getAlerts', survey, args, kwargs);
      const request = requestRecord(survey, args, kwargs);
      const responsePlain = plain(response);
      if (recorder.alertsResponse !== null
        && (JSON.stringify(request) !== JSON.stringify(recorder.alertsRequest)
          || JSON.stringify(responsePlain) !== JSON.stringify(recorder.alertsResponse))) {
        throw new Error('SOURCE_SNAPSHOT_ALERTS_REQUEST_REPEATED_INCOHERENTLY');
      }
      recorder.alertsRequest = request;
      recorder.alertsResponse = responsePlain;
      return response;
    };
    const recordedCrossMatches = async function recordedCrossMatches(survey, ...args) {
      const kwargs = {};
      const response = await callTuple(recorder.provider, 1, 'getCrossMatches', survey, args, kwargs);
      const request = requestRecord(survey, args, kwargs);
      const responsePlain = plain(response);
      if (recorder.crossMatchesRequest !== null
        && (JSON.stringify(request) !== JSON.stringify(recorder.crossMatchesRequest)
          || JSON.stringify(responsePlain) !== JSON.stringify(recorder.crossMatchesResponse))) {
        throw new Error('SOURCE_SNAPSHOT_CROSSMATCH_REQUEST_REPEATED_INCOHERENTLY');
      }
      recorder.crossMatchesRequest = request;
      recorder.crossMatchesResponse = responsePlain;
      return response;
    };
    const recordedCutouts = async function recordedCutouts(survey, candid, ...args) {
      if (survey !== 'ZTF' || args.length) throw new Error('SOURCE_SNAPSHOT_CUTOUT_REQUEST_INVALID');
      const response = await callTuple(recorder.provider, 2, 'getCutouts', survey, [candid], {});
      const normalizedCandid = canonicalCandid(candid);
      const planes = {
        science: cutoutBytes(response, 'cutoutScience'),
        template: cutoutBytes(response, 'cutoutTemplate'),
        difference: cutoutBytes(response, 'cutoutDifference'),
      };
      const previous = recorder.cutouts.get(normalizedCandid);
      if (previous && ['science', 'template', 'difference'].some((plane) => (
        JSON.stringify([...previous[plane]]) !== JSON.stringify([...planes[plane]])
      ))) throw new Error('SOURCE_SNAPSHOT_CUTOUT_REPEATED_INCOHERENTLY');
      recorder.cutouts.set(normalizedCandid, planes);
      return response;
    };
    const recordedObject = async function recordedObject(survey, ...args) {
      const kwargs = {};
      const response = await callTuple(recorder.provider, 3, 'getObject', survey, args, kwargs);
      const request = requestRecord(survey, args, kwargs);
      const responsePlain = plain(response);
      if (recorder.objectResponse !== null
        && (JSON.stringify(request) !== JSON.stringify(recorder.objectRequest)
          || JSON.stringify(responsePlain) !== JSON.stringify(recorder.objectResponse))) {
        throw new Error('SOURCE_SNAPSHOT_OBJECT_REQUEST_REPEATED_INCOHERENTLY');
      }
      recorder.objectRequest = request;
      recorder.objectResponse = responsePlain;
      return response;
    };
    const recordedProfile = async function recordedProfile(survey, ...args) {
      return callTuple(recorder.provider, 4, 'getProfile', survey, args, {});
    };
    return [recordedAlerts, recordedCrossMatches, recordedCutouts, recordedObject, recordedProfile];
  }

  async write({ packetParameters, packetId, packetContentSha256, packetManifest, packetCounts }) {
    if (Object.hasOwn(packetParameters,'history_normalization') && packetParameters.history_normalization !== HISTORY_NORMALIZATION_VERSION) throw new Error('SOURCE_SNAPSHOT_PACKET_BUILD_INVALID');
    if (this.objectResponse === null || this.objectRequest === null) throw new Error('SOURCE_SNAPSHOT_OBJECT_RESPONSE_MISSING');
    if (this.alertsResponse === null || this.alertsRequest === null) throw new Error('SOURCE_SNAPSHOT_ALERTS_RESPONSE_MISSING');
    if (!this.cutouts.size) throw new Error('SOURCE_SNAPSHOT_CUTOUTS_MISSING');
    if (!HASH.test(packetContentSha256) || await sha256Hex(packetManifest) !== packetContentSha256) {
      throw new Error('SOURCE_SNAPSHOT_PACKET_MANIFEST_INVALID');
    }
    let packetManifestText;
    try { packetManifestText = new TextDecoder('utf-8', { fatal: true }).decode(packetManifest); } catch {
      throw new Error('SOURCE_SNAPSHOT_PACKET_MANIFEST_INVALID');
    }
    const entries = new Map();
    const cutoutManifest = {};
    for (const candid of [...this.cutouts.keys()].sort(compareText)) {
      const planes = this.cutouts.get(candid);
      cutoutManifest[candid] = {};
      for (const plane of ['difference', 'science', 'template']) {
        const payload = planes[plane];
        const name = `cutouts/${candid}/${plane}.fits`;
        entries.set(name, payload);
        cutoutManifest[candid][plane] = {
          path: name,
          sha256: await sha256Hex(payload),
          byte_length: payload.length,
        };
      }
    }
    const source = {
      schema_version: SOURCE_SNAPSHOT_SCHEMA_VERSION,
      archive_format: SOURCE_SNAPSHOT_FORMAT_VERSION,
      source: 'BABAMUL', survey: 'ZTF', fetched_at_utc: this.fetchedAtUtc,
      selection_query: this.query, scan_windows: this.scanWindows,
      selected_trigger_alert: this.selectedTriggerAlert,
      provider_requests: { object: this.objectRequest, alerts: this.alertsRequest, cross_matches: this.crossMatchesRequest },
      provider_responses: {
        object: this.objectResponse, alerts: this.alertsResponse,
        cross_matches: this.crossMatchesResponse, cutouts: cutoutManifest,
      },
      packet_build: {
        ...plain(packetParameters), native_astrometry_fetch: false,
        expected_packet_id: packetId, expected_packet_content_sha256: packetContentSha256,
        expected_packet_manifest: packetManifestText, expected_counts: plain(packetCounts),
      },
    };
    rejectSensitiveContent(source);
    entries.set('source.json', utf8(`${JSON.stringify(canonical(source))}\n`));
    let registry = '';
    for (const name of [...entries.keys()].sort(compareText)) registry += `${await sha256Hex(entries.get(name))}  ${name}\n`;
    entries.set('SHA256SUMS', utf8(registry));
    const total = [...entries.values()].reduce((sum, value) => sum + value.length, 0);
    if ([...entries.values()].some((value) => value.length > SOURCE_SNAPSHOT_MAX_ENTRY_BYTES)
      || entries.size > SOURCE_SNAPSHOT_MAX_ENTRIES || total > SOURCE_SNAPSHOT_MAX_BYTES) {
      throw new Error('SOURCE_SNAPSHOT_SIZE_LIMIT_EXCEEDED');
    }
    const zipBytes = writeStoredZip(entries);
    return { files: entries, source, zipBytes, sha256: await sha256Hex(zipBytes) };
  }
}

export class PacketSourceReplay {
  constructor(source, entries) {
    this.source = source; this.entries = entries; this.packetBuild = source.packet_build;
    const responses = source.provider_responses, requests = source.provider_requests;
    this.object = responses.object; this.alerts = responses.alerts; this.crossMatches = responses.cross_matches;
    this.objectRequest = requests.object; this.alertsRequest = requests.alerts; this.crossRequest = requests.cross_matches;
    this.cutoutManifest = responses.cutouts;
    this.objectCalled = false; this.alertsCalled = false; this.crossCalled = false; this.cutoutsCalled = new Set();
  }

  providerClient() {
    const replay = this;
    const request = (survey, args, kwargs) => requestRecord(survey, args, kwargs);
    return [
      async (survey, ...args) => {
        if (!sameValue(request(survey, args, {}), replay.alertsRequest)) throw new Error('SOURCE_SNAPSHOT_ALERTS_REQUEST_MISMATCH');
        replay.alertsCalled = true; return [...replay.alerts];
      },
      async (survey, ...args) => {
        if (!replay.crossRequest || !sameValue(request(survey, args, {}), replay.crossRequest)) throw new Error('SOURCE_SNAPSHOT_CROSSMATCH_REQUEST_MISMATCH');
        replay.crossCalled = true; return replay.crossMatches;
      },
      async (survey, candid, ...args) => {
        if (survey !== 'ZTF' || args.length) throw new Error('SOURCE_SNAPSHOT_CUTOUT_REQUEST_MISMATCH');
        const normalized = canonicalCandid(candid), manifest = replay.cutoutManifest[normalized];
        if (!manifest) throw new Error('SOURCE_SNAPSHOT_CUTOUT_NOT_CAPTURED');
        replay.cutoutsCalled.add(normalized);
        return {
          candid: normalized,
          cutoutScience: replay.entries.get(manifest.science.path),
          cutoutTemplate: replay.entries.get(manifest.template.path),
          cutoutDifference: replay.entries.get(manifest.difference.path),
        };
      },
      async (survey, ...args) => {
        if (!sameValue(request(survey, args, {}), replay.objectRequest)) throw new Error('SOURCE_SNAPSHOT_OBJECT_REQUEST_MISMATCH');
        replay.objectCalled = true; return replay.object;
      },
      async () => { throw new Error('SOURCE_SNAPSHOT_PROFILE_REQUEST_NOT_CAPTURED'); },
    ];
  }

  assertConsumed() {
    const expected = new Set(Object.keys(this.cutoutManifest));
    if (!this.objectCalled || !this.alertsCalled) throw new Error('SOURCE_SNAPSHOT_REQUIRED_RESPONSE_NOT_REPLAYED');
    if (expected.size !== this.cutoutsCalled.size || [...expected].some((key) => !this.cutoutsCalled.has(key))) throw new Error('SOURCE_SNAPSHOT_CUTOUT_SET_NOT_REPLAYED');
    if (this.crossRequest !== null && !this.crossCalled) throw new Error('SOURCE_SNAPSHOT_CROSSMATCH_NOT_REPLAYED');
  }
}

function validateSnapshotEntries(entries) {
  if (!(entries instanceof Map) || entries.size > SOURCE_SNAPSHOT_MAX_ENTRIES) throw new Error('SOURCE_SNAPSHOT_ENTRY_LIMIT_EXCEEDED');
  let total = 0;
  for (const [name, value] of entries) {
    if (!name || name.includes('\\') || name.startsWith('/') || name.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('SOURCE_SNAPSHOT_ARCHIVE_PATH_INVALID');
    if (!(value instanceof Uint8Array) || value.length > SOURCE_SNAPSHOT_MAX_ENTRY_BYTES) throw new Error('SOURCE_SNAPSHOT_ENTRY_SIZE_EXCEEDED');
    total += value.length;
  }
  if (total > SOURCE_SNAPSHOT_MAX_BYTES || !entries.has('source.json') || !entries.has('SHA256SUMS')) throw new Error('SOURCE_SNAPSHOT_REQUIRED_ENTRY_MISSING');
}

export async function loadPacketSourceSnapshotBytes(bytes) {
  const entries = await readBoundedZip(bytes, {
    maxEntries: SOURCE_SNAPSHOT_MAX_ENTRIES,
    maxBytes: SOURCE_SNAPSHOT_MAX_BYTES,
    maxEntryBytes: SOURCE_SNAPSHOT_MAX_ENTRY_BYTES,
  });
  validateSnapshotEntries(entries);
  let registryText;
  try { registryText = new TextDecoder('utf-8', { fatal: true }).decode(entries.get('SHA256SUMS')); } catch { throw new Error('SOURCE_SNAPSHOT_REGISTRY_INVALID'); }
  const registry = new Map();
  for (const line of registryText.split(/\r?\n/u).filter(Boolean)) {
    if (line.length < 67 || line.slice(64, 66) !== '  ' || !HASH.test(line.slice(0, 64)) || registry.has(line.slice(66))) throw new Error('SOURCE_SNAPSHOT_REGISTRY_INVALID');
    registry.set(line.slice(66), line.slice(0, 64));
  }
  const expected = new Set([...entries.keys()].filter((name) => name !== 'SHA256SUMS'));
  const names = [...registry.keys()];
  if (registry.size !== expected.size || names.some((name) => !expected.has(name)) || names.some((name, index) => index && compareText(names[index - 1], name) > 0)) throw new Error('SOURCE_SNAPSHOT_REGISTRY_INCOHERENT');
  for (const [name, digest] of registry) if (await sha256Hex(entries.get(name)) !== digest) throw new Error('SOURCE_SNAPSHOT_ENTRY_HASH_MISMATCH');
  const source = parseJsonBytes(entries.get('source.json'), 'SOURCE_SNAPSHOT_MANIFEST');
  if (!source || Array.isArray(source) || source.schema_version !== SOURCE_SNAPSHOT_SCHEMA_VERSION || source.archive_format !== SOURCE_SNAPSHOT_FORMAT_VERSION || source.source !== 'BABAMUL' || source.survey !== 'ZTF') throw new Error('SOURCE_SNAPSHOT_VERSION_INVALID');
  const build = source.packet_build;
  const fields = ['object_id', 'snapshot_jd', 'trigger_candid', 'trigger_jd_tolerance_days', 'max_cutout_epochs', 'history_days', 'include_broker_scores', 'decision_started_at_utc', 'known_history_partial_reasons', 'native_astrometry_fetch', 'expected_packet_id', 'expected_packet_content_sha256', 'expected_packet_manifest', 'expected_counts'];
  if (build && typeof build === 'object' && Object.hasOwn(build,'history_normalization')) {
    if (build.history_normalization !== HISTORY_NORMALIZATION_VERSION) throw new Error('SOURCE_SNAPSHOT_PACKET_BUILD_INVALID');
    fields.push('history_normalization');
  }
  if (!build || typeof build !== 'object' || Object.keys(build).sort().join('\0') !== fields.sort().join('\0') || build.native_astrometry_fetch !== false || typeof build.object_id !== 'string' || !build.object_id || !CANDID.test(String(build.trigger_candid)) || !Number.isFinite(build.snapshot_jd) || !PACKET_ID.test(String(build.expected_packet_id)) || build.decision_started_at_utc !== source.fetched_at_utc || !Array.isArray(build.known_history_partial_reasons) || build.known_history_partial_reasons.some((item) => typeof item !== 'string') || !HASH.test(String(build.expected_packet_content_sha256)) || await sha256Hex(utf8(build.expected_packet_manifest)) !== build.expected_packet_content_sha256) throw new Error('SOURCE_SNAPSHOT_PACKET_BUILD_INVALID');
  const [selectedObject, selectedCandid, selectedJd] = alertIdentity(source.selected_trigger_alert);
  if (selectedObject !== build.object_id || selectedCandid !== String(build.trigger_candid) || Math.abs(selectedJd - Number(build.snapshot_jd)) > Number(build.trigger_jd_tolerance_days)) throw new Error('SOURCE_SNAPSHOT_TRIGGER_BINDING_INVALID');
  if (!Array.isArray(source.scan_windows) || !source.scan_windows.length) throw new Error('SOURCE_SNAPSHOT_SCAN_WINDOWS_INVALID');
  let occurrences = 0;
  for (const window of source.scan_windows) {
    if (!window || typeof window !== 'object' || Object.keys(window).sort().join('\0') !== ['alerts', 'capture_scope', 'end_jd', 'provider_alert_count', 'start_jd'].sort().join('\0') || !Array.isArray(window.alerts) || !Number.isSafeInteger(window.provider_alert_count) || window.provider_alert_count < window.alerts.length || !['complete', 'consumed_prefix'].includes(window.capture_scope) || window.capture_scope === 'complete' && window.provider_alert_count !== window.alerts.length || window.capture_scope === 'consumed_prefix' && window.provider_alert_count <= window.alerts.length) throw new Error('SOURCE_SNAPSHOT_SCAN_WINDOWS_INVALID');
    const indexes = [];
    for (const [index, alert] of window.alerts.entries()) {
      const identity = alertIdentity(alert);
      if (identity[0] === selectedObject && identity[1] === selectedCandid) {
        if (!sameValue(alert, source.selected_trigger_alert)) throw new Error('SOURCE_SNAPSHOT_TRIGGER_REPRESENTATION_MISMATCH');
        indexes.push(index); occurrences += 1;
      }
    }
    if (window.capture_scope === 'consumed_prefix' && (indexes.length !== 1 || indexes[0] !== window.alerts.length - 1)) throw new Error('SOURCE_SNAPSHOT_SCAN_WINDOWS_INVALID');
  }
  if (occurrences !== 1) throw new Error('SOURCE_SNAPSHOT_TRIGGER_NOT_IN_SCAN_RESPONSE');
  const cutouts = source.provider_responses?.cutouts;
  if (!cutouts || typeof cutouts !== 'object' || !Object.keys(cutouts).length) throw new Error('SOURCE_SNAPSHOT_CUTOUT_MANIFEST_INVALID');
  const referenced = new Set(['source.json']);
  for (const [candid, planes] of Object.entries(cutouts)) {
    if (!CANDID.test(candid) || !planes || typeof planes !== 'object' || Object.keys(planes).sort().join('\0') !== 'difference\0science\0template') throw new Error('SOURCE_SNAPSHOT_CUTOUT_MANIFEST_INVALID');
    for (const plane of ['science', 'template', 'difference']) {
      const descriptor = planes[plane], name = `cutouts/${candid}/${plane}.fits`;
      if (!descriptor || descriptor.path !== name || !entries.has(name) || descriptor.byte_length !== entries.get(name).length || descriptor.sha256 !== await sha256Hex(entries.get(name))) throw new Error('SOURCE_SNAPSHOT_CUTOUT_MANIFEST_INVALID');
      referenced.add(name);
    }
  }
  if (referenced.size !== expected.size || [...expected].some((name) => !referenced.has(name))) throw new Error('SOURCE_SNAPSHOT_UNREFERENCED_ENTRY');
  rejectSensitiveContent(source);
  return new PacketSourceReplay(source, entries);
}

export async function loadPacketSourceSnapshot(input) {
  if (input instanceof Uint8Array) return loadPacketSourceSnapshotBytes(input);
  if (input instanceof Map) {
    validateSnapshotEntries(input);
    const zipBytes = writeStoredZip(input);
    return loadPacketSourceSnapshotBytes(zipBytes);
  }
  throw new Error('SOURCE_SNAPSHOT_ARCHIVE_INPUT_INVALID');
}

export async function replayPacketSourceSnapshot(snapshotBytes, { output, secret, buildPacket: build = null } = {}) {
  const replay = await loadPacketSourceSnapshot(snapshotBytes);
  const packetBuild = replay.packetBuild;
  const builder = build ?? (await import('./packet.mjs')).buildPacket;
  const result = await builder({
    objectId: packetBuild.object_id,
    outputDir: output,
    snapshotJd: Number(packetBuild.snapshot_jd), triggerCandid: String(packetBuild.trigger_candid),
    triggerJdToleranceDays: Number(packetBuild.trigger_jd_tolerance_days), maxCutoutEpochs: Number(packetBuild.max_cutout_epochs),
    historyDays: Number(packetBuild.history_days), includeBrokerScores: Boolean(packetBuild.include_broker_scores),
    secret, decisionStartedAtUtc: packetBuild.decision_started_at_utc,
    knownHistoryPartialReasons: packetBuild.known_history_partial_reasons,
    historyNormalization: packetBuild.history_normalization ?? LEGACY_HISTORY_NORMALIZATION,
    nativeAstrometryFetch: null, providerClient: replay.providerClient(),
  });
  replay.assertConsumed();
  if (result.packetId !== packetBuild.expected_packet_id || !sameValue(result.counts, packetBuild.expected_counts) || result.contentSha256 !== packetBuild.expected_packet_content_sha256) throw new Error('SOURCE_SNAPSHOT_PACKET_REPLAY_MISMATCH');
  return result;
}

export { plain as plainSourceValue, rejectSensitiveContent };
