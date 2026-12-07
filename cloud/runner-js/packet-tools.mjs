import { sha256Hex, utf8 } from './json.mjs';

// Packet inspect builders shared by the Windows producer and independent replay.
// Moved from runner/services/live/scientific-packet-tools.ts; no filesystem I/O.
const DEFAULT_TIMELINE_ROWS = 60;
const MAX_TIMELINE_RESPONSE_ROW_BYTES = 3 * 1024 * 1024;
const MAX_TIMELINE_CSV_BYTES = 4 * 1024 * 1024;
const MAX_TIMELINE_CSV_ROWS = 100_000;
const MAX_TOOL_IMAGE_CHARS = 12 * 1024 * 1024;
const IMAGE_PLANES = ['science', 'template', 'difference', 'difference_annotated'];
export class ScientificToolError extends Error {
    constructor(code) {
        super(code);
        this.code = code;
        this.name = 'ScientificToolError';
    }
}
export function recordArguments(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new ScientificToolError('INVALID_ARGUMENT');
    }
    return value;
}
export function exactKeys(value, allowed) {
    if (Object.keys(value).some((key) => !allowed.includes(key))) {
        throw new ScientificToolError('INVALID_ARGUMENT');
    }
}
function finiteNumber(value, name) {
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new ScientificToolError(`INVALID_${name.toUpperCase()}`);
    }
    return value;
}
export function parseScientificCsv(text) {
    if (text.includes('\0') || utf8(text).length > MAX_TIMELINE_CSV_BYTES) {
        throw new ScientificToolError('TIMELINE_CSV_INVALID');
    }
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    let quoteClosed = false;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        if (quoted) {
            if (character === '"' && text[index + 1] === '"') {
                field += '"';
                index += 1;
            }
            else if (character === '"') {
                quoted = false;
                quoteClosed = true;
            }
            else {
                field += character;
            }
            continue;
        }
        if (quoteClosed && ![',', '\n', '\r'].includes(character)) {
            throw new ScientificToolError('TIMELINE_CSV_INVALID');
        }
        if (character === '"') {
            if (field.length)
                throw new ScientificToolError('TIMELINE_CSV_INVALID');
            quoted = true;
            quoteClosed = false;
        }
        else if (character === ',') {
            row.push(field);
            field = '';
            quoteClosed = false;
        }
        else if (character === '\n') {
            row.push(field.replace(/\r$/, ''));
            rows.push(row);
            if (rows.length > MAX_TIMELINE_CSV_ROWS + 1) {
                throw new ScientificToolError('TIMELINE_CSV_TOO_MANY_ROWS');
            }
            row = [];
            field = '';
            quoteClosed = false;
        }
        else if (character !== '\r' || text[index + 1] !== '\n') {
            field += character;
        }
    }
    if (quoted)
        throw new ScientificToolError('TIMELINE_CSV_INVALID');
    if (field || row.length) {
        row.push(field.replace(/\r$/, ''));
        rows.push(row);
    }
    if (!rows.length)
        return [];
    const headers = rows[0].map((header) => header.trim());
    if (!headers.length || headers.some((header) => !header) || new Set(headers).size !== headers.length) {
        throw new ScientificToolError('TIMELINE_CSV_HEADER_INVALID');
    }
    return rows.slice(1)
        .filter((values) => values.some((value) => value !== ''))
        .map((values) => {
        if (values.length > headers.length) {
            throw new ScientificToolError('TIMELINE_CSV_COLUMN_COUNT_INVALID');
        }
        return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? '']));
    });
}
function timelineTime(row) {
    for (const key of ['time', 'jd', 'jd_start', 'jd_mid']) {
        const raw = row[key];
        if (typeof raw === 'string' && raw.trim()) {
            const value = Number(raw);
            if (Number.isFinite(value))
                return value;
        }
    }
    return null;
}
function pngDataUrl(bytes) {
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end).map((byte) => byte & 0x7f));
    if (bytes.length < 45 || !signature.every((value, index) => bytes[index] === value)
        || ascii(12, 16) !== 'IHDR' || ascii(bytes.length - 8, bytes.length - 4) !== 'IEND') {
        throw new ScientificToolError('IMAGE_INVALID_PNG');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16), height = view.getUint32(20);
    if (width < 1 || height < 1 || width > 4096 || height > 4096) {
        throw new ScientificToolError('IMAGE_DIMENSIONS_INVALID');
    }
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return { url: 'data:image/png;base64,' + btoa(binary), width, height };
}
export function availableEpochIds(loaded) {
    return [...new Set([...loaded.availableFiles]
            .map((file) => /^observations\/(epoch_[0-9]{3})\/alert\.json$/.exec(file)?.[1])
            .filter((value) => Boolean(value)))].sort();
}
function timelineSources(loaded) {
    return {
        DETECTIONS: { source: 'timeline/detections.csv', content: loaded.timeline.detections, kind: 'CSV' },
        NONDETECTIONS: { source: 'timeline/nondetections.csv', content: loaded.timeline.nondetections, kind: 'CSV' },
        FORCED_PHOTOMETRY: { source: 'timeline/forced_photometry.csv', content: loaded.timeline.forcedPhotometry, kind: 'CSV' },
        CANONICALIZATION: { source: 'timeline/canonicalization.json', content: loaded.timeline.canonicalization, kind: 'JSON' },
        CUTOUT_SELECTION: { source: 'timeline/cutout_selection.json', content: loaded.timeline.cutoutSelection, kind: 'JSON' },
        EPISODE_FACTS: { source: 'timeline/episode_summary.json', content: loaded.timeline.episodeSummary, kind: 'JSON' },
        EPOCH_METRICS: { source: 'timeline/epoch_metrics.json', content: loaded.timeline.epochMetrics, kind: 'JSON' },
        MOTION_FIT: { source: 'timeline/motion_fit.json', content: loaded.timeline.motionFit, kind: 'JSON' },
        ASSOCIATION_EPOCH_INDEX: { source: 'timeline/association_epoch_index.json', content: loaded.timeline.associationEpochIndex, kind: 'JSON' },
    };
}
export function packetScientificToolDefinitions(loaded) {
    const datasets = Object.entries(timelineSources(loaded))
        .filter(([, value]) => value.content !== undefined)
        .map(([name]) => name);
    return [
        {
            type: 'function',
            name: 'inspect_timeline',
            description: 'Read the newest matching rows from a bounded packet timeline table, or read a verified deterministic timeline product. Narrow time or band filters when an older baseline is needed.',
            inputSchema: {
                type: 'object',
                properties: {
                    scientific_question: { type: 'string', minLength: 8, maxLength: 512 },
                    dataset: { type: 'string', enum: datasets },
                    band: { type: 'string', minLength: 1 },
                    start_jd: { type: 'number' },
                    end_jd: { type: 'number' },
                    max_rows: { type: 'integer', minimum: 1 },
                },
                required: ['scientific_question', 'dataset'],
                additionalProperties: false,
            },
        },
        {
            type: 'function',
            name: 'inspect_epoch',
            description: 'Inspect packet-retained epoch metadata and optionally selected PNG planes. By default the alert metadata is included and no images are returned.',
            inputSchema: {
                type: 'object',
                properties: {
                    scientific_question: { type: 'string', minLength: 8, maxLength: 512 },
                    epoch_id: { type: 'string', enum: availableEpochIds(loaded) },
                    include_alert: { type: 'boolean' },
                    planes: {
                        type: 'array',
                        items: { type: 'string', enum: IMAGE_PLANES },
                        uniqueItems: true,
                        maxItems: IMAGE_PLANES.length,
                    },
                },
                required: ['scientific_question', 'epoch_id'],
                additionalProperties: false,
            },
        },
    ];
}
function inspectTimeline(options) {
    const { id, args, loaded, baseArtifacts } = options;
    exactKeys(args, ['scientific_question', 'dataset', 'band', 'start_jd', 'end_jd', 'max_rows']);
    const dataset = typeof args.dataset === 'string' ? args.dataset : '';
    const entry = timelineSources(loaded)[dataset];
    if (!entry?.content)
        throw new ScientificToolError('TIMELINE_DATASET_UNAVAILABLE');
    const band = args.band === undefined
        ? undefined
        : typeof args.band === 'string' && args.band.trim()
            ? args.band.trim()
            : (() => { throw new ScientificToolError('INVALID_BAND'); })();
    const startJd = finiteNumber(args.start_jd, 'start_jd');
    const endJd = finiteNumber(args.end_jd, 'end_jd');
    if (startJd !== undefined && endJd !== undefined && startJd > endJd) {
        throw new ScientificToolError('INVALID_TIME_RANGE');
    }
    const maxRowsRaw = args.max_rows ?? DEFAULT_TIMELINE_ROWS;
    if (typeof maxRowsRaw !== 'number' || !Number.isSafeInteger(maxRowsRaw)
        || maxRowsRaw < 1) {
        throw new ScientificToolError('INVALID_MAX_ROWS');
    }
    const baseLimitations = dataset === 'FORCED_PHOTOMETRY'
        ? ['REFERENCE_GROUP_AND_FULL_QUALITY_METADATA_LIMITED', 'CONTEXT_ONLY_UNTIL_QUALITY_QUALIFIED']
        : [];
    let effectiveLimitations = baseLimitations;
    let result;
    const claimValueContract = {
        json_pointer_values: 'COPY_EXACT_JSON_SCALAR_VALUE_AND_TYPE',
        csv_row_scalars: 'STRINGS_PRESERVED_FROM_SOURCE; DO_NOT_COERCE_TO_NUMBER_OR_BOOLEAN',
    };
    if (entry.kind === 'JSON') {
        if (band !== undefined || startJd !== undefined || endJd !== undefined || args.max_rows !== undefined) {
            throw new ScientificToolError('FILTER_NOT_APPLICABLE_TO_JSON_PRODUCT');
        }
        result = {
            schema_version: 'live-timeline-tool-result-v3',
            artifact_id: id,
            packet_id: baseArtifacts.evidence.packet_id,
            scientific_question: args.scientific_question,
            source_file: entry.source,
            claim_value_contract: claimValueContract,
            product: JSON.parse(entry.content),
            limitation_codes: effectiveLimitations,
        };
    }
    else {
        const rows = parseScientificCsv(entry.content);
        const filtered = rows.filter((row) => {
            if (band !== undefined && String(row.band ?? row.fid ?? '').trim() !== band)
                return false;
            const time = timelineTime(row);
            if (startJd !== undefined && (time === null || time < startJd))
                return false;
            if (endJd !== undefined && (time === null || time > endJd))
                return false;
            return true;
        });
        const indexed = filtered.map((row, sourceIndex) => ({ row, sourceIndex, time: timelineTime(row) }));
        const numericTimeComplete = indexed.every((item) => item.time !== null);
        const ordered = numericTimeComplete
            ? [...indexed].sort((left, right) => (left.time - right.time) || (left.sourceIndex - right.sourceIndex))
            : indexed;
        const rowLimitedEntries = ordered.slice(Math.max(0, ordered.length - maxRowsRaw));
        const selectedReverse = [];
        let selectedBytes = 0;
        for (let index = rowLimitedEntries.length - 1; index >= 0; index -= 1) {
            const candidate = rowLimitedEntries[index];
            const candidateBytes = utf8(JSON.stringify(candidate.row)).length + 1;
            if (candidateBytes > MAX_TIMELINE_RESPONSE_ROW_BYTES) {
                throw new ScientificToolError('TIMELINE_ROW_TOO_LARGE');
            }
            if (selectedReverse.length && selectedBytes + candidateBytes > MAX_TIMELINE_RESPONSE_ROW_BYTES)
                break;
            selectedReverse.push(candidate);
            selectedBytes += candidateBytes;
        }
        const selectedEntries = selectedReverse.reverse();
        const selected = selectedEntries.map((item) => item.row);
        const selectedTimes = selectedEntries.map((item) => item.time).filter((value) => value !== null);
        const rowLimitApplied = ordered.length > rowLimitedEntries.length;
        const byteLimitApplied = rowLimitedEntries.length > selectedEntries.length;
        const selectionLimitations = [
            ...baseLimitations,
            ...(!numericTimeComplete ? ['TIME_COLUMN_INCOMPLETE_SOURCE_ORDER_FALLBACK'] : []),
            ...(byteLimitApplied ? ['TIMELINE_RESPONSE_BYTE_LIMIT_APPLIED'] : []),
        ];
        result = {
            schema_version: 'live-timeline-tool-result-v3',
            artifact_id: id,
            packet_id: baseArtifacts.evidence.packet_id,
            scientific_question: args.scientific_question,
            source_file: entry.source,
            claim_value_contract: claimValueContract,
            filters: { band: band ?? null, start_jd: startJd ?? null, end_jd: endJd ?? null },
            selection: numericTimeComplete ? 'LATEST_BY_NUMERIC_TIME' : 'LATEST_BY_SOURCE_ORDER_FALLBACK',
            returned_order: numericTimeComplete ? 'TIME_ASCENDING' : 'SOURCE_ORDER_PRESERVED',
            total_row_count: rows.length,
            matched_row_count: filtered.length,
            returned_row_count: selected.length,
            requested_max_rows: maxRowsRaw,
            truncated: filtered.length > selected.length,
            truncation_reasons: [
                ...(rowLimitApplied ? ['REQUESTED_ROW_LIMIT'] : []),
                ...(byteLimitApplied ? ['RESPONSE_BYTE_LIMIT'] : []),
            ],
            returned_time_range_jd: selectedTimes.length
                ? { earliest: Math.min(...selectedTimes), latest: Math.max(...selectedTimes) }
                : null,
            columns: rows.length ? Object.keys(rows[0]) : [],
            rows: selected,
            limitation_codes: selectionLimitations,
        };
        effectiveLimitations = selectionLimitations;
    }
    return {
        response: { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify(result) }] },
        sourceIds: [entry.source],
        limitations: effectiveLimitations,
    };
}
export function packetEpochInputs({ args, loaded }) {
    exactKeys(args, ['scientific_question', 'epoch_id', 'include_alert', 'planes']);
    const epochId = typeof args.epoch_id === 'string' && /^epoch_[0-9]{3}$/.test(args.epoch_id)
        ? args.epoch_id : '';
    if (!epochId || !availableEpochIds(loaded).includes(epochId)) {
        throw new ScientificToolError('EPOCH_NOT_AVAILABLE');
    }
    const includeAlert = args.include_alert === undefined ? true : args.include_alert;
    const planeValues = args.planes === undefined ? [] : args.planes;
    if (typeof includeAlert !== 'boolean' || !Array.isArray(planeValues)) {
        throw new ScientificToolError('INVALID_ARGUMENT');
    }
    const planes = [...new Set(planeValues.map(String))];
    if (planes.length > IMAGE_PLANES.length || planes.some((plane) => !IMAGE_PLANES.includes(plane))) {
        throw new ScientificToolError('INVALID_IMAGE_PLANE');
    }
    const alertSource = `observations/${epochId}/alert.json`;
    const alert = loaded.alerts.find((value) => value.source === alertSource);
    if (includeAlert && !alert)
        throw new ScientificToolError('EPOCH_ALERT_UNAVAILABLE');
    return { epochId, includeAlert, planes, alertSource, alert };
}
async function inspectEpoch(options) {
    const { id, args, loaded, baseArtifacts, packetFiles } = options;
    const { epochId, includeAlert, planes, alertSource, alert } = packetEpochInputs(options);
    const sourceIds = [];
    const limitations = [];
    const contentItems = [];
    const images = [];
    if (includeAlert && alert)
        sourceIds.push(alertSource);
    for (const plane of planes) {
        const source = `observations/${epochId}/${plane}.png`;
        if (!loaded.availableFiles.has(source)) {
            limitations.push(`REQUESTED_PLANE_UNAVAILABLE:${plane}`);
            continue;
        }
        const bytes = packetFiles.get(source);
        if (!(bytes instanceof Uint8Array))
            throw new Error('PACKET_IMAGE_BYTES_MISSING');
        const decoded = pngDataUrl(bytes);
        images.push({ source_file: source, sha256: await sha256Hex(bytes), width: decoded.width, height: decoded.height });
        sourceIds.push(source);
        contentItems.push({
            type: 'inputText',
            text: `SCIENTIFIC_TOOL_IMAGE ${id}\nSOURCE_FILE ${source}\nSTATUS UNVERIFIED_VISUAL_OBSERVATION`,
        });
        contentItems.push({ type: 'inputImage', imageUrl: decoded.url });
    }
    const imageChars = contentItems.reduce((sum, item) => sum + (item.type === 'inputImage' ? item.imageUrl.length : 0), 0);
    if (imageChars > MAX_TOOL_IMAGE_CHARS)
        throw new ScientificToolError('IMAGE_RESPONSE_TOO_LARGE');
    const metadata = {
        schema_version: 'live-epoch-tool-result-v3',
        artifact_id: id,
        packet_id: baseArtifacts.evidence.packet_id,
        scientific_question: args.scientific_question,
        epoch_id: epochId,
        alert_source: alert ? alertSource : null,
        alert_sha256: alert ? await sha256Hex(alert.text) : null,
        alert: includeAlert && alert ? JSON.parse(alert.text) : null,
        images,
        limitation_codes: limitations,
        visual_status: images.length ? 'UNVERIFIED' : 'NOT_REQUESTED',
    };
    contentItems.unshift({ type: 'inputText', text: JSON.stringify(metadata) });
    return { response: { success: true, contentItems }, sourceIds, limitations };
}
export async function executePacketScientificTool(options) {
    return options.tool === 'inspect_timeline'
        ? inspectTimeline(options)
        : inspectEpoch(options);
}
