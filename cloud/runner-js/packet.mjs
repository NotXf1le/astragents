import quorum from '../../resources/pipeline/config/quorum.json' with { type: 'json' };
import nativePolicy from '../../resources/pipeline/config/native_astrometry.json' with { type: 'json' };
import fieldContract from '../../resources/pipeline/config/babamul_0.1.0a7_field_contract.json' with { type: 'json' };
import { validateAlertIdentity } from './alert-identity.mjs';
import { canonicalCandid } from './provider-boundaries.mjs';
import { detectionRow, deriveAlertPositionCovariance, psfSnr } from './detection-quality.mjs';
import { encodeSanitizedFits } from './fits-image.mjs';
import { renderCutout } from './preview-pixels.mjs';
import { epochMetricRow } from './epoch-row.mjs';
import { buildEpisodeSummary } from './episode.mjs';
import { fitAstrometricMotion } from './motion.mjs';
import { buildCatalogKnowledge } from './catalog-knowledge.mjs';
import { opaquePacketId, buildSha256Sums, packetContentHash } from './packet-integrity.mjs';
import { selectEvenly } from './cutout-selection.mjs';
import { normalizeSsoContext } from './sso-context.mjs';
import { dedupePhotometryRows } from './timeline.mjs';
import { canonical, compareText, csvBytes, finite, integer, jsonBytes, parseJsonBytes, positiveDifference, sha256Hex, stableJson, utf8 } from './json.mjs';

export const PACKET_BUILD_PROGRESS_VERSION = 'live-packet-build-progress-v1';
export const DETECTION_EVENT_RECONCILIATION_VERSION = 'ztf-detection-event-reconciliation-v2';
export const DETECTION_SOURCE_LEDGER_VERSION = 'ztf-detection-source-ledger-v1';
export const ASSOCIATION_EPOCH_INDEX_VERSION = 'association-epoch-index-v1';
export const FIELD_MATRIX_VERSION = 'babamul-field-availability-v2';
export const RUNTIME_PROVENANCE_VERSION = 'scientific-runtime-provenance-v1';
export const NATIVE_ASTROMETRY_ALGORITHM_VERSION = 'ztf-native-psf-wcs-covariance-v1';
export const NATIVE_ASTROMETRY_POLICY_VERSION = 'ztf-native-astrometry-policy-v1';
export const NATIVE_PRODUCT_PROVIDER_VERSION = 'irsa-ztf-science-products-v1';
export const LIVE_SANITIZED_CANDIDATE_FIELDS = new Set([
  'jd', 'fid', 'band', 'magpsf', 'sigmapsf', 'diffmaglim', 'isdiffpos', 'fwhm', 'elong', 'nneg', 'nbad',
  'scorr', 'snr_psf', 'snr_ap', 'distnr', 'magnr', 'distpsnr1', 'sgscore1', 'ssdistnr', 'ssnamenr', 'drb',
  'rb', 'ra', 'dec', 'exptime', 'aimage', 'bimage', 'chipsf', 'ranr', 'decnr', 'sigmagnr', 'chinr', 'sharpnr',
  'sgmag1', 'srmag1', 'simag1', 'szmag1', 'sgmag2', 'srmag2', 'simag2', 'szmag2', 'sgscore2', 'distpsnr2',
  'sgmag3', 'srmag3', 'simag3', 'szmag3', 'sgscore3', 'distpsnr3', 'neargaia', 'maggaia', 'neargaiabright',
  'maggaiabright', 'ssmagnr', 'candid',
]);
const PUBLIC_CANDIDATE_FIELDS = [
  'jd', 'fid', 'band', 'magpsf', 'sigmapsf', 'diffmaglim', 'isdiffpos', 'fwhm', 'elong', 'nneg', 'nbad', 'scorr',
  'snr_psf', 'snr_ap', 'distnr', 'magnr', 'distpsnr1', 'sgscore1', 'ssdistnr', 'ssnamenr', 'drb', 'rb', 'ra', 'dec',
];
const NATIVE_POLICY_FLOAT_FIELDS = new Set([
  'search_radius_pixels', 'minimum_fit_snr', 'maximum_centroid_residual_pixels',
  'minimum_position_uncertainty_arcsec', 'maximum_position_uncertainty_arcsec',
  'metadata_jd_tolerance_days',
]);
const LIVE_ADDITIONAL_FIELDS = [
  'exptime', 'aimage', 'bimage', 'chipsf', 'ranr', 'decnr', 'sigmagnr', 'chinr', 'sharpnr', 'sgmag1', 'srmag1',
  'simag1', 'szmag1', 'sgmag2', 'srmag2', 'simag2', 'szmag2', 'sgscore2', 'distpsnr2', 'sgmag3', 'srmag3', 'simag3',
  'szmag3', 'sgscore3', 'distpsnr3', 'neargaia', 'maggaia', 'neargaiabright', 'maggaiabright', 'ssmagnr',
];
const EMBEDDED_CONTEXT_FIELD_MAP = {
  ranr: 'reference_source_ra_deg', decnr: 'reference_source_dec_deg', distnr: 'reference_source_distance_px',
  magnr: 'reference_source_magnitude', sigmagnr: 'reference_source_magnitude_uncertainty', chinr: 'reference_source_chi',
  sharpnr: 'reference_source_sharpness', neargaia: 'nearest_gaia_dr1_source_distance_arcsec', maggaia: 'nearest_gaia_dr1_source_g_mag',
  neargaiabright: 'nearest_bright_gaia_source_distance_arcsec', maggaiabright: 'nearest_bright_gaia_source_g_mag',
};
for (const [index, label] of [[1, 'nearest'], [2, 'second'], [3, 'third']]) {
  EMBEDDED_CONTEXT_FIELD_MAP[`distpsnr${index}`] = `${label}_ps1_source_distance_arcsec`;
  EMBEDDED_CONTEXT_FIELD_MAP[`sgscore${index}`] = `${label}_ps1_source_star_galaxy_score`;
  for (const band of ['g', 'r', 'i', 'z']) EMBEDDED_CONTEXT_FIELD_MAP[`s${band}mag${index}`] = `${label}_ps1_source_${band}_mag`;
}
const PHOTOMETRY_FIELDS = [
  'time', 'band', 'magpsf', 'sigmapsf', 'diffmaglim', 'isdiffpos', 'psfFlux', 'psfFluxErr', 'snr', 'field', 'ccdid',
  'qid', 'pid', 'rfid', 'programid', 'procstatus', 'infobitssci', 'sciinpseeing', 'scisigpix', 'zpdiff', 'zpmaginpsci',
];
export const HISTORY_NORMALIZATION_VERSION = 'ztf-native-history-v1';
export const LEGACY_HISTORY_NORMALIZATION = 'legacy-history-v0';
export const NATIVE_HISTORY_FIELDS = Object.freeze([
  'fid', 'rcid', 'forcediffimflux_dn', 'forcediffimfluxunc_dn',
  'magzpsci', 'magzpsciunc', 'magzpscirms',
]);
const nativeHistoryNumber = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const nativeHistoryInteger = value => typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
const normalizeHistoryBand = (band, fid) => {
  const mapped = ({1:'g',2:'r',3:'i'})[fid] ?? null;
  if (band == null || typeof band === 'string' && ['', 'null', 'none', 'nan'].includes(band.trim().toLowerCase())) return mapped;
  const normalized = typeof band === 'string' ? band.trim().toLowerCase() : null;
  if (['g','r','i'].includes(normalized)) return mapped !== null && normalized !== mapped ? null : normalized;
  return mapped === null ? band : null;
};
const DETECTION_FIELDS = [
  'canonical_event_id', 'time', 'jd', 'band', 'candid', 'pid', 'field', 'rcid', 'magpsf', 'sigmapsf', 'diffmaglim',
  'isdiffpos', 'psfFlux', 'psfFluxErr', 'snr_psf', 'nbad', 'nneg', 'mindtoedge_px', 'drb', 'drb_version',
  'quality_rule_version', 'valid_alert_positive_detection', 'quality_rejection_reasons',
];

const candidateOf = (alert) => alert?.candidate ?? {};
const raw = (object, name, fallback = null) => object && typeof object === 'object' && Object.hasOwn(object, name) ? object[name] : fallback;
const candidOf = (alert) => canonicalCandid(raw(alert, 'candid', raw(candidateOf(alert), 'candid')));
const jdOf = (alert) => finite(raw(candidateOf(alert), 'jd'));
const lexical = (a, b) => compareText(String(a), String(b));
const numericCandidCompare = (a, b) => { const left = BigInt(a), right = BigInt(b); return left < right ? -1 : left > right ? 1 : 0; };
const jsonEqual = (left, right) => stableJson(left) === stableJson(right);

function callTuple(provider, index, survey, ...args) {
  if (!Array.isArray(provider) || provider.length !== 5 || typeof provider[index] !== 'function') throw new Error('PACKET_PROVIDER_CLIENT_INVALID');
  return provider[index](survey, ...args);
}

export function candidatePublic(candidate, { includeBrokerScores = true } = {}) {
  const data = {};
  for (const name of [...PUBLIC_CANDIDATE_FIELDS, ...LIVE_ADDITIONAL_FIELDS]) if (candidate?.[name] !== null && candidate?.[name] !== undefined) data[name] = candidate[name];
  const sso = normalizeSsoContext(data.ssnamenr ?? null, data.ssdistnr ?? null, data.ssmagnr ?? null);
  data.ssnamenr = sso.designation; data.ssdistnr = sso.distance_arcsec; data.ssmagnr = sso.magnitude;
  data.sso_context = { schema_version: sso.schema_version, state: sso.state, limitation_codes: sso.limitation_codes, provenance: sso.provenance };
  if (!includeBrokerScores) { delete data.drb; delete data.rb; }
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== null && value !== undefined));
}

export function photometryRow(point, { source = "history", historyNormalization = HISTORY_NORMALIZATION_VERSION } = {}) {
  const result = {
    time: finite(raw(point, 'jd')), band: raw(point, 'band'),
    magpsf: raw(point, 'magpsf'), sigmapsf: raw(point, 'sigmapsf'), diffmaglim: raw(point, 'diffmaglim'),
    isdiffpos: raw(point, 'isdiffpos'), psfFlux: raw(point, 'psfFlux'), psfFluxErr: raw(point, 'psfFluxErr'), snr: raw(point, 'snr'),
  };
  for (const name of PHOTOMETRY_FIELDS.slice(9)) result[name] = raw(point, name);
  if (historyNormalization === LEGACY_HISTORY_NORMALIZATION) return result;
  if (historyNormalization !== HISTORY_NORMALIZATION_VERSION) throw new Error('HISTORY_NORMALIZATION_INVALID');
  const fid = nativeHistoryInteger(raw(point,'fid')), rcid = nativeHistoryInteger(raw(point,'rcid'));
  result.fid = fid !== null && fid >= 1 && fid <= 3 ? fid : null;
  result.rcid = rcid !== null && rcid >= 0 && rcid <= 63 ? rcid : null;
  result.band = normalizeHistoryBand(result.band, result.fid);
  // Native fp_hists are difference-image PSF flux in DN, never substitute for
  // legacy psfFlux/psfFluxErr whose representation/units are not pinned here.
  result.forcediffimflux_dn = source === 'forced' ? nativeHistoryNumber(raw(point,'forcediffimflux')) : null;
  const uncertainty = source === 'forced' ? nativeHistoryNumber(raw(point,'forcediffimfluxunc')) : null;
  result.forcediffimfluxunc_dn = uncertainty !== null && uncertainty > 0 ? uncertainty : null;
  for (const name of ['magzpsci','magzpsciunc','magzpscirms']) result[name] = nativeHistoryNumber(raw(point,name));
  return result;
}

function candidateContent(alert) {
  return { candid: candidOf(alert), object_id: raw(alert, 'objectId', raw(alert, 'object_id', '')), candidate: canonical(candidateOf(alert)) };
}

export async function prepareAlertHistory(returnedAlerts, { fallbackAlert, requestedObjectId }) {
  const input = [...returnedAlerts];
  const sourceAlerts = input.length ? input : [fallbackAlert];
  const groups = new Map();
  for (const alert of sourceAlerts) {
    validateAlertIdentity(alert, requestedObjectId);
    const candid = candidOf(alert);
    const digest = await sha256Hex(utf8(stableJson(candidateContent(alert))));
    if (!groups.has(candid)) groups.set(candid, []);
    groups.get(candid).push({ digest, alert });
  }
  const selected = [], conflicts = [];
  for (const candid of [...groups.keys()].sort(numericCandidCompare)) {
    const records = [...groups.get(candid)].sort((left, right) => lexical(left.digest, right.digest));
    const hashes = [...new Set(records.map((record) => record.digest))].sort(compareText);
    selected.push(records[0].alert);
    if (hashes.length > 1) conflicts.push({ candid, record_count: records.length, normalized_record_sha256: hashes });
  }
  selected.sort((left, right) => jdOf(left) - jdOf(right) || numericCandidCompare(candidOf(left), candidOf(right)));
  return [selected, {
    returned_record_count: input.length, deduplicated_full_alert_count: input.length ? selected.length : 0,
    fallback_source: input.length ? 'none' : 'get_object_current', duplicate_candid_conflicts: conflicts.length,
    duplicate_conflicts: conflicts, conflict_candids: conflicts.map((item) => item.candid),
  }];
}

function detectionBand(point) {
  const value = raw(point, 'band', ({ 1: 'g', 2: 'r', 3: 'i' }[integer(raw(point, 'fid'))] ?? null));
  const normalized = value === null ? null : String(value).trim().toLowerCase();
  return ['g', 'r', 'i'].includes(normalized) ? normalized : null;
}
function detectionBucket(point) {
  const jd = finite(raw(point, 'jd')), band = detectionBand(point), sign = positiveDifference(raw(point, 'isdiffpos'));
  if (jd === null || band === null || sign === null) throw new Error('DETECTION_EVENT_RECONCILIATION_IDENTITY_UNAVAILABLE');
  return [jd, band, sign];
}
function numberPair(point, left, right) { const a = finite(raw(point, left)), b = finite(raw(point, right)); return a === null || b === null ? null : [a, b]; }
function transportMatch(left, right) { return Math.abs(left - right) <= 1e-4 * Math.max(Math.abs(left), Math.abs(right)); }
function exposureConflicts(left, right) {
  for (const field of ['pid', 'field', 'rcid']) { const a = integer(raw(left, field)), b = integer(raw(right, field)); if (a !== null && b !== null && a !== b) return true; }
  return false;
}
function sameEpoch(left, right) { const [ljd, lband, lsign] = detectionBucket(left), [rjd, rband, rsign] = detectionBucket(right); return Math.abs(ljd - rjd) <= 1e-9 && lband === rband && lsign === rsign; }
function sameTimeBand(left, right) { const [ljd, lband] = detectionBucket(left), [rjd, rband] = detectionBucket(right); return Math.abs(ljd - rjd) <= 1e-9 && lband === rband; }
function hasMeasurement(point) { return integer(raw(point, 'pid')) !== null || numberPair(point, 'field', 'rcid') !== null || ['psfFlux', 'magpsf', 'ra'].some((field) => numberPair(point, field, field === 'ra' ? 'dec' : `${field}Err` === 'psfFluxErr' ? 'psfFluxErr' : 'sigmapsf') !== null); }
function hasMatchingMeasurement(left, right) {
  const lpid = integer(raw(left, 'pid')), rpid = integer(raw(right, 'pid')); if (lpid !== null && lpid === rpid) return true;
  const lfr = numberPair(left, 'field', 'rcid'), rfr = numberPair(right, 'field', 'rcid'); if (lfr && rfr && lfr[0] === rfr[0] && lfr[1] === rfr[1]) return true;
  for (const fields of [['psfFlux', 'psfFluxErr'], ['magpsf', 'sigmapsf'], ['ra', 'dec']]) { const a = numberPair(left, fields[0], fields[1]), b = numberPair(right, fields[0], fields[1]); if (!a || !b) continue; if (fields[0] === 'ra' ? a.every((value, index) => Math.abs(value - b[index]) <= 1e-7) : a.every((value, index) => transportMatch(value, b[index]))) return true; }
  return false;
}
function validateCompatible(left, right) {
  if (!sameEpoch(left, right) || exposureConflicts(left, right)) throw new Error('DETECTION_EVENT_RECONCILIATION_CONFLICT');
  for (const fields of [['psfFlux', 'psfFluxErr'], ['magpsf', 'sigmapsf']]) { const a = numberPair(left, fields[0], fields[1]), b = numberPair(right, fields[0], fields[1]); if (a && b && !a.every((value, index) => transportMatch(value, b[index]))) throw new Error('DETECTION_EVENT_RECONCILIATION_CONFLICT'); }
  for (const field of ['diffmaglim', 'mindtoedge', 'drb']) { const a = finite(raw(left, field)), b = finite(raw(right, field)); if (a !== null && b !== null && !transportMatch(a, b)) throw new Error('DETECTION_EVENT_RECONCILIATION_CONFLICT'); }
  for (const field of ['nbad', 'nneg']) { const a = integer(raw(left, field)), b = integer(raw(right, field)); if (a !== null && b !== null && a !== b) throw new Error('DETECTION_EVENT_RECONCILIATION_CONFLICT'); }
  const lv = (raw(left, 'drbversion') ?? raw(left, 'drb_version')), rv = (raw(right, 'drbversion') ?? raw(right, 'drb_version')); if (lv !== null && lv !== undefined && rv !== null && rv !== undefined && String(lv) !== String(rv)) throw new Error('DETECTION_EVENT_RECONCILIATION_CONFLICT');
  const lc = numberPair(left, 'ra', 'dec'), rc = numberPair(right, 'ra', 'dec'); if (lc && rc && lc.some((value, index) => Math.abs(value - rc[index]) > 1e-7)) throw new Error('DETECTION_EVENT_RECONCILIATION_CONFLICT');
}
function normalizedMeasurement(point) {
  const [jd, band, isdiffpos] = detectionBucket(point);
  return { jd, band, isdiffpos, pid: integer(raw(point, 'pid')), field: integer(raw(point, 'field')), rcid: integer(raw(point, 'rcid')), magpsf: finite(raw(point, 'magpsf')), sigmapsf: finite(raw(point, 'sigmapsf')), diffmaglim: finite(raw(point, 'diffmaglim')), psfFlux: finite(raw(point, 'psfFlux')), psfFluxErr: finite(raw(point, 'psfFluxErr')), snr_psf: psfSnr(point), ra: finite(raw(point, 'ra')), dec: finite(raw(point, 'dec')), nbad: integer(raw(point, 'nbad')), nneg: integer(raw(point, 'nneg')), mindtoedge: finite(raw(point, 'mindtoedge')), drb: finite(raw(point, 'drb')), drbversion: (raw(point, 'drbversion') ?? raw(point, 'drb_version')), };
}
const measurementFields = ['jd', 'band', 'isdiffpos', 'pid', 'field', 'rcid', 'magpsf', 'sigmapsf', 'diffmaglim', 'psfFlux', 'psfFluxErr', 'snr_psf', 'ra', 'dec', 'nbad', 'nneg', 'mindtoedge', 'drb', 'drbversion'];
function selectionRank(record) { const measurement = record.measurement; return [record.candid === null ? 0 : 1, measurementFields.reduce((sum, field) => sum + Number(measurement[field] !== null && measurement[field] !== undefined), 0), -({ get_alerts: 0, get_object_current: 1, prv_candidate: 2 }[record.source_kind]), -record.source_index]; }
function compareRanks(left, right) { for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return left[index] - right[index]; return 0; }
function ledgerMeasurement(measurement, origin) { return { ...Object.fromEntries(Object.entries(measurement).filter(([key]) => !['ra', 'dec'].includes(key))), ra_offset_deg: origin && measurement.ra !== null ? measurement.ra - origin[0] : null, dec_offset_deg: origin && measurement.dec !== null ? measurement.dec - origin[1] : null }; }

export function reconcileDetectionSources(sourceRecords) {
  const counters = { get_alerts: 0, get_object_current: 0, prv_candidate: 0 }, records = [];
  for (const [sourceKind, point, rawCandid] of sourceRecords) {
    if (!Object.hasOwn(counters, sourceKind)) throw new Error(`Unsupported detection source kind: ${sourceKind}`);
    counters[sourceKind] += 1;
    const candidate = rawCandid !== null && rawCandid !== undefined ? rawCandid : raw(point, 'candid');
    let candid = null; if (candidate !== null && candidate !== undefined) candid = canonicalCandid(candidate);
    const measurement = normalizedMeasurement(point);
    if (candid === null && !hasMeasurement(point)) throw new Error('DETECTION_EVENT_RECONCILIATION_IDENTITY_UNAVAILABLE');
    records.push({ source_record_id: `${sourceKind}:${String(counters[sourceKind]).padStart(6, '0')}`, source_kind: sourceKind, source_index: counters[sourceKind], point, candid, measurement });
  }
  const events = [], byCandid = new Map(), candidless = [];
  for (const record of records) { if (record.candid === null) candidless.push(record); else { if (!byCandid.has(record.candid)) byCandid.set(record.candid, []); byCandid.get(record.candid).push(record); } }
  for (const [candid, group] of byCandid) { for (let i = 0; i < group.length; i += 1) for (const other of group.slice(i + 1)) validateCompatible(group[i].point, other.point); events.push({ candid, records: [...group] }); }
  for (const record of candidless) {
    const signConflicts = events.filter((event) => event.records.some((existing) => sameTimeBand(existing.point, record.point) && !exposureConflicts(existing.point, record.point) && positiveDifference(raw(existing.point, 'isdiffpos')) !== positiveDifference(raw(record.point, 'isdiffpos')) && hasMatchingMeasurement(existing.point, record.point)));
    if (signConflicts.length) throw new Error('DETECTION_EVENT_RECONCILIATION_CONFLICT');
    const possible = events.filter((event) => event.records.every((existing) => sameEpoch(existing.point, record.point) && !exposureConflicts(existing.point, record.point)));
    const compatible = [];
    for (const event of possible) { try { for (const existing of event.records) validateCompatible(existing.point, record.point); } catch { continue; } if (event.records.some((existing) => hasMatchingMeasurement(existing.point, record.point))) compatible.push(event); }
    if (compatible.length > 1) throw new Error('DETECTION_EVENT_RECONCILIATION_AMBIGUOUS');
    if (compatible.length === 1) { compatible[0].records.push(record); continue; }
    if (possible.length) { for (const event of possible) for (const existing of event.records) validateCompatible(existing.point, record.point); throw new Error('DETECTION_EVENT_RECONCILIATION_IDENTITY_UNAVAILABLE'); }
    events.push({ candid: null, records: [record] });
  }
  for (const event of events) event.selected = event.records.reduce((best, item) => !best || compareRanks(selectionRank(item), selectionRank(best)) > 0 ? item : best, null);
  events.sort((left, right) => left.selected.measurement.jd - right.selected.measurement.jd || lexical(left.selected.measurement.band, right.selected.measurement.band) || Number(left.selected.measurement.isdiffpos) - Number(right.selected.measurement.isdiffpos) || (left.candid === null ? 1 : right.candid === null ? -1 : numericCandidCompare(left.candid, right.candid)) || lexical(left.selected.source_record_id, right.selected.source_record_id));
  const coordinates = records.filter((record) => record.measurement.ra !== null && record.measurement.dec !== null).map((record) => [record.measurement.ra, record.measurement.dec]);
  const origin = coordinates[0] ?? null, ledgerRecords = [], ledgerEvents = [], canonicalRecords = [];
  events.forEach((event, index) => {
    const eventId = `event_${String(index + 1).padStart(6, '0')}`, selected = event.selected, sourceIds = event.records.map((record) => record.source_record_id).sort(compareText);
    ledgerEvents.push({ canonical_event_id: eventId, candid: event.candid, selected_source_record_id: selected.source_record_id, source_record_ids: sourceIds });
    canonicalRecords.push([selected.point, event.candid, eventId]);
    for (const record of event.records) ledgerRecords.push({ source_record_id: record.source_record_id, source_kind: record.source_kind, source_index: record.source_index, candid: record.candid, measurement: ledgerMeasurement(record.measurement, origin), disposition: record === selected ? 'CANONICAL' : 'MERGED_ECHO', canonical_event_id: eventId });
  });
  ledgerRecords.sort((left, right) => lexical(left.source_kind, right.source_kind) || left.source_index - right.source_index);
  return [canonicalRecords, { schema_version: DETECTION_SOURCE_LEDGER_VERSION, reconciliation_version: DETECTION_EVENT_RECONCILIATION_VERSION, status: 'COMPLETE', counts: { source_record_count: ledgerRecords.length, canonical_event_count: ledgerEvents.length, merged_source_record_count: ledgerRecords.filter((record) => record.disposition === 'MERGED_ECHO').length }, records: ledgerRecords, events: ledgerEvents }];
}

export function buildAssociationEpochIndex(alerts, { requestedObjectId, cutoffJd, detectionRule = quorum.detection_rule, sourceSummary, cutoutSelectedCandids = [], knownPartialReasons = [], coordinateContractVerified = true, positionEvidenceByCandid = {}, archiveSource = false }) {
  for (const alert of alerts) validateAlertIdentity(alert, requestedObjectId);
  const selected = new Set(cutoutSelectedCandids), conflicts = new Set(sourceSummary.conflict_candids ?? sourceSummary.conflictCandids ?? []), partial = new Set(knownPartialReasons.filter(Boolean).map(String));
  if (archiveSource) partial.add('ARCHIVE_PROVIDER_CONTRACT_UNVERIFIED');
  if (sourceSummary.fallback_source !== 'none') partial.add('GET_OBJECT_CURRENT_FALLBACK');
  if (sourceSummary.duplicate_candid_conflicts) partial.add('DUPLICATE_CANDID_CONFLICT');
  const epochs = [];
  for (const alert of alerts) {
    const candidate = candidateOf(alert), candid = candidOf(alert), jdStart = finite(raw(candidate, 'jd')); if (jdStart !== null && jdStart > cutoffJd + 1e-9) continue;
    let exposure = finite(raw(candidate, 'exptime')); if (exposure !== null && exposure <= 0) exposure = null;
    const midpoint = jdStart === null || exposure === null ? null : jdStart + exposure / 2 / 86400;
    const quality = detectionRow(candidate, { candid, rule: detectionRule }), ra = finite(raw(candidate, 'ra')), dec = finite(raw(candidate, 'dec')), reasons = [];
    if (conflicts.has(candid)) reasons.push('DUPLICATE_CANDID_CONFLICT');
    if (!quality.valid_alert_positive_detection) { reasons.push('INVALID_ALERT_POSITIVE_DETECTION'); if (quality.quality_rejection_reasons) reasons.push(...quality.quality_rejection_reasons.split(';').filter(Boolean).map((reason) => `QUALITY_REJECTION:${reason.toUpperCase()}`)); }
    if (positiveDifference(raw(candidate, 'isdiffpos')) !== true) reasons.push('NOT_POSITIVE_SUBTRACTION');
    if (jdStart === null) reasons.push('NONFINITE_JD'); if (ra === null) reasons.push('NONFINITE_RA_DEG'); if (dec === null) reasons.push('NONFINITE_DEC_DEG'); if (!coordinateContractVerified) reasons.push('UNVERIFIED_COORDINATE_FRAME');
    const position = positionEvidenceByCandid[candid] ?? {};
    epochs.push({ candid, jd_start: jdStart, exposure_seconds: exposure, midpoint_jd: midpoint, time_source: jdStart === null ? 'unavailable' : 'full_alert_candidate', time_state: jdStart === null ? 'time_unusable' : exposure === null ? 'start_only' : 'midpoint_available', ra_deg: ra, dec_deg: dec, coordinate_frame: coordinateContractVerified ? fieldContract.coordinate_frame : 'unverified', coordinate_frame_source: coordinateContractVerified ? fieldContract.coordinate_frame_source : 'unverified', ztf_candidate_schema_version: coordinateContractVerified ? fieldContract.ztf_candidate_schema_version : null, position_uncertainty_arcsec: finite(position.position_uncertainty_arcsec), position_uncertainty_origin: position.position_uncertainty_origin || 'UNKNOWN', position_uncertainty_provenance: position.position_uncertainty_provenance ?? null, position_sigma_ra_cosdec_arcsec: finite(position.position_sigma_ra_cosdec_arcsec), position_sigma_dec_arcsec: finite(position.position_sigma_dec_arcsec), position_correlation: finite(position.position_correlation), position_covariance_arcsec2: position.position_covariance_arcsec2 ?? null, valid_alert_positive_detection: Boolean(quality.valid_alert_positive_detection), association_epoch_eligible: reasons.length === 0, exclusion_reasons: reasons, cutout_selected: selected.has(candid) });
  }
  const partialReasons = [...partial].sort(compareText);
  return { schema_version: ASSOCIATION_EPOCH_INDEX_VERSION, source: { api: archiveSource ? 'offline_alerce_avro_preselected_alerts' : 'babamul_get_alerts_by_object_id', client_version: archiveSource ? null : fieldContract.client_version, returned_record_count: sourceSummary.returned_record_count, deduplicated_full_alert_count: sourceSummary.deduplicated_full_alert_count, fallback_source: sourceSummary.fallback_source, duplicate_candid_conflicts: sourceSummary.duplicate_candid_conflicts, duplicate_conflicts: sourceSummary.duplicate_conflicts, epoch_universe_completeness: partialReasons.length ? 'partial' : 'unverified', completeness_basis: partialReasons.length ? partialReasons.join(';') : 'Pinned Babamul get_alerts() returns a data list without an authoritative total, pagination, or completeness assertion.', limitation_codes: partialReasons }, selection_universe: 'returned_full_alerts_before_cutoff', cutout_selection_independent: true, observation_evidence_cutoff_jd: cutoffJd, counts: { indexed_epoch_count: epochs.length, eligible_epoch_count: epochs.filter((epoch) => epoch.association_epoch_eligible).length, cutout_selected_count: epochs.filter((epoch) => epoch.cutout_selected).length }, epochs };
}

export function buildFieldAvailabilityMatrix(alerts, { sanitizedCandidateFields = LIVE_SANITIZED_CANDIDATE_FIELDS, archiveSource = false, historyNormalization = HISTORY_NORMALIZATION_VERSION } = {}) {
  const retained = new Set([...sanitizedCandidateFields, 'candid']), required = new Set(fieldContract.required_packet_candidate_fields);
  for (const field of required) if (!retained.has(field)) throw new Error(`Live candidate retention policy is incomplete: ${field}`);
  const fields = fieldContract.client_exposed_candidate_fields.map((name) => ({ field: `candidate.${name}`, availability: alerts.some((alert) => raw(candidateOf(alert), name) !== null && raw(candidateOf(alert), name) !== undefined) ? (retained.has(name) ? 'PRESENT_AND_POPULATED' : 'NOT_RETAINED_BY_PACKET_POLICY') : 'PRESENT_BUT_NULL' }));
  fields.push(...fieldContract.desired_but_not_exposed_candidate_fields.map((name) => ({ field: `candidate.${name}`, availability: 'NOT_EXPOSED_BY_PINNED_CLIENT' })));
  if (archiveSource) {
    const candidateFields = [...new Set(alerts.flatMap(alert=>Object.keys(candidateOf(alert))))].sort(compareText);
    return {schema_version: FIELD_MATRIX_VERSION, client_distribution: 'archival_alerce_avro', client_version: null, runtime_model: null, runtime_model_field_order_sha256: null, packet_retention_policy_version: fieldContract.packet_retention_policy_version, source_provenance: 'OFFLINE_ARCHIVAL_ADAPTER_ONLY', source_hashes: {}, ztf_candidate_schema_version: null, coordinate_frame: 'unverified', fields: candidateFields.map(name=>({field:`candidate.${name}`,availability:alerts.some(alert=>raw(candidateOf(alert),name)!==null&&raw(candidateOf(alert),name)!==undefined)?(retained.has(name)?'PRESENT_AND_POPULATED':'NOT_RETAINED_BY_PACKET_POLICY'):'PRESENT_BUT_NULL'}))};
  }
  return { schema_version: FIELD_MATRIX_VERSION, client_distribution: fieldContract.client_distribution, client_version: fieldContract.client_version, runtime_model: fieldContract.runtime_model, runtime_model_field_order_sha256: fieldContract.runtime_model_field_order_sha256, packet_retention_policy_version: fieldContract.packet_retention_policy_version, source_provenance: fieldContract.source_provenance, source_hashes: fieldContract.source_hashes, ztf_candidate_schema_version: fieldContract.ztf_candidate_schema_version, coordinate_frame: fieldContract.coordinate_frame, fields };
}

function pythonNativePolicyJson(value, key = null) {
  if (Array.isArray(value)) return `[${value.map((item) => pythonNativePolicyJson(item)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort(compareText).map((name) => `${JSON.stringify(name)}:${pythonNativePolicyJson(value[name], name)}`).join(',')}}`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (NATIVE_POLICY_FLOAT_FIELDS.has(key) && Number.isInteger(value)) return `${value}.0`;
    if (key === 'metadata_jd_tolerance_days' && value === 0.000001) return '1e-06';
  }
  return JSON.stringify(value);
}
function nativePolicyHash() { return sha256Hex(utf8(pythonNativePolicyJson(nativePolicy))); }
function runtimeProvenance() {
  const packages = { 'astragents-ztf': '0.4.0', babamul: '0.1.0a7', httpx: null, astropy: null, numpy: null, Pillow: null, jsonschema: null };
  return { schema_version: '1.0', collector_version: RUNTIME_PROVENANCE_VERSION, python: { implementation: 'JavaScript', version: globalThis.process?.versions?.node ?? 'Cloudflare Worker', major_minor: 'n/a' }, platform: { system: 'portable', release: 'portable', machine: 'portable' }, packages, missing_packages: Object.keys(packages).filter((name) => packages[name] === null).sort(compareText), reproducibility_state: 'PARTIAL_DIRECT_VERSIONS_RECORDED' };
}
function nativeArtifact(candidate, epochId, candid, eligible) {
  const artifact = { schema_version: 'ztf-native-astrometry-v1', algorithm_version: NATIVE_ASTROMETRY_ALGORITHM_VERSION, provider_version: NATIVE_PRODUCT_PROVIDER_VERSION, policy_version: NATIVE_ASTROMETRY_POLICY_VERSION, policy_sha256: null, policy: nativePolicy, epoch_id: epochId, candid, pid: integer(raw(candidate, 'pid')), field: integer(raw(candidate, 'field')), rcid: integer(raw(candidate, 'rcid')), fid: integer(raw(candidate, 'fid')), jd: finite(raw(candidate, 'jd')), alert_ra_deg: finite(raw(candidate, 'ra')), alert_dec_deg: finite(raw(candidate, 'dec')), status: eligible && positiveDifference(raw(candidate, 'isdiffpos')) === true ? 'UNAVAILABLE' : 'NOT_APPLICABLE', limitation_codes: eligible && positiveDifference(raw(candidate, 'isdiffpos')) === true ? ['NATIVE_PRODUCT_ACQUISITION_DISABLED'] : ['NATIVE_ASTROMETRY_REQUIRES_VALID_POSITIVE_ALERT'], metadata: null, products: [], measurement: null, diagnostics: null };
  return artifact;
}
async function addSanitizedCutout(files, folder, plane, blob, epoch) {
  const rendered = await renderCutout(blob, { difference: plane === 'difference' });
  let image = rendered.image, fits;
  try { fits = encodeSanitizedFits(image, { epoch, plane, preserveCelestialWcs: true }); } catch { fits = encodeSanitizedFits(image, { epoch, plane, preserveCelestialWcs: false }); }
  const maskFits = encodeSanitizedFits(image, { epoch, plane, mask: true, preserveCelestialWcs: false });
  const paths = { fits: `${folder}/${plane}.fits`, png: `${folder}/${plane}.png`, annotated: plane === 'difference' ? `${folder}/difference_annotated.png` : null, maskFits: `${folder}/${plane}_bad_pixel_mask.fits`, maskPng: `${folder}/${plane}_bad_pixel_mask.png` };
  files.set(paths.fits, fits); files.set(paths.png, rendered.previewPng); files.set(paths.maskFits, maskFits); files.set(paths.maskPng, rendered.maskPng);
  if (plane === 'difference') { files.set(`${folder}/bad_pixel_mask.fits`, maskFits); files.set(`${folder}/bad_pixel_mask.png`, rendered.maskPng); files.set(paths.annotated, rendered.annotatedPng); }
  return { source_sha256: await sha256Hex(blob), decoded_sha256: await sha256Hex(image.raw), shape: [image.height, image.width], public_file: `${plane}.fits`, bad_pixel_mask_fits: `${plane}_bad_pixel_mask.fits`, bad_pixel_mask_png: `${plane}_bad_pixel_mask.png`, canonical_bad_pixel_mask_fits: plane === 'difference' ? 'bad_pixel_mask.fits' : null, canonical_bad_pixel_mask_png: plane === 'difference' ? 'bad_pixel_mask.png' : null, ...rendered.metrics };
}
function eligiblePoint(point, lowerJd, snapshotJd) { const jd = finite(raw(point, 'jd')); return jd !== null && lowerJd <= jd && jd <= snapshotJd + 1e-9; }

export async function buildPacket({ objectId, outputDir = null, privateOutputDir = null, snapshotJd = null, triggerCandid = null, triggerJdToleranceDays = 1e-7, maxCutoutEpochs = 12, historyDays = 365, includeBrokerScores = true, secret, decisionStartedAtUtc = new Date().toISOString(), knownHistoryPartialReasons = [], nativeAstrometryFetch = null, providerClient, scanWindows = null, selectedTriggerAlert = null, progress = null, signal = null, archiveSource = false, historyNormalization = HISTORY_NORMALIZATION_VERSION } = {}) {
  if (typeof objectId !== 'string' || !objectId || maxCutoutEpochs <= 0 || historyDays <= 0 || triggerJdToleranceDays < 0) throw new Error('PACKET_BUILD_ARGUMENT_INVALID');
  if (![HISTORY_NORMALIZATION_VERSION, LEGACY_HISTORY_NORMALIZATION].includes(historyNormalization)) throw new Error('HISTORY_NORMALIZATION_INVALID');
  if (nativeAstrometryFetch !== null && nativeAstrometryFetch !== undefined) throw new Error('NATIVE_ASTROMETRY_FETCH_MUST_BE_DISABLED');
  signal?.throwIfAborted();
  const provider = providerClient;
  if (!Array.isArray(provider) || provider.length !== 5) throw new Error('PACKET_PROVIDER_CLIENT_INVALID');
  const full = await callTuple(provider, 3, 'ZTF', objectId); validateAlertIdentity(full, objectId);
  const returned = [...await callTuple(provider, 0, 'ZTF', { object_id: objectId })];
  const [alerts, historySummary] = await prepareAlertHistory(returned, { fallbackAlert: full, requestedObjectId: objectId });
  if (!alerts.length) throw new Error('NO_ELIGIBLE_CANDIDATE');
  const unique = new Map(alerts.map((alert) => [candidOf(alert), alert]));
  let trigger = selectedTriggerAlert;
  if (triggerCandid !== null && triggerCandid !== undefined) {
    triggerCandid = canonicalCandid(triggerCandid); trigger = unique.get(triggerCandid); if (!trigger) throw new Error('TRIGGER_CANDID_NOT_FOUND');
    const triggerJd = jdOf(trigger); if (snapshotJd === null) snapshotJd = triggerJd; if (Math.abs(triggerJd - Number(snapshotJd)) > triggerJdToleranceDays) throw new Error('TRIGGER_JD_MISMATCH');
  }
  if (snapshotJd === null) snapshotJd = Math.max(...alerts.map(jdOf).filter((value) => value !== null));
  const visible = alerts.filter((alert) => jdOf(alert) <= snapshotJd + 1e-9); if (!visible.length) throw new Error('No positive alert exists before snapshot_jd');
  trigger ??= visible.at(-1); triggerCandid ??= candidOf(trigger);
  const earlier = visible.filter((alert) => candidOf(alert) !== triggerCandid), chosen = [...(earlier.length && maxCutoutEpochs > 1 ? selectEvenly(earlier, maxCutoutEpochs - 1) : []), trigger].sort((left, right) => jdOf(left) - jdOf(right) || numericCandidCompare(candidOf(left), candidOf(right)));
  const roles = Object.fromEntries(chosen.map((alert) => [candidOf(alert), ['TIMELINE_SAMPLE']])); roles[candidOf(chosen[0])].push('EARLIEST_SELECTED'); roles[triggerCandid].push('TRIGGER');
  const packetId = await opaquePacketId(secret ?? '', objectId, Number(snapshotJd), triggerCandid), files = new Map(), epochMetrics = [], epochPrivate = [];
  const firstCandidate = candidateOf(visible[0]), firstRa = finite(raw(firstCandidate, 'ra')), firstDec = finite(raw(firstCandidate, 'dec'));
  for (const [index, alert] of chosen.entries()) {
    signal?.throwIfAborted();
    progress?.({ schema_version: PACKET_BUILD_PROGRESS_VERSION, stage: 'acquiring_epoch', completed_epochs: index, total_epochs: chosen.length });
    const epochId = `epoch_${String(index + 1).padStart(3, '0')}`, folder = `observations/${epochId}`, candid = candidOf(alert), cutouts = await callTuple(provider, 2, 'ZTF', candid);
    const sourceMeta = {}, planes = { science: raw(cutouts, 'cutoutScience'), template: raw(cutouts, 'cutoutTemplate'), difference: raw(cutouts, 'cutoutDifference') };
    for (const plane of ['science', 'template', 'difference']) { if (!(planes[plane] instanceof Uint8Array)) throw new Error(`CUTOUT_${plane.toUpperCase()}_INVALID`); sourceMeta[plane] = await addSanitizedCutout(files, folder, plane, planes[plane], index + 1); }
    const quality = detectionRow(candidateOf(alert), { candid, rule: quorum.detection_rule }), position = quality.valid_alert_positive_detection ? deriveAlertPositionCovariance(candidateOf(alert)) : null;
    const metric = epochMetricRow(alert, { epochId, firstRaDeg: firstRa, firstDecDeg: firstDec, renderMetrics: sourceMeta.difference, positionMeasurement: position ?? {} }); metric.quality_rule_version = quality.quality_rule_version; metric.valid_alert_positive_detection = quality.valid_alert_positive_detection; metric.quality_rejection_reasons = quality.quality_rejection_reasons; metric.candid = candid; epochMetrics.push(metric);
    const native = nativeArtifact(candidateOf(alert), epochId, candid, quality.valid_alert_positive_detection); native.policy_sha256 = await nativePolicyHash(); files.set(`${folder}/native_astrometry.json`, jsonBytes(native));
    const alertPublic = { epoch_id: epochId, candid, selection_roles: roles[candid], candidate: candidatePublic(candidateOf(alert), { includeBrokerScores }) }; files.set(`${folder}/alert.json`, jsonBytes(alertPublic)); epochPrivate.push({ epoch_id: epochId, candid, jd: jdOf(alert), source_cutouts: sourceMeta });
    progress?.({ schema_version: PACKET_BUILD_PROGRESS_VERSION, stage: 'epoch_completed', completed_epochs: index + 1, total_epochs: chosen.length });
  }
  signal?.throwIfAborted();
  progress?.({ schema_version: PACKET_BUILD_PROGRESS_VERSION, stage: 'finalizing_packet', completed_epochs: chosen.length, total_epochs: chosen.length });
  const lowerJd = snapshotJd - historyDays, currentCandidate = candidateOf(full), candidatePoints = [...(raw(full, 'prv_candidates', []) ?? [])], nondetectionPoints = [...(raw(full, 'prv_nondetections', []) ?? [])], forcedPoints = [...(raw(full, 'fp_hists', []) ?? [])];
  const sourceRecords = [];
  for (const alert of returned) if (eligiblePoint(candidateOf(alert), lowerJd, snapshotJd)) sourceRecords.push(['get_alerts', candidateOf(alert), raw(alert, 'candid', raw(candidateOf(alert), 'candid'))]);
  if (eligiblePoint(currentCandidate, lowerJd, snapshotJd)) sourceRecords.push(['get_object_current', currentCandidate, raw(full, 'candid', raw(currentCandidate, 'candid'))]);
  for (const point of candidatePoints) if (eligiblePoint(point, lowerJd, snapshotJd)) sourceRecords.push(['prv_candidate', point, raw(point, 'candid')]);
  const [canonicalDetectionRecords, detectionLedger] = reconcileDetectionSources(sourceRecords), detectionRows = canonicalDetectionRecords.map(([point, candid, eventId]) => ({ ...detectionRow(point, { candid, rule: quorum.detection_rule }), canonical_event_id: eventId, candid }));
  const nondetectionRows = dedupePhotometryRows(nondetectionPoints.filter((point) => eligiblePoint(point, lowerJd, snapshotJd)).map(point => photometryRow(point, { historyNormalization }))), forcedRows = dedupePhotometryRows(forcedPoints.filter((point) => eligiblePoint(point, lowerJd, snapshotJd)).map(point => photometryRow(point, { source:'forced', historyNormalization })));
  const historyFields = historyNormalization === LEGACY_HISTORY_NORMALIZATION ? PHOTOMETRY_FIELDS : [...PHOTOMETRY_FIELDS, ...NATIVE_HISTORY_FIELDS];
  files.set('timeline/detections.csv', csvBytes(detectionRows, DETECTION_FIELDS)); files.set('timeline/nondetections.csv', csvBytes(nondetectionRows, historyFields)); files.set('timeline/forced_photometry.csv', csvBytes(forcedRows, historyFields)); files.set('verification/detection_source_ledger.json', jsonBytes(detectionLedger));
   files.set('timeline/cutout_selection.json', jsonBytes({ schema_version: 'role-based-cutout-selection-v2', policy: 'EVENLY_SPACED_WITH_TRIGGER_PINNED', roles_by_candid: roles, selected_candids: chosen.map(candidOf) }));
  files.set('timeline/episode_summary.json', jsonBytes(buildEpisodeSummary(detectionRows, nondetectionRows, forcedRows, { triggerCandid, triggerJd: snapshotJd })));
  const motion = fitAstrometricMotion(epochMetrics, { defaultUncertaintyArcsec: quorum.motion_policy.default_position_uncertainty_arcsec, minimumMotionArcsecPerDay: quorum.motion_policy.minimum_motion_arcsec_per_day, minimumDeltaBic: quorum.motion_policy.minimum_delta_bic, enforceEpochEligibility: true });
  const metricFields = epochMetrics.length ? Object.keys(epochMetrics[0]) : []; files.set('timeline/epoch_metrics.json', jsonBytes({ schema_version: '1.0', time_basis: 'absolute_jd', null_policy: 'unavailable or deliberately blinded values are explicit JSON null', fields: metricFields, epochs: epochMetrics })); files.set('timeline/epoch_metrics.csv', csvBytes(epochMetrics.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value === null ? 'null' : value]))), metricFields)); files.set('timeline/motion_fit.json', jsonBytes(motion));
  const positionEvidence = Object.fromEntries(epochMetrics.filter((row) => row.candid !== null).map((row) => [row.candid, Object.fromEntries(['position_uncertainty_arcsec', 'position_uncertainty_origin', 'position_uncertainty_provenance', 'position_sigma_ra_cosdec_arcsec', 'position_sigma_dec_arcsec', 'position_correlation', 'position_covariance_arcsec2'].map((field) => [field, row[field] ?? null]))]));
  files.set('timeline/association_epoch_index.json', jsonBytes(buildAssociationEpochIndex(alerts, { requestedObjectId: objectId, cutoffJd: snapshotJd, detectionRule: quorum.detection_rule, sourceSummary: historySummary, cutoutSelectedCandids: chosen.map(candidOf), knownPartialReasons: knownHistoryPartialReasons, positionEvidenceByCandid: positionEvidence, archiveSource, coordinateContractVerified: !archiveSource })));
  files.set('context/embedded_field_availability.json', jsonBytes(buildFieldAvailabilityMatrix(visible, {archiveSource}))); files.set('context/catalog_snapshot.json', jsonBytes({ available: false, reason_code: 'CURRENT_CROSS_MATCHES_EXCLUDED_NOT_AS_OF_TRIGGER' })); files.set('context/broker_context.json', jsonBytes({ available: false, reason_code: 'CURRENT_BROKER_CONTEXT_EXCLUDED_NOT_AS_OF_TRIGGER' }));
  const catalogKnowledge = buildCatalogKnowledge({ observationEvidenceCutoffJd: snapshotJd, decisionStartedAtUtc });
  const validPositive = detectionRows.filter((row) => row.valid_alert_positive_detection), negative = detectionRows.filter((row) => positiveDifference(row.isdiffpos) === false), snapshotCandidate = candidateOf(trigger), ndethist = integer(raw(snapshotCandidate, 'ndethist')) ?? 0;
  const association = parseJsonBytes(files.get('timeline/association_epoch_index.json')), fieldMatrix = parseJsonBytes(files.get('context/embedded_field_availability.json'));
  const packet = { schema_version: '2.2', packet_id: packetId, survey: 'ZTF', mode: 'live', created_at_utc: decisionStartedAtUtc, snapshot: { time_basis: 'absolute_jd', cutoff: Number(snapshotJd), cutoff_jd: Number(snapshotJd), trigger_candid: triggerCandid, trigger_jd_tolerance_days: triggerJdToleranceDays }, coordinates: { ra_deg: firstRa, dec_deg: firstDec }, catalog_knowledge: catalogKnowledge, counts: { alert_positive_detections: validPositive.length, alert_negative_detections: negative.length, upper_limits: nondetectionRows.length, forced_photometry_measurements: forcedRows.length, ndethist: Math.max(0, ndethist), cutout_epochs: chosen.length, distinct_nights: new Set(validPositive.filter((row) => row.jd !== null).map((row) => Math.trunc(row.jd + 0.5))).size }, policy: { quality_rule_version: 'ztf-alert-positive-v1', detection_event_reconciliation_version: DETECTION_EVENT_RECONCILIATION_VERSION, motion_model_version: motion.model_version, motion_eligibility_rule_version: motion.eligibility_rule_version, position_uncertainty_policy_version: motion.uncertainty_policy_version, native_astrometry_algorithm_version: NATIVE_ASTROMETRY_ALGORITHM_VERSION, native_astrometry_policy_version: NATIVE_ASTROMETRY_POLICY_VERSION, native_astrometry_policy_sha256: await nativePolicyHash(), native_astrometry_provider_version: NATIVE_PRODUCT_PROVIDER_VERSION, association_epoch_index_version: association.schema_version, embedded_field_matrix_version: fieldMatrix.schema_version, episode_summary_version: 'live-episode-model-comparison-v4', runtime_provenance_version: RUNTIME_PROVENANCE_VERSION, cutout_selection_policy: 'EVENLY_SPACED_WITH_TRIGGER_PINNED', scientist_evidence_contract_version: 'live-scientist-evidence-v1', broker_scores_included: includeBrokerScores, internet_allowed: true, max_cutout_epochs: maxCutoutEpochs, timeline_history_days: historyDays, catalog_snapshot_is_historical: false, ...(historyNormalization === HISTORY_NORMALIZATION_VERSION ? {history_normalization:historyNormalization} : {}) }, files: [] };
  files.set('integrity/runtime_provenance.json', jsonBytes(runtimeProvenance())); packet.files = [...files.keys()].filter((name) => !['packet.json', 'SHA256SUMS'].includes(name)).sort(compareText); files.set('packet.json', jsonBytes(packet)); const manifestText = await buildSha256Sums(files); files.set('SHA256SUMS', utf8(manifestText)); const contentSha256 = await packetContentHash(files); const zipBytes = (await import('./zip.mjs')).writeStoredZip(files);
  const privateMapping = { schema_version: '1.1', packet_id: packetId, ztf_object_id: objectId, snapshot_jd: Number(snapshotJd), trigger_candid: triggerCandid, secret_was_generated: secret === undefined || secret === null, source_epochs: epochPrivate, public_zip_sha256: await sha256Hex(zipBytes) };
  return { packetId, packet, files, manifestBytes: utf8(manifestText), manifestText, contentSha256, zipBytes, counts: packet.counts, snapshotJd: Number(snapshotJd), triggerCandid, privateMapping, privateMappingBytes: jsonBytes(privateMapping), source: { selectedTriggerAlert: trigger, alerts, returnedAlerts: returned, scanWindows: scanWindows ?? [{ start_jd: Math.min(...alerts.map(jdOf)), end_jd: Math.max(...alerts.map(jdOf)), alerts: returned, provider_alert_count: returned.length, capture_scope: 'complete' }] } };
}

export { nativePolicyHash, runtimeProvenance };
