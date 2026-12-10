import quorum from '../../resources/pipeline/config/quorum.json' with { type: 'json' };
import nativePolicy from '../../resources/pipeline/config/native_astrometry.json' with { type: 'json' };
import detectionSourceLedgerSchema from '../../resources/pipeline/schemas/detection_source_ledger.schema.json' with { type: 'json' };
import nativeAstrometrySchema from '../../resources/pipeline/schemas/native_astrometry.schema.json' with { type: 'json' };
import { decodeFitsImage } from './fits-image.mjs';
import { imageMetrics } from './image-metrics.mjs';
import { buildEpisodeSummary } from './episode.mjs';
import { fitAstrometricMotion } from './motion.mjs';
import { detectionRow, deriveAlertPositionCovariance, positiveDifference } from './detection-quality.mjs';
import { measureNativePositionCovariance } from './native-fit.mjs';
import { selectNativeMetadata, nativeProductBase } from './irsa-fetch.mjs';
import { verifyPacketMembers } from './packet-integrity.mjs';
import { packetContentHash } from './packet-integrity.mjs';
import { readBoundedZip } from './zip.mjs';
import { ASSOCIATION_EPOCH_INDEX_VERSION, DETECTION_EVENT_RECONCILIATION_VERSION, DETECTION_SOURCE_LEDGER_VERSION, FIELD_MATRIX_VERSION, NATIVE_ASTROMETRY_ALGORITHM_VERSION, NATIVE_ASTROMETRY_POLICY_VERSION, NATIVE_PRODUCT_PROVIDER_VERSION, RUNTIME_PROVENANCE_VERSION, HISTORY_NORMALIZATION_VERSION, NATIVE_HISTORY_FIELDS, nativePolicyHash } from './packet.mjs';
import { compareText, decodeUtf8, finite, integer, parseJsonBytes, sha256Hex, stableJson } from './json.mjs';
import { validateJsonSchema } from './schema.mjs';

const HASH = /^[a-f0-9]{64}$/u;
const PACKET_ID = /^agpkt_[a-f0-9]{16}$/u;
const CANDID = /^(?:0|[1-9][0-9]{0,31})$/u;
const INPUTS = {
  packet_dir: '.', packet_json: 'packet.json', detections: 'timeline/detections.csv',
  detection_source_ledger: 'verification/detection_source_ledger.json', epoch_metrics: 'timeline/epoch_metrics.json',
  motion_fit: 'timeline/motion_fit.json', native_astrometry: 'observations/epoch_NNN/native_astrometry.json',
  association_epoch_index: 'timeline/association_epoch_index.json', embedded_field_availability: 'context/embedded_field_availability.json',
  cutout_selection: 'timeline/cutout_selection.json', episode_summary: 'timeline/episode_summary.json',
  runtime_provenance: 'integrity/runtime_provenance.json',
};
const ALGORITHMS = {
  verifier: 'deterministic-packet-verifier-v4', detection_rule: 'ztf-alert-positive-v1',
  detection_event_reconciliation: DETECTION_EVENT_RECONCILIATION_VERSION, motion_model: 'astrometric-h0-h1-v1',
  image_metrics: 'nan-mask-centroid-dipole-v1', episode_summary: 'live-episode-model-comparison-v4', runtime_provenance: RUNTIME_PROVENANCE_VERSION,
};

function object(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : null; }
function same(left, right) { try { return stableJson(left) === stableJson(right); } catch { return false; } }
function readJson(files, name) { const bytes = files.get(name); if (!(bytes instanceof Uint8Array)) throw new Error(`MISSING:${name}`); return parseJsonBytes(bytes, name); }
function required(files, name) { const value = files.get(name); if (!(value instanceof Uint8Array) || !value.length) throw new Error(`MISSING:${name}`); return value; }
function schemaValid(value, schema) { try { validateJsonSchema(value, schema); return true; } catch { return false; } }

const DETECTION_EVENT_JD_TOLERANCE_DAYS = 1e-9;
const DETECTION_EVENT_COORDINATE_TOLERANCE_DEG = 1e-7;
const NATIVE_POSITION_FIELDS = [
  'position_uncertainty_arcsec', 'position_uncertainty_origin', 'position_uncertainty_provenance',
  'position_sigma_ra_cosdec_arcsec', 'position_sigma_dec_arcsec', 'position_correlation',
  'position_covariance_arcsec2',
];

function scientificValuesMatch(declared, measured) {
  if (typeof declared === 'boolean' || typeof measured === 'boolean') return declared === measured;
  if (typeof declared === 'number' && typeof measured === 'number') {
    return Number.isFinite(declared) && Number.isFinite(measured)
      && Math.abs(declared - measured) <= Math.max(1e-12, 1e-9 * Math.max(Math.abs(declared), Math.abs(measured)));
  }
  if (object(declared) && object(measured)) {
    const declaredKeys = Object.keys(declared), measuredKeys = Object.keys(measured);
    return same(declaredKeys.sort(compareText), measuredKeys.sort(compareText))
      && declaredKeys.every((key) => scientificValuesMatch(declared[key], measured[key]));
  }
  if (Array.isArray(declared) && Array.isArray(measured)) {
    return declared.length === measured.length && declared.every((value, index) => scientificValuesMatch(value, measured[index]));
  }
  return declared === measured;
}

function numericPair(value, left, right) {
  const first = finite(value?.[left]), second = finite(value?.[right]);
  return first === null || second === null ? null : [first, second];
}

function transportValuesMatch(left, right) {
  return Math.abs(left - right) <= 1e-4 * Math.max(Math.abs(left), Math.abs(right));
}

function ledgerPossibleSameEvent(left, right) {
  const leftJd = finite(left?.jd), rightJd = finite(right?.jd);
  if (leftJd === null || rightJd === null || Math.abs(leftJd - rightJd) > DETECTION_EVENT_JD_TOLERANCE_DAYS
    || left.band !== right.band || positiveDifference(left.isdiffpos) !== positiveDifference(right.isdiffpos)) return false;
  if (['pid', 'field', 'rcid'].some((field) => {
    const leftValue = integer(left[field]), rightValue = integer(right[field]);
    return leftValue !== null && rightValue !== null && leftValue !== rightValue;
  })) return false;
  return ledgerHasMatchingMeasurement(left, right);
}

function ledgerSignConflict(left, right) {
  const leftJd = finite(left?.jd), rightJd = finite(right?.jd);
  if (leftJd === null || rightJd === null || Math.abs(leftJd - rightJd) > DETECTION_EVENT_JD_TOLERANCE_DAYS
    || left.band !== right.band || positiveDifference(left.isdiffpos) === positiveDifference(right.isdiffpos)
    || ['pid', 'field', 'rcid'].some((field) => {
      const leftValue = integer(left[field]), rightValue = integer(right[field]);
      return leftValue !== null && rightValue !== null && leftValue !== rightValue;
    })) return false;
  return ledgerHasMatchingMeasurement(left, right);
}

function ledgerHasMatchingMeasurement(left, right) {
  const leftPid = integer(left?.pid), rightPid = integer(right?.pid);
  if (leftPid !== null && leftPid === rightPid) return true;
  const leftFieldRcid = numericPair(left, 'field', 'rcid'), rightFieldRcid = numericPair(right, 'field', 'rcid');
  if (leftFieldRcid && rightFieldRcid && same(leftFieldRcid, rightFieldRcid)) return true;
  for (const fields of [['psfFlux', 'psfFluxErr'], ['magpsf', 'sigmapsf'], ['ra_offset_deg', 'dec_offset_deg']]) {
    const leftPair = numericPair(left, fields[0], fields[1]), rightPair = numericPair(right, fields[0], fields[1]);
    if (!leftPair || !rightPair) continue;
    const coordinatePair = fields[0] === 'ra_offset_deg';
    return leftPair.every((value, index) => coordinatePair
      ? Math.abs(value - rightPair[index]) <= DETECTION_EVENT_COORDINATE_TOLERANCE_DEG
      : transportValuesMatch(value, rightPair[index]));
  }
  return false;
}

function ledgerMeasurementsCompatible(left, right) {
  if (!ledgerPossibleSameEvent(left, right)) return false;
  for (const fields of [['psfFlux', 'psfFluxErr'], ['magpsf', 'sigmapsf']]) {
    const leftPair = numericPair(left, fields[0], fields[1]), rightPair = numericPair(right, fields[0], fields[1]);
    if (leftPair && rightPair && !leftPair.every((value, index) => transportValuesMatch(value, rightPair[index]))) return false;
  }
  for (const field of ['diffmaglim', 'mindtoedge', 'drb']) {
    const leftValue = finite(left?.[field]), rightValue = finite(right?.[field]);
    if (leftValue !== null && rightValue !== null && !transportValuesMatch(leftValue, rightValue)) return false;
  }
  for (const field of ['nbad', 'nneg']) {
    const leftValue = integer(left?.[field]), rightValue = integer(right?.[field]);
    if (leftValue !== null && rightValue !== null && leftValue !== rightValue) return false;
  }
  if (left?.drbversion !== null && left?.drbversion !== undefined && right?.drbversion !== null && right?.drbversion !== undefined
    && String(left.drbversion) !== String(right.drbversion)) return false;
  const leftPosition = numericPair(left, 'ra_offset_deg', 'dec_offset_deg'), rightPosition = numericPair(right, 'ra_offset_deg', 'dec_offset_deg');
  return !leftPosition || !rightPosition || leftPosition.every((value, index) => Math.abs(value - rightPosition[index]) <= DETECTION_EVENT_COORDINATE_TOLERANCE_DEG);
}

function ledgerHasDetectionIdentity(measurement) {
  return integer(measurement?.pid) !== null
    || numericPair(measurement, 'field', 'rcid') !== null
    || [['psfFlux', 'psfFluxErr'], ['magpsf', 'sigmapsf'], ['ra_offset_deg', 'dec_offset_deg']]
      .some((fields) => numericPair(measurement, fields[0], fields[1]) !== null);
}

function timelineValueMatches(declared, measured) {
  if (measured === null || measured === undefined) return declared === null || declared === '' || declared === 'null';
  if (typeof measured === 'boolean') return positiveDifference(declared) === measured;
  if (typeof measured === 'number') {
    const parsed = finite(declared);
    return parsed !== null && Math.abs(parsed - measured) <= Math.max(1e-12, 1e-9 * Math.max(Math.abs(parsed), Math.abs(measured)));
  }
  return String(declared) === String(measured);
}

function parseCsv(bytes, name) {
  const text = decodeUtf8(bytes).replace(/\r\n?/gu, '\n');
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let index = 0; index <= text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else if (char !== undefined) cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n' || char === undefined) { row.push(cell); if (row.some((value) => value !== '')) rows.push(row); row = []; cell = ''; }
    else cell += char;
  }
  if (quoted) throw new Error(`CSV_INVALID:${name}`);
  if (!rows.length) return [];
  const fields = rows[0], output = [];
  for (const values of rows.slice(1)) {
    if (values.length !== fields.length) throw new Error(`CSV_ROW_INVALID:${name}`);
    output.push(Object.fromEntries(fields.map((field, index) => [field, values[index] === '' ? null : values[index]])));
  }
  return output;
}

function coerceDetectionRows(rows) {
  return rows.map((row) => {
    const result = { ...row };
    for (const field of ['time', 'jd', 'magpsf', 'sigmapsf', 'diffmaglim', 'psfFlux', 'psfFluxErr', 'snr_psf', 'mindtoedge_px', 'drb']) result[field] = finite(result[field]);
    for (const field of ['pid', 'field', 'rcid', 'nbad', 'nneg']) result[field] = integer(result[field]);
    for (const field of ['isdiffpos', 'valid_alert_positive_detection']) { if (result[field] === 'true') result[field] = true; else if (result[field] === 'false') result[field] = false; }
    return result;
  });
}

function discrepancy(check, code, extra = {}) { return { check, code, ...extra }; }
function compareNumber(actual, expected, tolerance = 1e-9) { return actual === expected || (typeof actual === 'number' && typeof expected === 'number' && Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) <= Math.max(tolerance, tolerance * Math.max(Math.abs(actual), Math.abs(expected)))); }

function validateRuntime(value) {
  if (!object(value) || value.schema_version !== '1.0' || value.collector_version !== RUNTIME_PROVENANCE_VERSION || !object(value.python) || !object(value.platform) || !object(value.packages) || !Array.isArray(value.missing_packages) || !['EXACT_DIRECT_VERSIONS_RECORDED', 'PARTIAL_DIRECT_VERSIONS_RECORDED'].includes(value.reproducibility_state)) return false;
  const expectedMissing = Object.keys(value.packages).filter((key) => value.packages[key] === null).sort(compareText);
  return same(expectedMissing, value.missing_packages) && ['implementation', 'version', 'major_minor'].every((key) => typeof value.python[key] === 'string' && value.python[key]) && ['system', 'release', 'machine'].every((key) => typeof value.platform[key] === 'string');
}

function validateNativeArtifact(value, packetPolicy) {
  if (!object(value) || !schemaValid(value, nativeAstrometrySchema)
    || value.schema_version !== 'ztf-native-astrometry-v1'
    || value.algorithm_version !== NATIVE_ASTROMETRY_ALGORITHM_VERSION
    || value.provider_version !== NATIVE_PRODUCT_PROVIDER_VERSION
    || value.policy_version !== NATIVE_ASTROMETRY_POLICY_VERSION
    || !HASH.test(String(value.policy_sha256))
    || !object(value.policy)
    || !same(value.policy, nativePolicy)
    || !['AVAILABLE', 'REJECTED', 'UNAVAILABLE', 'NOT_APPLICABLE'].includes(value.status)
    || !Array.isArray(value.limitation_codes)
    || value.policy_sha256 !== packetPolicy.native_astrometry_policy_sha256) return false;
  if (value.status === 'AVAILABLE') {
    return object(value.metadata) && value.products.length === 3
      && object(value.measurement) && object(value.diagnostics) && value.limitation_codes.length === 0;
  }
  if (value.status === 'REJECTED') {
    return object(value.metadata) && value.products.length === 3
      && value.measurement === null && object(value.diagnostics) && value.limitation_codes.length > 0;
  }
  return value.metadata === null && value.products.length === 0
    && value.measurement === null && value.limitation_codes.length > 0;
}

function validateLedger(ledger, detectionRows, detectionRule = quorum.detection_rule) {
  if (!object(ledger) || !schemaValid(ledger, detectionSourceLedgerSchema)
    || ledger.schema_version !== DETECTION_SOURCE_LEDGER_VERSION
    || ledger.reconciliation_version !== DETECTION_EVENT_RECONCILIATION_VERSION
    || ledger.status !== 'COMPLETE') return false;
  const records = ledger.records, events = ledger.events;
  const recordsById = new Map(), eventsById = new Map();
  for (const record of records) {
    if (recordsById.has(record.source_record_id)) return false;
    recordsById.set(record.source_record_id, record);
  }
  for (const event of events) {
    if (eventsById.has(event.canonical_event_id)) return false;
    eventsById.set(event.canonical_event_id, event);
  }
  if (ledger.counts.source_record_count !== records.length
    || ledger.counts.canonical_event_count !== events.length
    || ledger.counts.merged_source_record_count !== records.filter((item) => item.disposition === 'MERGED_ECHO').length
    || events.length !== detectionRows.length) return false;

  const sourceIndexes = new Map();
  for (const record of records) {
    const expectedId = `${record.source_kind}:${String(record.source_index).padStart(6, '0')}`;
    if (record.source_record_id !== expectedId) return false;
    if (!sourceIndexes.has(record.source_kind)) sourceIndexes.set(record.source_kind, []);
    sourceIndexes.get(record.source_kind).push(record.source_index);
    if (record.candid === null && !ledgerHasDetectionIdentity(record.measurement)) return false;
  }
  for (const indexes of sourceIndexes.values()) {
    if (!same([...indexes].sort((left, right) => left - right), Array.from({ length: indexes.length }, (_, index) => index + 1))) return false;
  }

  const assigned = [], candidEvents = new Map(), canonicalRows = [];
  for (const event of events) {
    const sourceIds = event.source_record_ids;
    assigned.push(...sourceIds);
    const eventRecords = sourceIds.map((sourceId) => recordsById.get(sourceId));
    if (!sourceIds.includes(event.selected_source_record_id) || eventRecords.some((record) => !record)) return false;
    const typedRecords = eventRecords;
    const canonical = typedRecords.filter((record) => record.disposition === 'CANONICAL');
    if (canonical.length !== 1 || canonical[0].source_record_id !== event.selected_source_record_id
      || typedRecords.some((record) => record.canonical_event_id !== event.canonical_event_id)) return false;
    const candids = new Set(typedRecords.map((record) => record.candid).filter((candid) => candid !== null));
    if (candids.size > 1 || (candids.size && !candids.has(event.candid)) || (!candids.size && event.candid !== null)) return false;
    if (event.candid !== null) {
      const previous = candidEvents.get(event.candid);
      if (previous && previous !== event.canonical_event_id) return false;
      candidEvents.set(event.candid, event.canonical_event_id);
    }
    for (let leftIndex = 0; leftIndex < typedRecords.length; leftIndex += 1) {
      for (const rightRecord of typedRecords.slice(leftIndex + 1)) {
        if (!ledgerMeasurementsCompatible(typedRecords[leftIndex].measurement, rightRecord.measurement)) return false;
      }
    }
    if (typedRecords.length > 1) {
      for (const record of typedRecords) {
        if (record.candid !== null) continue;
        if (!typedRecords.some((other) => other !== record
          && ledgerHasMatchingMeasurement(record.measurement, other.measurement))) return false;
      }
    }
    const reconstructed = detectionRow(recordsById.get(event.selected_source_record_id).measurement, {
      candid: event.candid,
      rule: detectionRule,
    });
    canonicalRows.push({ ...reconstructed, canonical_event_id: event.canonical_event_id, candid: event.candid });
  }
  if (assigned.length !== records.length
    || !same([...assigned].sort(compareText), [...recordsById.keys()].sort(compareText))) return false;
  for (let leftIndex = 0; leftIndex < events.length; leftIndex += 1) {
    const leftEvent = events[leftIndex];
    const leftRecords = leftEvent.source_record_ids.map((sourceId) => recordsById.get(sourceId)).filter(Boolean);
    for (const rightEvent of events.slice(leftIndex + 1)) {
      if (leftEvent.candid !== null && rightEvent.candid !== null) continue;
      const rightRecords = rightEvent.source_record_ids.map((sourceId) => recordsById.get(sourceId)).filter(Boolean);
      const pairs = leftRecords.flatMap((leftRecord) => rightRecords.map((rightRecord) => [leftRecord.measurement, rightRecord.measurement]));
      if (pairs.some(([left, right]) => ledgerSignConflict(left, right))) return false;
      const possiblePairs = pairs.filter(([left, right]) => ledgerPossibleSameEvent(left, right));
      if (possiblePairs.length) return false;
    }
  }

  const timelineByEvent = new Map();
  for (const row of detectionRows) {
    const eventId = String(row.canonical_event_id ?? '');
    if (!eventsById.has(eventId) || timelineByEvent.has(eventId)) return false;
    timelineByEvent.set(eventId, row);
    const candid = String(row.candid ?? '');
    if (candid && !/^(?:0|[1-9][0-9]*)$/u.test(candid)) return false;
  }
  if (timelineByEvent.size !== eventsById.size) return false;
  const comparedFields = [
    'canonical_event_id', 'jd', 'band', 'candid', 'pid', 'field', 'rcid',
    'magpsf', 'sigmapsf', 'diffmaglim', 'isdiffpos', 'psfFlux', 'psfFluxErr',
    'snr_psf', 'nbad', 'nneg', 'mindtoedge_px', 'drb', 'drb_version',
    'quality_rule_version', 'valid_alert_positive_detection', 'quality_rejection_reasons',
  ];
  for (const reconstructed of canonicalRows) {
    const declared = timelineByEvent.get(reconstructed.canonical_event_id);
    if (comparedFields.some((field) => !timelineValueMatches(declared[field], reconstructed[field]))) return false;
  }
  return true;
}

function nativeCutoutQuery(artifact) {
  const significant = (value) => String(Number(Number(value).toPrecision(12)));
  return {
    center: `${significant(artifact.alert_ra_deg)},${significant(artifact.alert_dec_deg)}`,
    size: `${nativePolicy.cutout_size_pixels}pix`,
    gzip: 'false',
  };
}

function nativeMetadataMatchedRow(row) {
  return Object.fromEntries(['pid', 'filefracday', 'field', 'ccdid', 'qid', 'filtercode', 'imgtypecode', 'obsjd', 'seeing']
    .map((key) => [key, row[key] ?? null]));
}

function nativeDiscrepancy(epochId, error, extra = {}) {
  return discrepancy('native_astrometry', 'NATIVE_ASTROMETRY_INVALID', { epoch_id: epochId, error, ...extra });
}

async function verifyNativeArtifacts(files, packet, epochMetrics) {
  const discrepancies = [], warnings = [], results = [];
  const packetPolicy = object(packet.policy) ? packet.policy : {};
  if (!Object.keys(packetPolicy).some((key) => key.startsWith('native_astrometry_'))) {
    return { discrepancies, warnings, results };
  }
  const expectedPolicyHash = await nativePolicyHash();
  const metricsByEpoch = new Map(epochMetrics
    .filter((row) => object(row) && row.epoch_id)
    .map((row) => [String(row.epoch_id), row]));
  const nativePattern = /^observations\/epoch_[0-9]{3}\/native_astrometry\.json$/u;
  const nativePaths = [...files.keys()].filter((name) => nativePattern.test(name));
  const expectedPaths = epochMetrics.map((row) => `observations/${String(row.epoch_id)}/native_astrometry.json`);
  if (nativePaths.length !== expectedPaths.length || nativePaths.some((name) => !expectedPaths.includes(name))) {
    discrepancies.push(nativeDiscrepancy(null, 'native_astrometry_file_set_invalid'));
  }

  for (const row of epochMetrics) {
    const epochId = String(row.epoch_id ?? '');
    const artifactPath = `observations/${epochId}/native_astrometry.json`;
    const artifactBytes = files.get(artifactPath);
    if (!(artifactBytes instanceof Uint8Array)) {
      discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_missing'));
      continue;
    }
    let artifact;
    try {
      artifact = readJson(files, artifactPath);
    } catch (error) {
      discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_invalid', { detail: String(error?.message ?? error) }));
      continue;
    }
    if (!validateNativeArtifact(artifact, packetPolicy)) {
      discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_contract_invalid'));
      continue;
    }
    if (artifact.policy_sha256 !== expectedPolicyHash) {
      discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_policy_hash_invalid'));
    }

    let alertDocument = null, alertCandidate = null, alertCandid = null;
    try {
      alertDocument = readJson(files, `observations/${epochId}/alert.json`);
      alertCandidate = object(alertDocument.candidate) ? alertDocument.candidate : null;
      alertCandid = String(alertDocument.candid ?? alertCandidate?.candid ?? '');
      if (!alertCandidate) throw new Error('alert_candidate_missing');
    } catch (error) {
      discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_alert_identity_unavailable', { detail: String(error?.message ?? error) }));
    }
    if (alertCandidate) {
      if (artifact.epoch_id !== epochId || artifact.candid !== alertCandid) {
        discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_identity_mismatch'));
      }
      const integerIdentityMatches = ['pid', 'field', 'rcid', 'fid'].every((field) => !Object.hasOwn(alertCandidate, field)
        || integer(artifact[field]) === integer(alertCandidate[field]));
      const numericIdentityMatches = [['jd', 'jd'], ['alert_ra_deg', 'ra'], ['alert_dec_deg', 'dec']]
        .every(([artifactField, alertField]) => scientificValuesMatch(artifact[artifactField], alertCandidate[alertField]));
      if (!integerIdentityMatches || !numericIdentityMatches) {
        discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_alert_product_identity_mismatch'));
      }
    }

    let metadataRow = null, metadataValid = true;
    if (object(artifact.metadata)) {
      const metadata = artifact.metadata;
      const metadataBytes = files.get(`observations/${epochId}/${metadata.response_path}`);
      const expectedQuery = { WHERE: `pid=${artifact.pid}`, COLUMNS: 'pid,filefracday,field,ccdid,qid,filtercode,imgtypecode,obsjd,seeing', ct: 'csv' };
      if (metadata.endpoint !== nativePolicy.metadata_endpoint || !same(metadata.query, expectedQuery)
        || metadata.response_path !== 'native_metadata.csv' || !(metadataBytes instanceof Uint8Array)
        || metadata.response_bytes !== metadataBytes.length || metadata.response_sha256 !== await sha256Hex(metadataBytes)) {
        discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_metadata_evidence_mismatch'));
        metadataValid = false;
      } else {
        try {
          metadataRow = selectNativeMetadata(parseCsv(metadataBytes, 'native_metadata'), artifact);
          if (!same(metadata.matched_row, nativeMetadataMatchedRow(metadataRow))) throw new Error('matched_row_mismatch');
        } catch (error) {
          discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_metadata_evidence_mismatch', { detail: String(error?.message ?? error) }));
          metadataValid = false;
        }
      }
    } else if (['AVAILABLE', 'REJECTED'].includes(artifact.status)) {
      metadataValid = false;
      discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_metadata_evidence_missing'));
    }

    const productBytes = new Map();
    let productsValid = true;
    if (['AVAILABLE', 'REJECTED'].includes(artifact.status)) {
      if (!metadataRow) productsValid = false;
      const descriptors = Array.isArray(artifact.products) ? artifact.products : [];
      const descriptorsByPath = new Map();
      for (const descriptor of descriptors) {
        if (!object(descriptor) || descriptorsByPath.has(descriptor.path)) productsValid = false;
        else descriptorsByPath.set(descriptor.path, descriptor);
      }
      const cutoutQuery = nativeCutoutQuery(artifact);
      const expectedProducts = [
        ['native_difference.fits', 'scimrefdiffimg.fits.fz', cutoutQuery],
        ['native_difference_psf.fits', 'diffimgpsf.fits', null],
        ['native_science_mask.fits', 'mskimg.fits', cutoutQuery],
      ];
      if (descriptors.length !== expectedProducts.length || descriptorsByPath.size !== expectedProducts.length) productsValid = false;
      if (metadataRow) {
        let base = null;
        try { base = nativeProductBase(metadataRow); } catch { productsValid = false; }
        for (const [name, suffix, sourceQuery] of expectedProducts) {
          const descriptor = descriptorsByPath.get(name), bytes = files.get(`observations/${epochId}/${name}`);
          if (!descriptor || !(bytes instanceof Uint8Array) || descriptor.source_url !== `${base}${suffix}`
            || !same(descriptor.source_query, sourceQuery) || descriptor.bytes !== bytes.length
            || descriptor.sha256 !== await sha256Hex(bytes)) {
            productsValid = false;
          } else {
            productBytes.set(name, bytes);
          }
        }
      }
      if (!productsValid) discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_product_evidence_invalid'));
    }

    let recomputed = null;
    if (metadataValid && productsValid && ['AVAILABLE', 'REJECTED'].includes(artifact.status)) {
      try {
        recomputed = await measureNativePositionCovariance(
          productBytes.get('native_difference.fits'),
          productBytes.get('native_difference_psf.fits'),
          productBytes.get('native_science_mask.fits'),
          { ra: Number(artifact.alert_ra_deg), dec: Number(artifact.alert_dec_deg) },
        );
      } catch (error) {
        const code = String(error?.message ?? error);
        if (artifact.status !== 'REJECTED' || !artifact.limitation_codes.includes(code)) {
          discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_reproduction_failed', { detail: code }));
        } else {
          recomputed = { status: 'REJECTED', limitation_codes: [code], measurement: null, diagnostics: { rejection_detail: code } };
        }
      }
      if (artifact.status === 'AVAILABLE' && recomputed
        && ['status', 'limitation_codes', 'measurement', 'diagnostics'].some((field) => !scientificValuesMatch(artifact[field], recomputed[field]))) {
        discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_reproduction_mismatch'));
      }
      if (artifact.status === 'REJECTED' && recomputed) {
        if (recomputed.status !== 'REJECTED') {
          discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_rejection_not_reproduced'));
        } else if (['limitation_codes', 'measurement', 'diagnostics'].some((field) => !scientificValuesMatch(artifact[field], recomputed[field]))) {
          discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_rejection_mismatch'));
        }
      }
    }

    const metric = metricsByEpoch.get(epochId);
    let measurement = artifact.status === 'AVAILABLE' ? artifact.measurement : null;
    if (!object(measurement) && ['UNAVAILABLE', 'REJECTED'].includes(artifact.status)
      && metric?.valid_alert_positive_detection === true && alertCandidate) measurement = deriveAlertPositionCovariance(alertCandidate);
    if (!object(metric)) {
      discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_metric_missing'));
    } else {
      for (const field of NATIVE_POSITION_FIELDS) {
        if (!Object.hasOwn(metric, field)) {
          discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_metric_field_missing', { field }));
          continue;
        }
        const expected = object(measurement) ? measurement[field] : field === 'position_uncertainty_origin' ? 'UNKNOWN' : null;
        if (!scientificValuesMatch(metric[field], expected)) {
          discrepancies.push(nativeDiscrepancy(epochId, 'native_astrometry_metric_mismatch', { field }));
        }
      }
    }
    if (artifact.status !== 'AVAILABLE') warnings.push(`${epochId}: native astrometry ${String(artifact.status).toLowerCase()} (${artifact.limitation_codes.join(';')})`);
    results.push({ epoch_id: epochId, status: artifact.status, limitation_codes: artifact.limitation_codes, declared_measurement: artifact.measurement, recomputed_measurement: recomputed?.measurement ?? null });
  }
  return { discrepancies, warnings, results };
}

function validatePacketShape(packet) {
  return object(packet) && packet.schema_version === '2.2' && PACKET_ID.test(String(packet.packet_id)) && packet.survey === 'ZTF' && packet.mode === 'live' && object(packet.snapshot) && packet.snapshot.time_basis === 'absolute_jd' && CANDID.test(String(packet.snapshot.trigger_candid)) && Number.isFinite(packet.snapshot.cutoff_jd) && Number.isFinite(packet.snapshot.cutoff) && packet.snapshot.cutoff === packet.snapshot.cutoff_jd && object(packet.counts) && object(packet.policy) && (!Object.hasOwn(packet.policy,'history_normalization') || packet.policy.history_normalization===HISTORY_NORMALIZATION_VERSION) && Array.isArray(packet.files) && packet.files.every((name) => typeof name === 'string');
}

function fileListMatches(packet, files) {
  const actual = [...files.keys()].filter((name) => !['packet.json', 'SHA256SUMS'].includes(name)).sort(compareText);
  const declared = [...packet.files].sort(compareText);
  return same(actual, declared);
}

async function verifyImages(files, epochMetrics) {
  const differences = [], results = [];
  for (const row of epochMetrics) {
    const epoch = String(row.epoch_id), path = `observations/${epoch}/difference.fits`, bytes = files.get(path);
    if (!(bytes instanceof Uint8Array)) { differences.push({ epoch, code: 'DIFFERENCE_FITS_MISSING' }); continue; }
    try {
      const metrics = imageMetrics(await decodeFitsImage(bytes));
      results.push({ epoch_id: epoch, difference_fits: path, ...metrics });
      for (const field of ['centroid_dx_px', 'centroid_dy_px', 'centroid_offset_px', 'dipole_score', 'masked_fraction', 'masked_fraction_stamp', 'masked_fraction_center_5x5', 'bad_pixel_count_stamp', 'bad_pixel_count_center_5x5']) if (!compareNumber(metrics[field], row[field], 1e-6)) differences.push({ epoch, code: 'IMAGE_METRIC_MISMATCH', field, declared: row[field], computed: metrics[field] });
    } catch { differences.push({ epoch, code: 'DIFFERENCE_FITS_INVALID' }); }
  }
  return { differences, results };
}

export async function verifySciencePacket(input, config = quorum) {
  const discrepancies = [], warnings = [], hardBlocks = [], checks = {}, computed = {};
  let files = input;
  try {
    if (input instanceof Uint8Array) files = await readBoundedZip(input, { maxEntries: 1000, maxBytes: 64 * 1024 * 1024, maxEntryBytes: 16 * 1024 * 1024 });
    else if (input?.files instanceof Map) files = input.files;
    if (!(files instanceof Map)) throw new Error('PACKET_INPUT_INVALID');
    const integrity = await verifyPacketMembers(files); checks.packet_integrity = { check: 'packet_integrity', valid: integrity.valid, checked: integrity.checked, errors: integrity.errors }; if (!integrity.valid) hardBlocks.push('PACKET_INTEGRITY');
    const packet = readJson(files, 'packet.json'); computed.packet_id = packet.packet_id ?? null;
    if (!validatePacketShape(packet)) { discrepancies.push(discrepancy('packet_schema', 'PACKET_SCHEMA_INVALID')); hardBlocks.push('PACKET_SCHEMA'); }
    if (!fileListMatches(packet, files)) { discrepancies.push(discrepancy('packet_files', 'PACKET_FILE_LIST_MISMATCH')); hardBlocks.push('PACKET_FILE_LIST'); }
    const contentHash = integrity.valid ? await packetContentHash(files) : null; computed.packet_content_sha256 = contentHash;
    checks.packet_schema = { check: 'packet_schema', valid: validatePacketShape(packet) && fileListMatches(packet, files) };
    const detections = coerceDetectionRows(parseCsv(required(files, 'timeline/detections.csv'), 'detections'));
    const nondetectionBytes = required(files, 'timeline/nondetections.csv'), forcedBytes = required(files, 'timeline/forced_photometry.csv');
    const currentHistory = packet.policy.history_normalization === HISTORY_NORMALIZATION_VERSION;
    // The sealed packet schema permits additive policy metadata. Bind the
    // version to the actual CSV layout without changing that schema digest.
    for (const history of [nondetectionBytes, forcedBytes]) {
      const fields=decodeUtf8(history).split(/\r?\n/u,1)[0].split(',');
      const count=NATIVE_HISTORY_FIELDS.filter(field=>fields.includes(field)).length;
      if (currentHistory ? count!==NATIVE_HISTORY_FIELDS.length || new Set(fields).size!==fields.length : count!==0) throw new Error('HISTORY_NORMALIZATION_LAYOUT_MISMATCH');
    }
    const nondetections = parseCsv(nondetectionBytes, 'nondetections');
    const forced = parseCsv(forcedBytes, 'forced_photometry');
    const ledger = readJson(files, 'verification/detection_source_ledger.json'), epochDocument = readJson(files, 'timeline/epoch_metrics.json'), motionDeclared = readJson(files, 'timeline/motion_fit.json'), episodeDeclared = readJson(files, 'timeline/episode_summary.json'), association = readJson(files, 'timeline/association_epoch_index.json'), fieldMatrix = readJson(files, 'context/embedded_field_availability.json'), cutoutSelection = readJson(files, 'timeline/cutout_selection.json'), runtime = readJson(files, 'integrity/runtime_provenance.json');
    const detectionRule = config?.detection_rule ?? quorum.detection_rule;
    const ledgerValid = validateLedger(ledger, detections, detectionRule);
    if (!ledgerValid) { discrepancies.push(discrepancy('detection_event_reconciliation', 'DETECTION_LEDGER_INVALID')); hardBlocks.push('DETECTION_RECONCILIATION'); }
    const epochMetrics = Array.isArray(epochDocument.epochs) ? epochDocument.epochs : [];
    if (epochDocument.schema_version !== '1.0' || epochDocument.time_basis !== 'absolute_jd' || !Array.isArray(epochDocument.fields) || epochMetrics.length !== Number(packet.counts?.cutout_epochs)) { discrepancies.push(discrepancy('epoch_metrics', 'EPOCH_METRICS_INVALID')); hardBlocks.push('EPOCH_METRICS'); }
    const positive = detections.filter((row) => row.valid_alert_positive_detection === true), negative = detections.filter((row) => row.isdiffpos === false);
    computed.counts = { alert_positive_detections: positive.length, alert_negative_detections: negative.length, upper_limits: nondetections.length, forced_photometry_measurements: forced.length, cutout_epochs: epochMetrics.length, distinct_nights: new Set(positive.filter((row) => row.jd !== null).map((row) => Math.trunc(row.jd + 0.5))).size };
    const countsForValidation = { ...computed.counts, ndethist: packet.counts?.ndethist };
    if (!same(countsForValidation, packet.counts)) { discrepancies.push(discrepancy('counts', 'PACKET_COUNTS_MISMATCH', { declared: packet.counts, computed: computed.counts })); hardBlocks.push('COUNTS'); }
    if (epochMetrics.some((row) => !row.epoch_id || !CANDID.test(String(row.candid ?? '')) || row.valid_alert_positive_detection !== true && row.valid_alert_positive_detection !== false)) { discrepancies.push(discrepancy('epoch_metrics', 'EPOCH_IDENTITY_INVALID')); hardBlocks.push('EPOCH_IDENTITY'); }
    const motionComputed = fitAstrometricMotion(epochMetrics, { defaultUncertaintyArcsec: Number(config.motion_policy?.default_position_uncertainty_arcsec ?? 0.5), minimumMotionArcsecPerDay: Number(config.motion_policy?.minimum_motion_arcsec_per_day ?? 0.3), minimumDeltaBic: Number(config.motion_policy?.minimum_delta_bic ?? 6), enforceEpochEligibility: true }); computed.motion_fit = motionComputed;
    if (!same(motionDeclared, motionComputed)) { discrepancies.push(discrepancy('motion_fit', 'MOTION_FIT_MISMATCH')); hardBlocks.push('MOTION_FIT'); }
    const episodeComputed = buildEpisodeSummary(detections, nondetections, forced, { triggerCandid: packet.snapshot.trigger_candid, triggerJd: packet.snapshot.cutoff_jd }); computed.episode_summary = episodeComputed;
    if (!same(episodeDeclared, episodeComputed)) { discrepancies.push(discrepancy('episode_summary', 'EPISODE_SUMMARY_MISMATCH')); hardBlocks.push('EPISODE_SUMMARY'); }
    if (association.schema_version !== ASSOCIATION_EPOCH_INDEX_VERSION || !Array.isArray(association.epochs) || association.observation_evidence_cutoff_jd !== packet.snapshot.cutoff_jd || association.counts?.cutout_selected_count !== packet.counts.cutout_epochs) { discrepancies.push(discrepancy('association_epoch_index', 'ASSOCIATION_INDEX_INVALID')); hardBlocks.push('ASSOCIATION_INDEX'); }
    if (fieldMatrix.schema_version !== FIELD_MATRIX_VERSION || !Array.isArray(fieldMatrix.fields) || fieldMatrix.fields.length < 1) { discrepancies.push(discrepancy('embedded_field_availability', 'FIELD_MATRIX_INVALID')); hardBlocks.push('FIELD_MATRIX'); }
     if (cutoutSelection.schema_version !== 'role-based-cutout-selection-v2' || cutoutSelection.policy !== 'EVENLY_SPACED_WITH_TRIGGER_PINNED' || !same(cutoutSelection.selected_candids, epochMetrics.map((row) => String(row.candid)))) { discrepancies.push(discrepancy('cutout_selection', 'CUTOUT_SELECTION_INVALID')); hardBlocks.push('CUTOUT_SELECTION'); }
    if (!validateRuntime(runtime)) { discrepancies.push(discrepancy('runtime_provenance', 'RUNTIME_PROVENANCE_INVALID')); hardBlocks.push('RUNTIME_PROVENANCE'); }
    const nativeVerification = await verifyNativeArtifacts(files, packet, epochMetrics);
    if (nativeVerification.discrepancies.length) { discrepancies.push(...nativeVerification.discrepancies); hardBlocks.push('NATIVE_ASTROMETRY'); }
    const { differences: imageDiscrepancies, results: imageResults } = await verifyImages(files, epochMetrics); if (imageDiscrepancies.length) { discrepancies.push(...imageDiscrepancies.map((item) => discrepancy('image_metrics', item.code, item))); hardBlocks.push('IMAGE_METRICS'); }
    checks.detection_event_reconciliation = { check: 'detection_event_reconciliation', valid: ledgerValid, ledger_counts: ledger.counts };
    checks.counts = { check: 'counts', valid: same(countsForValidation, packet.counts), declared: packet.counts, computed: computed.counts };
    checks.motion_fit = { check: 'motion_fit', valid: same(motionDeclared, motionComputed) };
    checks.image_metrics = imageResults;
    checks.episode_summary = { check: 'episode_summary', valid: same(episodeDeclared, episodeComputed), algorithm_version: episodeComputed.algorithm_version, summary_state: episodeComputed.summary_state };
    checks.association_epoch_index = { check: 'association_epoch_index', valid: association.schema_version === ASSOCIATION_EPOCH_INDEX_VERSION };
    checks.embedded_field_availability = { check: 'embedded_field_availability', valid: fieldMatrix.schema_version === FIELD_MATRIX_VERSION };
     checks.cutout_selection = { check: 'cutout_selection', valid: cutoutSelection.schema_version === 'role-based-cutout-selection-v2', schema_version: cutoutSelection.schema_version, selected_count: cutoutSelection.selected_candids.length };
    checks.runtime_provenance = { check: 'runtime_provenance', valid: validateRuntime(runtime), collector_version: runtime.collector_version ?? null, reproducibility_state: runtime.reproducibility_state };
    checks.native_astrometry = { check: 'native_astrometry', valid: nativeVerification.discrepancies.length === 0, results: nativeVerification.results };
    computed.native_astrometry = nativeVerification.results;
    warnings.push(...nativeVerification.warnings);
    if (packet.policy.quality_rule_version !== 'ztf-alert-positive-v1' || packet.policy.detection_event_reconciliation_version !== DETECTION_EVENT_RECONCILIATION_VERSION || packet.policy.motion_model_version !== motionComputed.model_version || packet.policy.association_epoch_index_version !== ASSOCIATION_EPOCH_INDEX_VERSION || packet.policy.embedded_field_matrix_version !== FIELD_MATRIX_VERSION || packet.policy.runtime_provenance_version !== RUNTIME_PROVENANCE_VERSION) { discrepancies.push(discrepancy('policy', 'PACKET_POLICY_VERSION_MISMATCH')); hardBlocks.push('POLICY'); }
    warnings.push(...motionComputed.limitations.map((item) => `MOTION:${item}`));
  } catch (error) {
    const code = String(error?.message ?? error).replaceAll(/[^A-Z0-9_:-]+/giu, '_').slice(0, 160) || 'VERIFIER_EXCEPTION';
    discrepancies.push(discrepancy('verifier', code)); hardBlocks.push('VERIFIER_EXCEPTION');
  }
  const uniqueHardBlocks = [...new Set(hardBlocks)], status = uniqueHardBlocks.length ? 'FAIL' : 'PASS';
  return { schema_version: '1.0', packet_id: computed.packet_id ?? null, status, reproduction_pass: status === 'PASS', inputs: INPUTS, algorithm_versions: ALGORITHMS, checks, computed, discrepancies, warnings: [...new Set(warnings)], hard_blocks: uniqueHardBlocks };
}

export { parseCsv };
