import { sha256Hex } from './json.mjs';
import { DETECTION_EVENT_RECONCILIATION_VERSION } from './packet.mjs';
import { scientificResources } from './scientific-resources.generated.mjs';

// Shared evidence policy implementation, moved from the Windows evidence writer.
// All scientific inputs and visual hashes come from retained packet members.
export function packetEvidenceInputs({ packet, packetFiles }) {
  if (!(packetFiles instanceof Map)) throw new Error('LIVE_PACKET_FILES_MISSING');
  const text = (name) => {
    const bytes = packetFiles.get(name);
    return bytes instanceof Uint8Array ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : undefined;
  };
  return {
    packet,
    summary: { packetId: packet.packet_id },
    availableFiles: new Set(packetFiles.keys()),
    alerts: [...packetFiles.keys()].filter((name) => /^observations\/epoch_[0-9]{3}\/alert\.json$/u.test(name))
      .sort().map((source) => ({ source, text: text(source) })),
    catalogKnowledge: packet.catalog_knowledge,
    timeline: {
      detections: text('timeline/detections.csv') ?? '',
      nondetections: text('timeline/nondetections.csv') ?? '',
      forcedPhotometry: text('timeline/forced_photometry.csv') ?? '',
      canonicalization: text('timeline/canonicalization.json'),
      cutoutSelection: text('timeline/cutout_selection.json'),
      episodeSummary: text('timeline/episode_summary.json'),
      epochMetrics: text('timeline/epoch_metrics.json'),
      motionFit: text('timeline/motion_fit.json'),
      associationEpochIndex: text('timeline/association_epoch_index.json'),
    },
    context: { embeddedFieldAvailability: text('context/embedded_field_availability.json') },
    integrity: { runtimeProvenance: text('integrity/runtime_provenance.json') },
  };
}

const PACKET_SCHEMA_VERSION = scientificResources.protocolManifest.packet.schema_version;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function parseJsonDocument(raw, label) {
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error(label + ' is empty.');
  try { return JSON.parse(text); }
  catch (error) { throw new Error(label + ' is not a single valid JSON document: ' + error.message); }
}

const SCIENTIST_EVIDENCE_CONTRACT_VERSION = 'live-scientist-evidence-v1';
const SCIENTIST_EPISODE_SUMMARY_VERSION = 'live-episode-model-comparison-v4';
const SCIENTIST_RUNTIME_PROVENANCE_VERSION = 'scientific-runtime-provenance-v1';
const SCIENTIST_CUTOUT_SELECTION_VERSION = 'role-based-cutout-selection-v2';
const SCIENTIST_CUTOUT_SELECTION_POLICY = 'EVENLY_SPACED_WITH_TRIGGER_PINNED';
function stableValue(value) {
    if (Array.isArray(value))
        return value.map(stableValue);
    if (isRecord(value))
        return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
    return value;
}
function stableJson(value) {
    return JSON.stringify(stableValue(value));
}
function finite(value) {
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    if (typeof value === 'string' && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed))
            return parsed;
    }
    return null;
}
function integer(value) {
    const parsed = finite(value);
    return parsed !== null && Number.isSafeInteger(parsed) ? parsed : null;
}
function normalizedSsoDesignation(value) {
    if (value === null || value === undefined || value === -999)
        return null;
    if (typeof value !== 'string')
        return null;
    const normalized = value.trim();
    return !normalized || normalized.toLowerCase() === 'null' ? null : normalized;
}
function canonicalCandid(value, label) {
    if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(value)) {
        throw new Error(`${label} must be a canonical decimal string.`);
    }
    return value;
}
function parseBoolean(value) {
    if (value === true || value === 'True' || value === 'true' || value === '1')
        return true;
    if (value === false || value === 'False' || value === 'false' || value === '0')
        return false;
    return null;
}
function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (quoted) {
            if (character === '"' && text[index + 1] === '"') {
                field += '"';
                index += 1;
            }
            else if (character === '"')
                quoted = false;
            else
                field += character;
        }
        else if (character === '"')
            quoted = true;
        else if (character === ',') {
            row.push(field);
            field = '';
        }
        else if (character === '\n') {
            row.push(field.replace(/\r$/, ''));
            rows.push(row);
            row = [];
            field = '';
        }
        else
            field += character;
    }
    if (quoted)
        throw new Error('timeline/detections.csv contains an unterminated quoted field.');
    if (field || row.length) {
        row.push(field.replace(/\r$/, ''));
        rows.push(row);
    }
    if (!rows.length)
        return [];
    const headers = rows[0];
    return rows.slice(1).filter((values) => values.some(Boolean)).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ''])));
}
function uniqueSorted(values) {
    return [...new Set(values)].sort();
}
function readPolicy(value) {
    if (!isRecord(value)
        || value.schema_version !== '1.0'
        || typeof value.evidence_policy_version !== 'string'
        || typeof value.scientist_evidence_policy_version !== 'string'
        || !value.scientist_evidence_policy_version
        || !Array.isArray(value.scientist_claim_codes) || value.scientist_claim_codes.some((code) => typeof code !== 'string')
        || !Number.isSafeInteger(value.visual_epoch_limit) || Number(value.visual_epoch_limit) < 1
        || typeof value.trigger_jd_tolerance_days !== 'number' || value.trigger_jd_tolerance_days < 0
        || !Array.isArray(value.claim_codes) || value.claim_codes.some((code) => typeof code !== 'string')
        || !Array.isArray(value.optional_missing_verifier_codes) || value.optional_missing_verifier_codes.some((code) => typeof code !== 'string')
        || !Array.isArray(value.technical_blocker_verifier_codes) || value.technical_blocker_verifier_codes.some((code) => typeof code !== 'string')
        || !Array.isArray(value.scientific_hard_block_codes) || value.scientific_hard_block_codes.some((code) => typeof code !== 'string')) {
        throw new Error('Live evidence policy is invalid.');
    }
    return value;
}
function epochRows(loaded) {
    if (!loaded.timeline.epochMetrics)
        throw new Error('LIVE_EPOCH_METRICS_MISSING');
    const document = parseJsonDocument(loaded.timeline.epochMetrics, 'timeline/epoch_metrics.json');
    if (!isRecord(document) || !Array.isArray(document.epochs))
        throw new Error('LIVE_EPOCH_METRICS_INVALID');
    return document.epochs.map((value, index) => {
        if (!isRecord(value)
            || typeof value.epoch_id !== 'string' || !/^epoch_[0-9]{3}$/.test(value.epoch_id)
            || typeof value.jd !== 'number' || !Number.isFinite(value.jd)) {
            throw new Error(`LIVE_EPOCH_METRIC_${index + 1}_INVALID`);
        }
        return { ...value, epoch_id: value.epoch_id, candid: canonicalCandid(value.candid, `epoch ${value.epoch_id} candid`), jd: value.jd };
    });
}
function packetSnapshot(loaded) {
    const snapshot = isRecord(loaded.packet.snapshot) ? loaded.packet.snapshot : null;
    const cutoffJd = snapshot ? finite(snapshot.cutoff_jd) : null;
    const tolerance = snapshot ? finite(snapshot.trigger_jd_tolerance_days) : null;
    if (!snapshot || cutoffJd === null || tolerance === null || tolerance < 0)
        throw new Error('Live packet snapshot is incomplete.');
    return {
        triggerCandid: canonicalCandid(snapshot.trigger_candid, 'snapshot.trigger_candid'),
        cutoffJd,
        tolerance,
    };
}
function readVerifiedScientistProducts(loaded, verification, rows, triggerCandid, cutoffJd, tolerance) {
    const packetPolicy = getRecord(loaded.packet.policy);
    if (packetPolicy.scientist_evidence_contract_version !== SCIENTIST_EVIDENCE_CONTRACT_VERSION
        || packetPolicy.episode_summary_version !== SCIENTIST_EPISODE_SUMMARY_VERSION
        || packetPolicy.runtime_provenance_version !== SCIENTIST_RUNTIME_PROVENANCE_VERSION
        || packetPolicy.cutout_selection_policy !== SCIENTIST_CUTOUT_SELECTION_POLICY) {
        throw new Error('LIVE_SCIENTIST_PRODUCT_POLICY_UNSUPPORTED');
    }
    const algorithms = getRecord(verification.algorithm_versions);
    const checks = getRecord(verification.checks);
    const episodeCheck = getRecord(checks.episode_summary);
    const cutoutCheck = getRecord(checks.cutout_selection);
    const runtimeCheck = getRecord(checks.runtime_provenance);
    if (algorithms.episode_summary !== SCIENTIST_EPISODE_SUMMARY_VERSION
        || algorithms.runtime_provenance !== SCIENTIST_RUNTIME_PROVENANCE_VERSION
        || episodeCheck.algorithm_version !== SCIENTIST_EPISODE_SUMMARY_VERSION
        || cutoutCheck.schema_version !== SCIENTIST_CUTOUT_SELECTION_VERSION
        || runtimeCheck.collector_version !== SCIENTIST_RUNTIME_PROVENANCE_VERSION) {
        throw new Error('LIVE_SCIENTIST_PRODUCT_VERIFICATION_MISSING');
    }
    if (!loaded.timeline.episodeSummary)
        throw new Error('LIVE_EPISODE_SUMMARY_MISSING');
    const episodeSummary = parseJsonDocument(loaded.timeline.episodeSummary, 'timeline/episode_summary.json');
    const episodeTrigger = isRecord(episodeSummary) ? getRecord(episodeSummary.trigger) : {};
    const episodeTriggerJd = finite(episodeTrigger.jd);
    if (!isRecord(episodeSummary)
        || episodeSummary.schema_version !== '3.0'
        || episodeSummary.algorithm_version !== SCIENTIST_EPISODE_SUMMARY_VERSION
        || !['READY', 'LIMITED'].includes(String(episodeSummary.status))
        || episodeSummary.classification_scope !== 'DESCRIPTIVE_FACTS_NOT_PHYSICAL_CLASSIFICATION'
        || episodeSummary.calibration_state !== 'UNCALIBRATED_MODEL_COMPARISON'
        || typeof episodeSummary.summary_state !== 'string'
        || episodeCheck.summary_state !== episodeSummary.summary_state
        || canonicalCandid(episodeTrigger.candid, 'episode trigger candid') !== triggerCandid
        || episodeTriggerJd === null
        || Math.abs(episodeTriggerJd - cutoffJd) > tolerance) {
        throw new Error('LIVE_EPISODE_SUMMARY_INVALID');
    }
    if (!loaded.timeline.cutoutSelection)
        throw new Error('LIVE_CUTOUT_SELECTION_MISSING');
    const selection = parseJsonDocument(loaded.timeline.cutoutSelection, 'timeline/cutout_selection.json');
    if (!isRecord(selection)
        || selection.schema_version !== SCIENTIST_CUTOUT_SELECTION_VERSION
        || selection.policy !== SCIENTIST_CUTOUT_SELECTION_POLICY
        || !Array.isArray(selection.selected_candids)
        || !isRecord(selection.roles_by_candid)) {
        throw new Error('LIVE_CUTOUT_SELECTION_INVALID');
    }
    const selectedCandids = selection.selected_candids.map((value, index) => (canonicalCandid(value, `cutout selection candid ${index + 1}`)));
    const rowCandids = rows.map((row) => row.candid);
    if (selectedCandids.length !== new Set(selectedCandids).size
        || rowCandids.length !== new Set(rowCandids).size
        || selectedCandids.length !== rowCandids.length
        || selectedCandids.some((candid) => !rowCandids.includes(candid))
        || cutoutCheck.selected_count !== selectedCandids.length) {
        throw new Error('LIVE_CUTOUT_SELECTION_BINDING_INVALID');
    }
    const rolesByCandid = {};
    for (const [rawCandid, rawRoles] of Object.entries(selection.roles_by_candid)) {
        const candid = canonicalCandid(rawCandid, 'cutout role candid');
        if (!selectedCandids.includes(candid)
            || !Array.isArray(rawRoles)
            || !rawRoles.length
            || rawRoles.some((role) => typeof role !== 'string' || !role)
            || rawRoles.length !== new Set(rawRoles).size) {
            throw new Error('LIVE_CUTOUT_SELECTION_ROLES_INVALID');
        }
        rolesByCandid[candid] = [...rawRoles];
    }
    if (Object.keys(rolesByCandid).length !== selectedCandids.length
        || !rolesByCandid[triggerCandid]?.includes('TRIGGER')) {
        throw new Error('LIVE_CUTOUT_SELECTION_TRIGGER_INVALID');
    }
    if (!loaded.integrity.runtimeProvenance)
        throw new Error('LIVE_RUNTIME_PROVENANCE_MISSING');
    const runtimeProvenance = parseJsonDocument(loaded.integrity.runtimeProvenance, 'integrity/runtime_provenance.json');
    if (!isRecord(runtimeProvenance)
        || runtimeProvenance.schema_version !== '1.0'
        || runtimeProvenance.collector_version !== SCIENTIST_RUNTIME_PROVENANCE_VERSION
        || !['EXACT_DIRECT_VERSIONS_RECORDED', 'PARTIAL_DIRECT_VERSIONS_RECORDED'].includes(String(runtimeProvenance.reproducibility_state))
        || runtimeCheck.reproducibility_state !== runtimeProvenance.reproducibility_state) {
        throw new Error('LIVE_RUNTIME_PROVENANCE_INVALID');
    }
    return {
        episodeSummary,
        cutoutSelection: { selectedCandids, rolesByCandid },
        runtimeProvenance: {
            collectorVersion: SCIENTIST_RUNTIME_PROVENANCE_VERSION,
            reproducibilityState: String(runtimeProvenance.reproducibility_state),
        },
    };
}
function missingForVerifierCode(code) {
    if (code.startsWith('FORCED_PHOTOMETRY'))
        return {
            code, domain: 'TEMPORAL', detail: 'Optional forced-photometry history is unavailable or unreadable.',
            source_ids: ['timeline/forced_photometry.csv'],
        };
    if (code.startsWith('UPPER_LIMITS'))
        return {
            code, domain: 'TEMPORAL', detail: 'Optional upper-limit history is unavailable or unreadable.',
            source_ids: ['timeline/nondetections.csv'],
        };
    return {
        code, domain: 'MOTION', detail: 'A declared motion-fit artifact is unavailable; measured motion remains limited.',
        source_ids: ['timeline/motion_fit.json'],
    };
}
function buildPreflight(verification, policy, packetId) {
    const optional = new Set(policy.optional_missing_verifier_codes);
    const blockers = new Set(policy.technical_blocker_verifier_codes);
    const scientificHardBlocks = new Set(policy.scientific_hard_block_codes);
    const codes = [];
    const technical = [];
    const limitations = [];
    const missing = [];
    for (const discrepancy of verification.discrepancies) {
        const code = isRecord(discrepancy) && typeof discrepancy.code === 'string' && discrepancy.code
            ? discrepancy.code : 'VERIFIER_DISCREPANCY_WITHOUT_CODE';
        codes.push(code);
        if (optional.has(code)) {
            limitations.push(code);
            missing.push(missingForVerifierCode(code));
        }
        else if (blockers.has(code))
            technical.push(code);
        else
            technical.push(`UNKNOWN_VERIFIER_CODE:${code}`);
    }
    const scientific = [];
    for (const code of verification.hard_blocks) {
        if (scientificHardBlocks.has(code))
            scientific.push(code);
        else
            technical.push(`UNKNOWN_VERIFIER_HARD_BLOCK:${code}`);
    }
    if (verification.status === 'FAIL' && !technical.length)
        technical.push('VERIFIER_FAIL_WITHOUT_TECHNICAL_CODE');
    if (verification.status === 'INDETERMINATE' && !codes.length)
        technical.push('VERIFIER_INDETERMINATE_WITHOUT_CODE');
    if (verification.status === 'PASS' && !verification.reproduction_pass)
        technical.push('VERIFIER_REPRODUCTION_STATUS_INCONSISTENT');
    return {
        schema_version: '1.0',
        policy_version: policy.evidence_policy_version,
        packet_id: packetId,
        status: technical.length ? 'BLOCKED' : 'READY',
        verification_status: verification.status,
        verifier_codes: uniqueSorted(codes),
        technical_blocker_codes: uniqueSorted(technical),
        scientific_limitation_codes: uniqueSorted(limitations),
        scientific_hard_block_codes: uniqueSorted(scientific),
        warning_messages: [...verification.warnings],
        missing_evidence: missing,
    };
}
function sourceId(epochId, filename) {
    return `visual:${epochId}:${filename.replace(/\.png$/, '')}`;
}
async function buildVisualManifest(loaded, rows, policy, triggerCandid, cutoffJd, scientistProducts, packetFiles) {
    const trigger = rows.find((row) => row.candid === triggerCandid);
    if (!trigger)
        throw new Error('LIVE_TRIGGER_EPOCH_MISSING');
    const sorted = [...rows].sort((left, right) => left.jd - right.jd || left.candid.localeCompare(right.candid));
    const selected = [];
    const add = (row) => {
        const limit = scientistProducts.cutoutSelection.selectedCandids.length;
        if (row && !selected.some((item) => item.epoch_id === row.epoch_id) && selected.length < limit)
            selected.push(row);
    };
    add(trigger);
    for (const candid of scientistProducts.cutoutSelection.selectedCandids) {
        add(rows.find((row) => row.candid === candid));
    }
    const selectedIds = new Set(selected.map((row) => row.epoch_id));
    const supported = ['science', 'template', 'difference', 'difference_annotated'];
    const mandatoryTrigger = new Set(['science', 'template', 'difference']);
    const visible = [];
    const omitted = [];
    const blockerCodes = [];
    for (const row of sorted) {
        for (const plane of supported) {
            const relative = `observations/${row.epoch_id}/${plane}.png`;
            const id = sourceId(row.epoch_id, `${plane}.png`);
            if (!loaded.availableFiles.has(relative)) {
                if (row.epoch_id === trigger.epoch_id && mandatoryTrigger.has(plane)) {
                    blockerCodes.push(`MANDATORY_TRIGGER_IMAGE_MISSING:${plane}`);
                    omitted.push({ source_id: id, path: relative, sha256: null, reason: 'SOURCE_MISSING' });
                }
                continue;
            }
            if (!selectedIds.has(row.epoch_id)) {
                omitted.push({
                    source_id: id, path: relative,
                    sha256: await sha256Hex(packetFiles.get(relative)),
                    reason: 'EPOCH_NOT_SELECTED',
                });
                continue;
            }
            visible.push({
                source_id: id,
                epoch_id: row.epoch_id,
                plane,
                path: relative,
                sha256: await sha256Hex(packetFiles.get(relative)),
                media_type: 'image/png',
            });
        }
    }
    for (const relative of [...loaded.availableFiles].sort()) {
        if (!/^observations\/epoch_[0-9]{3}\//.test(relative))
            continue;
        if (!/\.fits$/.test(relative) && !/bad_pixel_mask\.png$/.test(relative))
            continue;
        omitted.push({
            source_id: `verifier:${relative.replace(/[^a-zA-Z0-9]+/g, ':').replace(/^:|:$/g, '')}`,
            path: relative,
            sha256: await sha256Hex(packetFiles.get(relative)),
            reason: 'VERIFIER_ONLY',
        });
    }
    visible.sort((left, right) => left.path.localeCompare(right.path));
    omitted.sort((left, right) => left.path.localeCompare(right.path) || left.source_id.localeCompare(right.source_id));
    const modelVisibleInput = visible.map(({ source_id: id, path: sourcePath, sha256: digest, media_type }) => ({
        type: 'image', source_id: id, path: sourcePath, sha256: digest, media_type,
    }));
    const selectedEpochIds = selected.map((row) => row.epoch_id);
    const omittedEpochIds = sorted.map((row) => row.epoch_id).filter((id) => !selectedIds.has(id));
    const manifestCore = { visible_sources: visible, omitted_sources: omitted };
    const manifest = {
        schema_version: '1.0', policy_version: policy.evidence_policy_version,
        packet_id: loaded.summary.packetId, trigger_candid: triggerCandid, cutoff_jd: cutoffJd,
        epoch_limit: selectedEpochIds.length,
        total_epoch_count: rows.length,
        visible_epoch_count: selectedEpochIds.length, selected_epoch_ids: selectedEpochIds,
        omitted_epoch_ids: omittedEpochIds, visible_sources: visible, omitted_sources: omitted,
        model_visible_input: modelVisibleInput,
        source_manifest_sha256: await sha256Hex(stableJson(manifestCore)),
        model_input_sha256: await sha256Hex(stableJson(modelVisibleInput)),
    };
    return { manifest, blockerCodes };
}
function getRecord(value) {
    return isRecord(value) ? value : {};
}
function scientistEpisodeMeasurements(episodeSummary) {
    const history = getRecord(episodeSummary.same_band_history);
    const contrast = getRecord(episodeSummary.current_vs_previous);
    const onset = getRecord(episodeSummary.onset_constraint);
    const color = getRecord(episodeSummary.nearest_pretrigger_cross_band_color);
    const forced = getRecord(episodeSummary.forced_photometry_context);
    const comparison = getRecord(episodeSummary.temporal_model_comparison);
    const models = Array.isArray(comparison.models) ? comparison.models.filter(isRecord) : [];
    const model = (name) => models.find((item) => item.model === name);
    const parameter = (item, name) => {
        if (!item || !Array.isArray(item.parameter_names) || !Array.isArray(item.parameters))
            return null;
        const index = item.parameter_names.indexOf(name);
        return index >= 0 ? finite(item.parameters[index]) : null;
    };
    const constant = model('CONSTANT');
    const linear = model('LINEAR');
    const oneBreak = model('CONTINUOUS_ONE_BREAK');
    const limitations = Array.isArray(episodeSummary.limitations)
        ? episodeSummary.limitations.filter((item) => typeof item === 'string').join(';') || null
        : null;
    return {
        reliability: episodeSummary.status === 'READY' ? 'VALID' : 'LIMITED',
        measurements: {
            status: typeof episodeSummary.status === 'string' ? episodeSummary.status : null,
            summary_state: typeof episodeSummary.summary_state === 'string' ? episodeSummary.summary_state : null,
            classification_scope: typeof episodeSummary.classification_scope === 'string'
                ? episodeSummary.classification_scope : null,
            calibration_state: typeof episodeSummary.calibration_state === 'string'
                ? episodeSummary.calibration_state : null,
            same_band_quality_detection_count: integer(history.quality_detection_count),
            same_band_distinct_nights: integer(history.distinct_nights),
            robust_median_magpsf: finite(history.robust_median_magpsf),
            robust_scatter_mad_mag: finite(history.robust_scatter_mad_mag),
            robust_median_signed_flux: finite(history.robust_median_signed_flux),
            robust_scatter_mad_signed_flux: finite(history.robust_scatter_mad_signed_flux),
            previous_candid: typeof contrast.previous_candid === 'string' ? contrast.previous_candid : null,
            previous_jd: finite(contrast.previous_jd),
            days_since_previous: finite(contrast.days_since_previous),
            delta_mag: finite(contrast.delta_mag),
            delta_mag_uncertainty: finite(contrast.delta_mag_uncertainty),
            nominal_delta_mag_z: finite(contrast.nominal_delta_mag_z),
            delta_flux: finite(contrast.delta_flux),
            delta_flux_uncertainty: finite(contrast.delta_flux_uncertainty),
            nominal_delta_flux_z: finite(contrast.nominal_delta_flux_z),
            contrast_uncertainty_scope: typeof contrast.uncertainty_scope === 'string'
                ? contrast.uncertainty_scope : null,
            onset_state: typeof onset.state === 'string' ? onset.state : null,
            onset_interval_days: finite(onset.interval_days),
            limit_minus_trigger_mag: finite(onset.limit_minus_trigger_mag),
            onset_constraint_strength: typeof onset.constraint_strength === 'string'
                ? onset.constraint_strength : null,
            color_state: typeof color.state === 'string' ? color.state : null,
            color_label: typeof color.color_label === 'string' ? color.color_label : null,
            color_mag: finite(color.color_mag),
            color_uncertainty: finite(color.color_uncertainty),
            color_time_offset_days: finite(color.time_offset_days),
            temporal_model_state: typeof comparison.state === 'string' ? comparison.state : null,
            temporal_model_point_count: integer(comparison.point_count),
            temporal_model_baseline_days: finite(comparison.baseline_days),
            constant_bic: finite(constant?.bic),
            constant_reduced_chi_square: finite(constant?.reduced_chi_square),
            linear_bic: finite(linear?.bic),
            linear_reduced_chi_square: finite(linear?.reduced_chi_square),
            linear_slope_flux_per_day: parameter(linear, 'slope_flux_per_day'),
            one_break_bic: finite(oneBreak?.bic),
            one_break_reduced_chi_square: finite(oneBreak?.reduced_chi_square),
            one_break_jd: finite(oneBreak?.break_jd),
            model_selection_policy: typeof comparison.selection_policy === 'string'
                ? comparison.selection_policy : null,
            forced_measurement_count: integer(forced.same_band_measurement_count),
            forced_signed_flux_count: integer(forced.signed_flux_measurement_count),
            ...(integer(forced.native_dn_flux_pair_count) > 0 ? {forced_native_dn_flux_pair_count: integer(forced.native_dn_flux_pair_count)} : {}),
            forced_reference_group_state: typeof forced.reference_group_state === 'string'
                ? forced.reference_group_state : null,
            forced_quality_state: typeof forced.quality_state === 'string' ? forced.quality_state : null,
            forced_scientific_use: typeof forced.scientific_use === 'string' ? forced.scientific_use : null,
            limitation_codes: limitations,
        },
    };
}
async function buildEvidenceBundle(loaded, verification, policy, rows, manifest, preflight, triggerCandid, cutoffJd, triggerToleranceDays, scientistProducts) {
    const trigger = rows.find((row) => row.candid === triggerCandid);
    if (!trigger)
        throw new Error('LIVE_TRIGGER_EPOCH_MISSING');
    const claims = new Set([...policy.claim_codes, ...policy.scientist_claim_codes]);
    const evidenceItems = [];
    const associations = [];
    const missing = [...preflight.missing_evidence];
    const blockerCodes = [];
    const motionFit = getRecord(getRecord(verification.computed).motion_fit);
    const triggerPositionUncertainty = finite(trigger.position_uncertainty_arcsec);
    const triggerPositionOrigin = typeof trigger.position_uncertainty_origin === 'string'
        ? trigger.position_uncertainty_origin : 'UNKNOWN';
    const hasMeasuredPositionCovariance = triggerPositionUncertainty !== null
        && triggerPositionUncertainty > 0
        && ['MEASURED', 'DERIVED'].includes(triggerPositionOrigin);
    if (!loaded.catalogKnowledge)
        throw new Error('LIVE_CATALOG_KNOWLEDGE_MISSING');
    if (!loaded.context.embeddedFieldAvailability)
        throw new Error('LIVE_FIELD_AVAILABILITY_MISSING');
    const fieldMatrix = parseJsonDocument(loaded.context.embeddedFieldAvailability, 'context/embedded_field_availability.json');
    if (!isRecord(fieldMatrix) || !Array.isArray(fieldMatrix.fields))
        throw new Error('LIVE_FIELD_AVAILABILITY_INVALID');
    const packetPolicy = getRecord(loaded.packet.policy);
    const expectedFieldMatrixVersion = 'babamul-field-availability-v2';
    if (packetPolicy.embedded_field_matrix_version !== expectedFieldMatrixVersion
        || fieldMatrix.schema_version !== expectedFieldMatrixVersion) {
        throw new Error('LIVE_FIELD_AVAILABILITY_VERSION_MISMATCH');
    }
    for (const field of fieldMatrix.fields) {
        if (!isRecord(field) || typeof field.field !== 'string' || typeof field.availability !== 'string')
            continue;
        if (field.availability === 'LOST_BY_ASTRAGENTS_SANITIZER')
            blockerCodes.push(`EMBEDDED_FIELD_LOSS:${field.field}`);
        if (field.availability === 'NOT_RETAINED_BY_PACKET_POLICY')
            missing.push({
                code: `PACKET_POLICY_FIELD_NOT_RETAINED:${field.field}`,
                domain: 'DATA_QUALITY',
                detail: `${field.field} is exposed by the pinned client but is outside the versioned packet-retention policy.`,
                source_ids: ['context/embedded_field_availability.json'],
            });
        if (field.field === 'candidate.sigpos' && hasMeasuredPositionCovariance)
            continue;
        if (field.availability === 'NOT_EXPOSED_BY_PINNED_CLIENT')
            missing.push({
                code: `PINNED_CLIENT_FIELD_NOT_EXPOSED:${field.field}`,
                domain: field.field === 'candidate.sigpos' ? 'MOTION' : 'ASSOCIATION',
                detail: `${field.field} is not exposed by pinned babamul 0.1.0a7; no substitute was manufactured.`,
                source_ids: ['context/embedded_field_availability.json'],
            });
    }
    const algorithms = getRecord(verification.algorithm_versions);
    const detectionReconciliationVersion = algorithms.detection_event_reconciliation;
    const counts = getRecord(getRecord(verification.computed).counts);
    const detectionRows = parseCsv(loaded.timeline.detections);
    const triggerDetection = detectionRows.find((row) => row.candid === triggerCandid);
    const addEvidence = (item) => {
        if (!claims.has(item.claim_code))
            throw new Error(`LIVE_CLAIM_CODE_NOT_ALLOWED:${item.claim_code}`);
        if (item.provenance.as_of_jd > cutoffJd + 1e-9)
            throw new Error(`LIVE_EVIDENCE_AFTER_CUTOFF:${item.claim_code}`);
        evidenceItems.push({ id: `ev_${String(evidenceItems.length + 1).padStart(3, '0')}_${item.claim_code}`, ...item });
    };
    const deterministic = (method, version, sourceIds, asOf = cutoffJd, algorithmDependencies) => {
        const normalizedVersion = typeof version === 'string' && version ? version : 'unknown';
        const dependencyKey = method.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'primary_algorithm';
        const dependencies = algorithmDependencies ?? { [dependencyKey]: normalizedVersion };
        return {
            method,
            version: normalizedVersion,
            algorithm_dependencies: Object.fromEntries(Object.entries(dependencies).map(([name, dependencyVersion]) => [
                name,
                typeof dependencyVersion === 'string' && dependencyVersion ? dependencyVersion : 'unknown',
            ])),
            source_ids: sourceIds,
            as_of_jd: asOf,
        };
    };
    if (!triggerDetection) {
        blockerCodes.push('TRIGGER_DETECTION_ROW_MISSING');
        missing.push({
            code: 'TRIGGER_DETECTION_ROW_MISSING', domain: 'SIGNAL',
            detail: 'The trigger candid has no deterministic detection row.', source_ids: ['timeline/detections.csv'],
        });
    }
    else {
        const qualityPass = parseBoolean(triggerDetection.valid_alert_positive_detection);
        if (qualityPass === null)
            blockerCodes.push('TRIGGER_QUALITY_FLAG_MISSING');
        else
            addEvidence({
                domain: 'SIGNAL',
                claim_code: qualityPass ? 'TRIGGER_POSITIVE_DETECTION_QUALITY_PASS' : 'TRIGGER_POSITIVE_DETECTION_QUALITY_FAIL',
                conclusion: qualityPass ? 'SUPPORTS' : 'CONTRADICTS', reliability: 'VALID', origin: 'ASTRAGENTS_DETERMINISTIC',
                measurements: {
                    candid: triggerCandid,
                    snr_psf: finite(triggerDetection.snr_psf),
                    quality_rule_version: triggerDetection.quality_rule_version || null,
                    quality_rejection_reasons: triggerDetection.quality_rejection_reasons || null,
                },
                provenance: deterministic('validate_positive_detection', algorithms.detection_rule, ['timeline/detections.csv'], trigger.jd),
            });
    }
    for (const [claimCode, field, domain] of [
        ['QUALITY_POSITIVE_DETECTION_COUNT', 'alert_positive_detections', 'SIGNAL'],
        ['DISTINCT_QUALITY_DETECTION_NIGHTS', 'distinct_nights', 'TEMPORAL'],
        ['NEGATIVE_SUBTRACTION_DETECTION_COUNT', 'alert_negative_detections', 'DATA_QUALITY'],
    ]) {
        addEvidence({
            domain, claim_code: claimCode, conclusion: 'CONTEXT', reliability: 'VALID', origin: 'ASTRAGENTS_DETERMINISTIC',
            measurements: { count: integer(counts[field]) },
            provenance: deterministic('canonical detection reconciliation and count recomputation', detectionReconciliationVersion, ['timeline/detections.csv', 'verification/detection_source_ledger.json'], cutoffJd, claimCode === 'NEGATIVE_SUBTRACTION_DETECTION_COUNT'
                ? { detection_event_reconciliation: detectionReconciliationVersion }
                : {
                    detection_event_reconciliation: detectionReconciliationVersion,
                    detection_rule: algorithms.detection_rule,
                }),
        });
    }
    const imageChecks = getRecord(verification.checks).image_metrics;
    const imageRows = Array.isArray(imageChecks) ? imageChecks.filter(isRecord) : [];
    const triggerImage = imageRows.find((row) => row.epoch_id === trigger.epoch_id);
    if (triggerImage) {
        const centralMask = finite(triggerImage.masked_fraction_center_5x5);
        const centralBadPixels = integer(triggerImage.bad_pixel_count_center_5x5);
        const imageVersion = algorithms.image_metrics;
        if (centralMask === null)
            blockerCodes.push('TRIGGER_CENTRAL_MASK_FRACTION_MISSING');
        if (centralBadPixels === null)
            blockerCodes.push('TRIGGER_CENTRAL_BAD_PIXEL_COUNT_MISSING');
        addEvidence({
            domain: 'DATA_QUALITY', claim_code: 'CENTRAL_MASK_FRACTION', conclusion: 'CONTEXT', reliability: 'VALID',
            origin: 'ASTRAGENTS_DETERMINISTIC', measurements: { masked_fraction_center_5x5: centralMask }, unit: 'fraction',
            provenance: deterministic('image_metrics', imageVersion, [`observations/${trigger.epoch_id}/difference.fits`], trigger.jd),
        });
        addEvidence({
            domain: 'DATA_QUALITY', claim_code: 'CENTRAL_BAD_PIXEL_COUNT', conclusion: 'CONTEXT', reliability: 'VALID',
            origin: 'ASTRAGENTS_DETERMINISTIC', measurements: { bad_pixel_count_center_5x5: centralBadPixels }, unit: 'pixel',
            provenance: deterministic('image_metrics', imageVersion, [`observations/${trigger.epoch_id}/difference.fits`], trigger.jd),
        });
        if (centralMask !== null && centralMask > 0)
            addEvidence({
                domain: 'DATA_QUALITY', claim_code: 'TRIGGER_CENTRAL_MASK_CONTAMINATION', conclusion: 'SUPPORTS', reliability: 'VALID',
                origin: 'ASTRAGENTS_DETERMINISTIC', measurements: { masked_fraction_center_5x5: centralMask }, unit: 'fraction',
                provenance: deterministic('image_metrics', imageVersion, [`observations/${trigger.epoch_id}/difference.fits`], trigger.jd),
            });
        if (centralBadPixels !== null && centralBadPixels > 0)
            addEvidence({
                domain: 'DATA_QUALITY', claim_code: 'TRIGGER_CENTRAL_BAD_PIXELS_PRESENT', conclusion: 'SUPPORTS', reliability: 'VALID',
                origin: 'ASTRAGENTS_DETERMINISTIC', measurements: { bad_pixel_count_center_5x5: centralBadPixels }, unit: 'pixel',
                provenance: deterministic('image_metrics', imageVersion, [`observations/${trigger.epoch_id}/difference.fits`], trigger.jd),
            });
    }
    else {
        blockerCodes.push('TRIGGER_IMAGE_METRICS_MISSING');
    }
    const alertSource = `observations/${trigger.epoch_id}/alert.json`;
    const upstream = (claimCode, field, domain, origin, unit = null, context = {}) => {
        const measurement = finite(trigger[field]);
        if (measurement === null)
            return;
        addEvidence({
            domain, claim_code: claimCode, conclusion: 'CONTEXT', reliability: 'VALID', origin,
            measurements: { [field]: measurement, ...context }, unit,
            provenance: deterministic(`ZTF alert candidate.${field}`, field === 'drb' ? trigger.drb_version : 'ZTF-alert-schema', [alertSource], trigger.jd),
        });
    };
    upstream('DISTANCE_TO_DETECTOR_EDGE', 'mindtoedge_px', 'DATA_QUALITY', 'ZTF_ALERT_METADATA', 'pixel', { coordinate_frame: 'ztf_detector' });
    upstream('ZTF_DRB_SCORE', 'drb', 'CLASSIFIER', 'UPSTREAM_CLASSIFIER');
    upstream('ZTF_FWHM_PIXELS', 'fwhm_px', 'MORPHOLOGY', 'ZTF_ALERT_METADATA', 'pixel');
    upstream('ZTF_ELONGATION', 'elong', 'MORPHOLOGY', 'ZTF_ALERT_METADATA');
    upstream('ZTF_CHIPSF_REDUCED_CHI2', 'chipsf', 'MORPHOLOGY', 'ZTF_ALERT_METADATA');
    let staticContextItems = 0;
    for (const row of rows) {
        const source = `observations/${row.epoch_id}/alert.json`;
        const common = {
            epoch_id: row.epoch_id,
            decision_eligibility: 'CONTEXT_ONLY',
            context_is_alert_era: true,
            independent_astragents_query: false,
            coverage_complete: false,
        };
        const referenceFields = {
            reference_source_ra_deg: finite(row.reference_source_ra_deg),
            reference_source_dec_deg: finite(row.reference_source_dec_deg),
            reference_source_distance_px: finite(row.reference_source_distance_px),
            reference_source_magnitude: finite(row.reference_source_magnitude),
            reference_source_magnitude_uncertainty: finite(row.reference_source_magnitude_uncertainty),
            reference_source_chi: finite(row.reference_source_chi),
            reference_source_sharpness: finite(row.reference_source_sharpness),
        };
        if (Object.values(referenceFields).some((item) => item !== null)) {
            addEvidence({
                domain: 'ASSOCIATION', claim_code: 'ZTF_REFERENCE_SOURCE_CONTEXT', conclusion: 'CONTEXT',
                reliability: 'LIMITED', origin: 'ZTF_ALERT_METADATA', measurements: { ...common, ...referenceFields },
                provenance: deterministic('bounded ZTF reference-image source metadata', 'ztf-alert-static-context-v2', [source], row.jd),
            });
            staticContextItems += 1;
        }
        for (const [rank, prefix] of [[1, 'nearest'], [2, 'second'], [3, 'third']]) {
            const correctDistance = finite(row[`${prefix}_ps1_source_distance_arcsec`]);
            const fields = {
                rank,
                source_distance_arcsec: correctDistance,
                star_galaxy_score: finite(row[`${prefix}_ps1_source_star_galaxy_score`]),
                g_mag: finite(row[`${prefix}_ps1_source_g_mag`]),
                r_mag: finite(row[`${prefix}_ps1_source_r_mag`]),
                i_mag: finite(row[`${prefix}_ps1_source_i_mag`]),
                z_mag: finite(row[`${prefix}_ps1_source_z_mag`]),
            };
            if ([
                fields.source_distance_arcsec,
                fields.star_galaxy_score,
                fields.g_mag,
                fields.r_mag,
                fields.i_mag,
                fields.z_mag,
            ].some((item) => item !== null)) {
                addEvidence({
                    domain: 'ASSOCIATION', claim_code: 'ZTF_PS1_SOURCE_CONTEXT', conclusion: 'CONTEXT',
                    reliability: 'LIMITED', origin: 'ZTF_ALERT_METADATA', measurements: { ...common, ...fields },
                    provenance: deterministic('bounded ZTF alert PS1 source metadata', 'ztf-alert-static-context-v2', [source], row.jd),
                });
                staticContextItems += 1;
            }
        }
        const gaiaDistance = finite(row.nearest_gaia_dr1_source_distance_arcsec);
        const gaiaMagnitude = finite(row.nearest_gaia_dr1_source_g_mag);
        if (gaiaDistance !== null || gaiaMagnitude !== null) {
            addEvidence({
                domain: 'ASSOCIATION', claim_code: 'ZTF_GAIA_DR1_PROXIMITY_CONTEXT', conclusion: 'CONTEXT',
                reliability: 'LIMITED',
                origin: 'ZTF_ALERT_METADATA', measurements: {
                    ...common,
                    nearest_distance_arcsec: gaiaDistance,
                    nearest_g_mag: gaiaMagnitude,
                    pair_complete: gaiaDistance !== null && gaiaMagnitude !== null,
                },
                provenance: deterministic('bounded ZTF alert Gaia DR1 proximity metadata', 'ztf-alert-static-context-v2', [source], row.jd),
            });
            staticContextItems += 1;
        }
        const brightDistance = finite(row.nearest_bright_gaia_source_distance_arcsec);
        const brightMagnitude = finite(row.nearest_bright_gaia_source_g_mag);
        if (brightDistance !== null && brightMagnitude !== null) {
            addEvidence({
                domain: 'ASSOCIATION', claim_code: 'ZTF_BRIGHT_GAIA_SOURCE_PROXIMITY', conclusion: 'CONTEXT',
                reliability: 'LIMITED', origin: 'ZTF_ALERT_METADATA', measurements: {
                    ...common,
                    nearest_bright_distance_arcsec: brightDistance,
                    nearest_bright_g_mag: brightMagnitude,
                    upstream_bright_threshold_g_mag: 14,
                },
                provenance: deterministic('paired ZTF alert neargaiabright/maggaiabright metadata', 'ztf-alert-static-context-v2', [source], row.jd),
            });
            staticContextItems += 1;
        }
        else if (brightDistance !== null || brightMagnitude !== null) {
            missing.push({
                code: `ZTF_BRIGHT_GAIA_CONTEXT_INCOMPLETE:${row.epoch_id}`,
                domain: 'ASSOCIATION',
                detail: 'Bright Gaia context requires both neargaiabright and maggaiabright; the incomplete pair was not emitted as evidence.',
                source_ids: [source],
            });
        }
    }
    if (!staticContextItems)
        missing.push({
            code: 'ZTF_EMBEDDED_STATIC_CONTEXT_UNAVAILABLE', domain: 'ASSOCIATION',
            detail: 'No bounded reference-image, PS1, or Gaia alert metadata is available; this is not evidence that no source exists.',
            source_ids: ['context/embedded_field_availability.json'],
        });
    for (const [claimCode, field, unit] of [
        ['GLOBAL_ABS_WEIGHTED_CENTROID_OFFSET', 'centroid_offset_px', 'pixel'],
        ['GLOBAL_DIFFERENCE_SIGN_BALANCE', 'dipole_score', null],
    ]) {
        const measurement = finite(trigger[field]);
        if (measurement === null)
            continue;
        addEvidence({
            domain: 'MORPHOLOGY', claim_code: claimCode, conclusion: 'CONTEXT', reliability: 'LIMITED',
            origin: 'ASTRAGENTS_DETERMINISTIC', measurements: { [field]: measurement }, unit,
            provenance: deterministic('whole-stamp image_metrics summary', algorithms.image_metrics, [`observations/${trigger.epoch_id}/difference.fits`], trigger.jd),
        });
    }
    const positiveCount = integer(counts.alert_positive_detections);
    const negativeCount = integer(counts.alert_negative_detections);
    addEvidence({
        domain: 'TEMPORAL', claim_code: 'DETECTION_HISTORY_SUMMARY', conclusion: 'CONTEXT', reliability: 'VALID',
        origin: 'ASTRAGENTS_DETERMINISTIC', measurements: { quality_positive_detections: positiveCount, negative_subtraction_detections: negativeCount },
        provenance: deterministic('canonical detection reconciliation and count recomputation', detectionReconciliationVersion, ['timeline/detections.csv']),
    });
    const episode = scientistEpisodeMeasurements(scientistProducts.episodeSummary);
    addEvidence({
        domain: 'TEMPORAL', claim_code: 'TEMPORAL_EPISODE_MODEL_COMPARISON', conclusion: 'CONTEXT',
        reliability: episode.reliability,
        origin: 'ASTRAGENTS_DETERMINISTIC', measurements: episode.measurements,
        provenance: deterministic('independently verified descriptive episode facts and temporal model comparison', algorithms.episode_summary, [
            'timeline/detections.csv', 'timeline/nondetections.csv',
            'timeline/forced_photometry.csv', 'timeline/episode_summary.json',
            'integrity/runtime_provenance.json',
        ], trigger.jd, {
            episode_summary: algorithms.episode_summary,
            scientific_runtime_provenance: scientistProducts.runtimeProvenance.collectorVersion,
        }),
    });
    addEvidence({
        domain: 'TEMPORAL', claim_code: 'UPPER_LIMIT_HISTORY_SUMMARY', conclusion: 'CONTEXT',
        reliability: preflight.scientific_limitation_codes.some((code) => code.startsWith('UPPER_LIMITS')) ? 'LIMITED' : 'VALID',
        origin: 'ASTRAGENTS_DETERMINISTIC', measurements: {
            source_available: !preflight.scientific_limitation_codes.some((code) => code.startsWith('UPPER_LIMITS')),
            upper_limits: integer(counts.upper_limits),
        },
        provenance: deterministic('verify_science_packet row count', algorithms.verifier, ['timeline/nondetections.csv']),
    });
    addEvidence({
        domain: 'TEMPORAL', claim_code: 'FORCED_PHOTOMETRY_AVAILABILITY', conclusion: 'CONTEXT',
        reliability: preflight.scientific_limitation_codes.some((code) => code.startsWith('FORCED_PHOTOMETRY')) ? 'LIMITED' : 'VALID',
        origin: 'ASTRAGENTS_DETERMINISTIC', measurements: {
            source_available: !preflight.scientific_limitation_codes.some((code) => code.startsWith('FORCED_PHOTOMETRY')),
            measurement_count: integer(counts.forced_photometry_measurements),
        },
        provenance: deterministic('verify_science_packet row count', algorithms.verifier, ['timeline/forced_photometry.csv']),
    });
    const times = rows.map((row) => row.jd).filter((jd) => jd <= cutoffJd + 1e-9);
    addEvidence({
        domain: 'TEMPORAL', claim_code: 'OBSERVATION_TIME_BASELINE', conclusion: 'CONTEXT', reliability: 'VALID',
        origin: 'ASTRAGENTS_DETERMINISTIC', measurements: {
            first_jd: times.length ? Math.min(...times) : null,
            last_jd: times.length ? Math.max(...times) : null,
            baseline_days: times.length ? Math.max(...times) - Math.min(...times) : null,
        }, unit: 'day',
        provenance: deterministic('Live evidence temporal normalization', policy.evidence_policy_version, ['timeline/epoch_metrics.json']),
    });
    const motionSummary = getRecord(motionFit.input_summary);
    const limitations = Array.isArray(motionFit.limitations) ? motionFit.limitations.filter((item) => typeof item === 'string') : [];
    const motionSources = preflight.scientific_limitation_codes.includes('MOTION_FIT_MISSING')
        ? ['timeline/epoch_metrics.json']
        : ['timeline/epoch_metrics.json', 'timeline/motion_fit.json'];
    if (scientistProducts) {
        const parameters = getRecord(motionFit.parameters);
        const fitQuality = getRecord(motionFit.fit_quality);
        addEvidence({
            domain: 'MOTION', claim_code: 'ASTROMETRIC_H0_H1_MODEL_COMPARISON',
            conclusion: 'UNRESOLVED', reliability: 'LIMITED',
            origin: 'ASTRAGENTS_DETERMINISTIC',
            measurements: {
                epoch_count: integer(motionSummary.epoch_count),
                time_baseline_days: finite(motionSummary.time_baseline_days),
                default_position_uncertainty_used: typeof motionSummary.default_position_uncertainty_used === 'boolean'
                    ? motionSummary.default_position_uncertainty_used : null,
                h1_residual_degrees_of_freedom: integer(motionSummary.h1_residual_degrees_of_freedom),
                reference_jd: finite(parameters.reference_jd),
                mu_ra_arcsec_per_day: finite(parameters.mu_ra_arcsec_per_day),
                mu_dec_arcsec_per_day: finite(parameters.mu_dec_arcsec_per_day),
                speed_arcsec_per_day: finite(parameters.speed_arcsec_per_day),
                mu_ra_uncertainty: finite(parameters.mu_ra_uncertainty),
                mu_dec_uncertainty: finite(parameters.mu_dec_uncertainty),
                speed_uncertainty: finite(parameters.speed_uncertainty),
                h0_chi2: finite(fitQuality.h0_chi2), h0_dof: integer(fitQuality.h0_dof),
                h0_bic: finite(fitQuality.h0_bic), h1_chi2: finite(fitQuality.h1_chi2),
                h1_dof: integer(fitQuality.h1_dof), h1_bic: finite(fitQuality.h1_bic),
                delta_bic_h0_minus_h1: finite(fitQuality.delta_bic_h0_minus_h1),
                trigger_position_uncertainty_arcsec: triggerPositionUncertainty,
                trigger_position_uncertainty_origin: triggerPositionOrigin,
                classification_scope: 'DESCRIPTIVE_H0_H1_COMPARISON_ONLY',
                calibration_state: 'UNCALIBRATED_MODEL_COMPARISON',
                selection_policy: 'NO_AUTOMATIC_EVIDENCE_CONCLUSION',
                limitation_codes: limitations.join(';') || null,
            },
            provenance: deterministic('independently verified astrometric H0/H1 descriptive comparison', algorithms.motion_model, [...motionSources, 'integrity/runtime_provenance.json'], cutoffJd, {
                astrometric_motion_model: algorithms.motion_model,
                scientific_runtime_provenance: scientistProducts.runtimeProvenance.collectorVersion,
            }),
        });
    }
    else {
        const classification = typeof motionFit.classification === 'string' ? motionFit.classification : 'unresolved';
        const motionClaim = classification === 'moving_supported' ? 'LINEAR_MOTION_PREFERRED'
            : classification === 'stationary_supported' ? 'STATIONARY_HYPOTHESIS_NOT_REJECTED' : 'MOTION_UNRESOLVED';
        addEvidence({
            domain: 'MOTION', claim_code: motionClaim,
            conclusion: classification === 'unresolved' ? 'UNRESOLVED' : 'SUPPORTS',
            reliability: limitations.length || preflight.scientific_limitation_codes.includes('MOTION_FIT_MISSING') ? 'LIMITED' : 'VALID',
            origin: 'ASTRAGENTS_DETERMINISTIC',
            measurements: {
                classification, epoch_count: integer(motionSummary.epoch_count),
                time_baseline_days: finite(motionSummary.time_baseline_days),
                default_position_uncertainty_used: typeof motionSummary.default_position_uncertainty_used === 'boolean'
                    ? motionSummary.default_position_uncertainty_used : null,
                eligible_epoch_count: Array.isArray(motionSummary.eligible_candids) ? motionSummary.eligible_candids.length : null,
                excluded_epoch_count: Array.isArray(motionSummary.excluded_epochs) ? motionSummary.excluded_epochs.length : null,
                motion_eligibility_rule_version: typeof motionFit.eligibility_rule_version === 'string' ? motionFit.eligibility_rule_version : null,
                position_uncertainty_policy_version: typeof motionFit.uncertainty_policy_version === 'string' ? motionFit.uncertainty_policy_version : null,
                trigger_position_uncertainty_arcsec: triggerPositionUncertainty,
                trigger_position_uncertainty_origin: triggerPositionOrigin,
                limitation_codes: limitations.join(';') || null,
            },
            provenance: deterministic('fit_astrometric_motion H0/H1 comparison', algorithms.motion_model, motionSources),
        });
    }
    const designation = normalizedSsoDesignation(trigger.ssnamenr);
    const distance = finite(trigger.ssdistnr_arcsec);
    const angularDistance = distance !== null && distance >= 0 && distance <= 30 ? distance : null;
    if (designation && angularDistance === null) {
        missing.push({
            code: 'ZTF_ALERT_SSO_CONTEXT_INCONSISTENT', domain: 'ASSOCIATION',
            detail: 'The alert contains an SSO designation without a valid in-contract angular distance; no selectable association was created.',
            source_ids: [alertSource],
        });
    }
    else if (designation && angularDistance !== null) {
        const verificationAssociation = getRecord(getRecord(verification.computed).association);
        const eligible = verificationAssociation.type === 'solar_system_object'
            && verificationAssociation.explains_event === true && verificationAssociation.hard_block === true;
        const association = {
            id: `assoc_ztf_sso_${(await sha256Hex(`${designation}\0${triggerCandid}`)).slice(0, 12)}`,
            type: 'SOLAR_SYSTEM_OBJECT', designation, angular_distance_arcsec: angularDistance,
            origin: 'ZTF_ALERT_METADATA', source_ids: [alertSource], as_of_jd: trigger.jd,
            eligible_to_explain_event: eligible,
            limitation_codes: ['NOT_AN_INDEPENDENT_ASTRAGENTS_EPHEMERIS_SOLUTION'],
        };
        associations.push(association);
        addEvidence({
            domain: 'ASSOCIATION', claim_code: 'ZTF_ALERT_SSO_ASSOCIATION', conclusion: eligible ? 'SUPPORTS' : 'CONTEXT',
            reliability: 'LIMITED', origin: 'ZTF_ALERT_METADATA',
            measurements: { association_id: association.id, designation, angular_distance_arcsec: angularDistance, eligible_to_explain_event: eligible }, unit: 'arcsec',
            provenance: deterministic('ZTF alert candidate.ssnamenr/ssdistnr', 'ZTF-alert-schema', [alertSource], trigger.jd),
        });
    }
    addEvidence({
        domain: 'ASSOCIATION', claim_code: 'CATALOG_CONTEXT_NOT_AVAILABLE_AS_OF_TRIGGER', conclusion: 'CONTEXT',
        reliability: 'VALID', origin: 'ASTRAGENTS_DETERMINISTIC', measurements: { current_cross_matches_excluded: true },
        provenance: deterministic('trigger-time leakage policy', policy.evidence_policy_version, ['context/catalog_snapshot.json']),
    });
    missing.push({
        code: 'CATALOG_CONTEXT_NOT_AVAILABLE_AS_OF_TRIGGER', domain: 'ASSOCIATION',
        detail: 'Current broker cross-matches are not historical snapshots and were excluded.',
        source_ids: ['context/catalog_snapshot.json'],
    });
    const evidence = {
        schema_version: '1.2', evidence_policy_version: policy.evidence_policy_version,
        packet_id: loaded.summary.packetId, trigger: { candid: triggerCandid, jd: trigger.jd }, cutoff_jd: cutoffJd,
        catalog_knowledge: loaded.catalogKnowledge,
        evidence_items: evidenceItems, associations, missing_evidence: missing,
        model_visible_sources: manifest.visible_sources, omitted_visual_sources: manifest.omitted_sources,
    };
    return { evidence, blockerCodes };
}
export async function buildLiveEvidenceArtifacts({ packet, packetFiles, verification, policy: policyInput }) {
    const loaded = packetEvidenceInputs({ packet, packetFiles });
    if (loaded.packet.mode !== 'live')
        throw new Error('Live evidence artifacts require a Live packet.');
    if (loaded.packet.schema_version !== PACKET_SCHEMA_VERSION)
        throw new Error('LIVE_PACKET_SCHEMA_UNSUPPORTED');
    if (verification.packet_id !== loaded.summary.packetId)
        throw new Error('LIVE_VERIFICATION_PACKET_MISMATCH');
    const packetPolicy = getRecord(loaded.packet.policy);
    const algorithms = getRecord(verification.algorithm_versions);
    if (packetPolicy.detection_event_reconciliation_version !== DETECTION_EVENT_RECONCILIATION_VERSION
        || algorithms.detection_event_reconciliation !== DETECTION_EVENT_RECONCILIATION_VERSION) {
        throw new Error('LIVE_DETECTION_EVENT_RECONCILIATION_VERSION_UNSUPPORTED');
    }
    const policy = readPolicy(policyInput);
    const { triggerCandid, cutoffJd, tolerance } = packetSnapshot(loaded);
    if (Math.abs(tolerance - policy.trigger_jd_tolerance_days) > Number.EPSILON)
        throw new Error('LIVE_TRIGGER_TOLERANCE_POLICY_MISMATCH');
    const rows = epochRows(loaded);
    if (rows.some((row) => row.jd > cutoffJd + tolerance))
        throw new Error('LIVE_EPOCH_AFTER_CUTOFF');
    if (packetPolicy.scientist_evidence_contract_version !== SCIENTIST_EVIDENCE_CONTRACT_VERSION) {
        throw new Error('LIVE_SCIENTIST_PRODUCT_POLICY_UNSUPPORTED');
    }
    const scientistProducts = readVerifiedScientistProducts(loaded, verification, rows, triggerCandid, cutoffJd, tolerance);
    const artifactPolicy = {
        ...policy,
        evidence_policy_version: policy.scientist_evidence_policy_version,
    };
    const preflight = buildPreflight(verification, artifactPolicy, loaded.summary.packetId);
    const visual = await buildVisualManifest(loaded, rows, artifactPolicy, triggerCandid, cutoffJd, scientistProducts, packetFiles);
    preflight.technical_blocker_codes = uniqueSorted([...preflight.technical_blocker_codes, ...visual.blockerCodes]);
    const built = await buildEvidenceBundle(loaded, verification, artifactPolicy, rows, visual.manifest, preflight, triggerCandid, cutoffJd, tolerance, scientistProducts);
    preflight.technical_blocker_codes = uniqueSorted([...preflight.technical_blocker_codes, ...built.blockerCodes]);
    preflight.status = preflight.technical_blocker_codes.length ? 'BLOCKED' : 'READY';
    built.evidence.missing_evidence = [...built.evidence.missing_evidence, ...preflight.missing_evidence.filter((item) => (!built.evidence.missing_evidence.some((existing) => existing.code === item.code)))];
    return { preflight, evidence: built.evidence, manifest: visual.manifest };
}
