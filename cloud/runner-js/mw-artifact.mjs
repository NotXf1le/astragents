import {
  buildMwModelPayload,
  normalizeAllwise,
  normalizeMastGalex,
  normalizeSwiftLsxps,
  normalizeVlass,
  summarizeMw,
  validateMwRequest,
} from "./multiwavelength.mjs";
import { mwProviderRequest } from "./mw-acquisition.mjs";
import {
  selectVlassObservations,
  vlassCutoutRedirectAllowed,
  vlassDataRequestValue,
  vlassDatalinkRequestValue,
  vlassEpochKey,
  vlassSiaRedirectAllowed,
  vlassSiaRequestValue,
  vlassSodaDescriptor,
  vlassSodaRequestValue,
  vlassSodaSubset,
} from "./vlass.mjs";
import { readBoundedZip, writeStoredZip } from "./zip.mjs";

const encoder = new TextEncoder(),
  decoder = new TextDecoder("utf-8", { fatal: true }),
  hash = async (bytes) =>
    Array.from(
      new Uint8Array(
        await globalThis.crypto.subtle.digest("SHA-256", bytes),
      ),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])]),
        )
      : value;
const same = (left, right) =>
  JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
const json = (value) => encoder.encode(JSON.stringify(value, null, 2) + "\n");
const safePath = (path) => {
  if (
    typeof path !== "string" ||
    !path ||
    path.includes("\\") ||
    path.startsWith("/") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("MW_ARTIFACT_PATH_INVALID");
  return path;
};
const providerPlan = {
  X_RAY: ["SWIFT_LSXPS", "swift_lsxps"],
  INFRARED: ["IRSA_ALLWISE", "irsa_tap"],
  ULTRAVIOLET: ["MAST_CAOM", "mast_caom"],
  RADIO: ["RADIO_LOCAL_RMS", "radio"],
};
const orderedPaths = (files) =>
  [...files.keys()].sort((a, b) => a.localeCompare(b));
function readJson(files, path) {
  const bytes = files.get(path);
  if (!bytes) throw new Error(`MW_REPLAY_MISSING:${path}`);
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    throw new Error(`MW_REPLAY_JSON_INVALID:${path}`);
  }
}
function canonicalRecords(records) {
  const byId = new Map();
  for (const record of records) {
    if (typeof record.record_id !== "string" || !record.record_id)
      throw new Error("MW_RECORD_ID_INVALID");
    if (byId.has(record.record_id) && !same(byId.get(record.record_id), record))
      throw new Error("MW_RECORD_ID_CONFLICT");
    byId.set(record.record_id, record);
  }
  return [...byId.values()].sort(
    (a, b) =>
      a.domain.localeCompare(b.domain) ||
      a.facility.localeCompare(b.facility) ||
      (a.observation.mid_mjd === null
        ? 1
        : b.observation.mid_mjd === null
          ? -1
          : a.observation.mid_mjd - b.observation.mid_mjd) ||
      a.record_id.localeCompare(b.record_id),
  );
}
function stateFor(providerId, records, limitations) {
  if (
    providerId === "RADIO_LOCAL_RMS" &&
    (!records.length ||
      records.every((record) => record.measurement?.state === "COVERAGE_ONLY"))
  )
    return "INDETERMINATE";
  if (records.length) return limitations.length ? "PARTIAL" : "COMPLETE";
  return limitations.length ? "INDETERMINATE" : "COMPLETE";
}
async function normalizeEntry(entry, body, target, request, config) {
  const common = {
    triggerMjd: target.trigger_mjd,
    request,
    queryStartedAtUtc: entry.started_at_utc,
    retrievedAtUtc: entry.completed_at_utc,
    rawArtifactId: entry.body_file,
    rawSha256: entry.body_sha256,
  };
  if (entry.provider_id === "SWIFT_LSXPS") {
    if (entry.content_type !== "application/json")
      throw new Error("MW_CONTENT_TYPE_INVALID");
    return await normalizeSwiftLsxps(body, common);
  }
  if (entry.provider_id === "IRSA_ALLWISE") {
    if (entry.content_type !== "text/csv")
      throw new Error("MW_CONTENT_TYPE_INVALID");
    const p = config.providers.irsa_tap;
    return await normalizeAllwise(body, {
      ...common,
      targetRa: target.ra_deg,
      targetDec: target.dec_deg,
      searchRadiusArcsec: Number(p.allwise_local_density_radius_arcsec),
      matchRadiusArcsec: Number(p.allwise_match_radius_arcsec),
      maxRecords: Number(p.maximum_rows),
      releaseMjd: Number(p.allwise_release_mjd),
    });
  }
  if (entry.provider_id === "MAST_CAOM") {
    if (entry.content_type !== "application/json")
      throw new Error("MW_CONTENT_TYPE_INVALID");
    return await normalizeMastGalex(body, {
      ...common,
      fallbackReleaseMjd: config.providers.mast_caom.galex_fallback_release_mjd,
    });
  }
  throw new Error("MW_PROVIDER_NOT_PORTED");
}
async function normalizeEntries(providerId, entries, files, target, request, config) {
  if (providerId !== "RADIO_LOCAL_RMS") {
    if (entries.length !== 1) throw new Error("MW_REPLAY_RESPONSE_COUNT_INVALID");
    return normalizeEntry(entries[0], files.get(entries[0].body_file), target, request, config);
  }
  const query = entries.find((entry) => entry.request_id === "vlass_sia_query");
  const result = entries.find((entry) => entry.request_id === "vlass_sia_result");
  if (!query || !result) throw new Error("MW_VLASS_DISCOVERY_INCOMPLETE");
  const [observations, discoveryLimitations] = selectVlassObservations(
    files.get(result.body_file),
    {
      targetRa: target.ra_deg,
      targetDec: target.dec_deg,
      triggerMjd: target.trigger_mjd,
      queryStartedAtUtc: query.started_at_utc,
      config,
    },
  );
  return normalizeVlass({
    observations,
    entries,
    bodies: Object.fromEntries(entries.map((entry) => [entry.body_file, files.get(entry.body_file)])),
    targetRa: target.ra_deg,
    targetDec: target.dec_deg,
    triggerMjd: target.trigger_mjd,
    request,
    config,
    discoveryLimitations,
  });
}
async function validateRadioEntries(entries, files, target, config) {
  const byId = new Map(entries.map((entry) => [entry.request_id, entry]));
  if (byId.size !== entries.length) throw new Error("MW_VLASS_REQUEST_DUPLICATED");
  const query = byId.get("vlass_sia_query"), result = byId.get("vlass_sia_result"), expectedSia = vlassSiaRequestValue({ raDeg: target.ra_deg, decDeg: target.dec_deg, config });
  if (!query || !result || !same(query.request, expectedSia) || !same(result.request, expectedSia) || query.status_code !== 303 || !vlassSiaRedirectAllowed(query.response_headers?.location, config) || result.status_code !== 200 || result.content_type !== "application/x-votable+xml") throw new Error("MW_VLASS_DISCOVERY_PROVENANCE_INVALID");
  const [observations] = selectVlassObservations(files.get(result.body_file), { targetRa: target.ra_deg, targetDec: target.dec_deg, triggerMjd: target.trigger_mjd, queryStartedAtUtc: query.started_at_utc, config }), allowed = new Set(["vlass_sia_query", "vlass_sia_result"]);
  for (const observation of observations) {
    const key = await vlassEpochKey(observation.publisher_id), datalinkId = `vlass_datalink_${key}`, sodaId = `vlass_soda_${key}`, dataId = `vlass_data_${key}`, cutoutId = `vlass_cutout_${key}`;
    for (const id of [datalinkId, sodaId, dataId, cutoutId]) allowed.add(id);
    const datalink = byId.get(datalinkId); if (!datalink) continue;
    if (datalink.status_code !== 200 || datalink.content_type !== "application/x-votable+xml" || !same(datalink.request, vlassDatalinkRequestValue({ publisherId: observation.publisher_id, config }))) throw new Error("MW_VLASS_DATALINK_PROVENANCE_INVALID");
    const descriptor = vlassSodaDescriptor(files.get(datalink.body_file), { observationId: observation.observation_id, config }), soda = byId.get(sodaId); if (!soda) continue;
    if (soda.status_code !== 303 || !same(soda.request, vlassSodaRequestValue({ datasetId: descriptor.dataset_id, raDeg: target.ra_deg, decDeg: target.dec_deg, config })) || !vlassCutoutRedirectAllowed(soda.response_headers?.location, descriptor.dataset_id, config)) throw new Error("MW_VLASS_SODA_PROVENANCE_INVALID");
    const subset = vlassSodaSubset(soda.response_headers.location, descriptor.dataset_id, config), expectedData = vlassDataRequestValue({ datasetId: descriptor.dataset_id, subset, config }), data = byId.get(dataId); if (!data) continue;
    const headers = data.response_headers;
    if (data.status_code !== 303 || !same(data.request, expectedData) || !headers || headers.redirect_host !== config.providers.radio.storage_redirect_host || headers.dataset_id !== descriptor.dataset_id || headers.subset !== subset || !/^[a-f0-9]{64}$/.test(headers.location_sha256 ?? "")) throw new Error("MW_VLASS_STORAGE_PROVENANCE_INVALID");
    const cutout = byId.get(cutoutId); if (!cutout) continue;
    if (cutout.status_code !== 200 || cutout.content_type !== "application/fits" || !same(cutout.request, expectedData) || Object.keys(cutout.response_headers ?? {}).length) throw new Error("MW_VLASS_CUTOUT_PROVENANCE_INVALID");
  }
  if (entries.some((entry) => !allowed.has(entry.request_id))) throw new Error("MW_VLASS_REQUEST_UNEXPECTED");
}
async function verifyChecksums(files) {
  const sums = files.get("SHA256SUMS");
  if (!sums) throw new Error("MW_CHECKSUMS_MISSING");
  const declared = new Map();
  for (const line of decoder.decode(sums).split("\n").filter(Boolean)) {
    if (
      line.slice(64, 66) !== "  " ||
      !/^[a-f0-9]{64}$/.test(line.slice(0, 64))
    )
      throw new Error("MW_CHECKSUMS_INVALID");
    const path = safePath(line.slice(66));
    if (declared.has(path)) throw new Error("MW_CHECKSUMS_INVALID");
    declared.set(path, line.slice(0, 64));
  }
  const actual = [...files.keys()].filter((path) => path !== "SHA256SUMS");
  if (declared.size !== actual.length) throw new Error("MW_CHECKSUM_MISMATCH");
  for (const path of actual)
    if (!declared.has(path) || (await hash(files.get(path))) !== declared.get(path))
      throw new Error("MW_CHECKSUM_MISMATCH");
}

export async function assembleMwArtifact({
  packet,
  binding,
  bindingBytes,
  target,
  request,
  config,
  acquisitions,
  queryStartedAt,
  queryCompletedAt,
}) {
  validateMwRequest(
    request.domains,
    request.window_before_days,
    request.window_after_days,
  );
  if (
    packet.packet_id !== binding.packet_id ||
    (await hash(bindingBytes) !== binding.decision_binding_sha256 &&
      binding.decision_binding_sha256 !== undefined)
  )
    throw new Error("MW_BINDING_MISMATCH");
  const files = new Map(),
    entries = [],
    providers = [],
    records = [];
  for (const acquisition of acquisitions) {
    for (const [path, bytes] of acquisition.files)
      files.set(safePath(path), bytes);
    const acquiredEntries = acquisition.entries ?? (acquisition.entry ? [acquisition.entry] : []);
    if (acquiredEntries.length) {
      entries.push(...acquiredEntries);
      const providerId = acquiredEntries[0].provider_id;
      if (acquiredEntries.some((entry) => entry.provider_id !== providerId))
        throw new Error("MW_ACQUISITION_PROVIDER_MIXED");
      const [normalized, limitations] = await normalizeEntries(
        providerId,
        acquiredEntries,
        files,
        target,
        request,
        config,
      );
      records.push(...normalized);
      providers.push({
        provider_id: providerId,
        domain:
          providerPlan[request.domains[0]][0] === providerId
            ? request.domains[0]
            : null,
        state: stateFor(providerId, normalized, limitations),
        request_count: acquiredEntries.length,
        response_artifacts: acquiredEntries.map((entry) => entry.body_file).sort(),
        error_codes: [],
        limitation_codes: limitations,
      });
    } else providers.push(acquisition.providerState);
  }
  const normalizedRecords = canonicalRecords(records),
    summary = summarizeMw(normalizedRecords, providers, request.domains),
    configBytes = json(config),
    investigation = {
      schema_version: "multiwavelength-investigation-v3",
      normalizer_version: "multiwavelength-normalizer-v3",
      packet_id: packet.packet_id,
      decision_attempt_id: binding.decision_attempt_id,
      decision_binding_sha256: await hash(bindingBytes),
      configuration_sha256: await hash(configBytes),
      request,
      target,
      knowledge_boundary: {
        mode: "LIVE_CURRENT",
        base_packet_cutoff_jd: target.trigger_jd,
        decision_attempt_created_at_utc: binding.created_at_utc,
        tool_query_started_at_utc: queryStartedAt,
        tool_query_completed_at_utc: queryCompletedAt,
        rule: "BASE_PACKET_OBSERVATION_RELEASE_QUERY_AND_RETRIEVAL_TIMES_ARE_DISTINCT",
      },
      providers,
      records: normalizedRecords,
      summary,
    };
  const registry = {
    schema_version: "multiwavelength-provider-registry-v2",
    responses: entries.sort((a, b) => a.request_id.localeCompare(b.request_id)),
    provider_states: providers,
  };
  files.set("configuration.json", configBytes);
  files.set("investigation.json", json(investigation));
  files.set("provider_registry.json", json(registry));
  let sums = "";
  for (const path of orderedPaths(files))
    sums += `${await hash(files.get(path))}  ${path}\n`;
  files.set("SHA256SUMS", encoder.encode(sums));
  const zipBytes = writeStoredZip(files);
  return {
    files,
    zipBytes,
    artifactSha256: await hash(zipBytes),
    investigation,
    modelPayload: buildMwModelPayload(investigation),
  };
}

export async function replayMwArtifact(
  zipBytes,
  { packet, binding, bindingBytes, target, trustedConfig },
) {
  const files = await readBoundedZip(zipBytes, {
    maxEntries: Number(trustedConfig.artifact.maximum_entries),
    maxBytes: Number(trustedConfig.artifact.maximum_uncompressed_bytes),
  });
  await verifyChecksums(files);
  const investigation = readJson(files, "investigation.json"),
    registry = readJson(files, "provider_registry.json"),
    embeddedConfig = readJson(files, "configuration.json");
  if (
    !same(embeddedConfig, trustedConfig) ||
    investigation.packet_id !== packet.packet_id ||
    investigation.decision_attempt_id !== binding.decision_attempt_id ||
    investigation.decision_binding_sha256 !== (await hash(bindingBytes)) ||
    investigation.configuration_sha256 !==
      (await hash(files.get("configuration.json"))) ||
    !same(investigation.target, target) ||
    registry.schema_version !== "multiwavelength-provider-registry-v2" ||
    !same(registry.provider_states, investigation.providers)
  )
    throw new Error("MW_REPLAY_BINDING_INVALID");
  const request = validateMwRequest(
      investigation.request.domains,
      investigation.request.window_before_days,
      investigation.request.window_after_days,
    ),
    times = [
      binding.created_at_utc,
      investigation.knowledge_boundary.tool_query_started_at_utc,
      investigation.knowledge_boundary.tool_query_completed_at_utc,
    ].map(Date.parse);
  if (
    investigation.knowledge_boundary.mode !== "LIVE_CURRENT" ||
    investigation.knowledge_boundary.decision_attempt_created_at_utc !==
      binding.created_at_utc ||
    investigation.knowledge_boundary.rule !==
      "BASE_PACKET_OBSERVATION_RELEASE_QUERY_AND_RETRIEVAL_TIMES_ARE_DISTINCT" ||
    Math.abs(
      investigation.knowledge_boundary.base_packet_cutoff_jd -
        target.trigger_jd,
    ) > 1e-9 ||
    times.some((value) => !Number.isFinite(value)) ||
    times[0] > times[1] ||
    times[1] > times[2]
  )
    throw new Error("MW_REPLAY_KNOWLEDGE_INVALID");
  const records = [],
    derived = [];
  for (const declared of registry.provider_states) {
    const entries = registry.responses.filter(
      (entry) => entry.provider_id === declared.provider_id,
    );
    if (!entries.length) {
      if (
        declared.state !== "UNAVAILABLE" &&
        declared.state !== "NOT_CONFIGURED"
      )
        throw new Error("MW_REPLAY_PROVIDER_STATE_INVALID");
      derived.push(declared);
      continue;
    }
    for (const entry of entries) {
      const metadata = readJson(files, entry.metadata_file),
        expected = { ...entry };
      delete expected.metadata_file;
      if (
        !same(metadata, expected) ||
        (await hash(files.get(entry.body_file))) !== entry.body_sha256 ||
        ![200, 201, 202, 204, 303].includes(entry.status_code) ||
        entry.attempt_count < 1
      )
        throw new Error("MW_REPLAY_RESPONSE_INVALID");
      if (entry.provider_id !== "RADIO_LOCAL_RMS") {
        if (entry.response_headers && Object.keys(entry.response_headers).length)
          throw new Error("MW_REPLAY_RESPONSE_INVALID");
        const expectedRequest = mwProviderRequest(entry.provider_id, {
          target,
          config: trustedConfig,
          cachebreaker:
            entry.provider_id === "MAST_CAOM"
              ? JSON.parse(entry.request.form.request).cachebreaker
              : undefined,
        });
        if (!same(entry.request, expectedRequest))
          throw new Error("MW_REPLAY_REQUEST_INVALID");
      }
    }
    const providerId = entries[0].provider_id;
    if (providerId === "RADIO_LOCAL_RMS")
      await validateRadioEntries(entries, files, target, trustedConfig);
    const [normalized, limitations] = await normalizeEntries(
      providerId,
      entries,
      files,
      target,
      request,
      trustedConfig,
    );
    records.push(...normalized);
    derived.push({
      provider_id: providerId,
      domain: declared.domain,
      state: stateFor(providerId, normalized, limitations),
      request_count: entries.length,
      response_artifacts: entries.map((entry) => entry.body_file).sort(),
      error_codes: [],
      limitation_codes: limitations,
    });
  }
  const normalizedRecords = canonicalRecords(records),
    summary = summarizeMw(normalizedRecords, derived, request.domains);
  if (
    !same(derived, investigation.providers) ||
    !same(normalizedRecords, investigation.records) ||
    !same(summary, investigation.summary)
  )
    throw new Error("MW_REPLAY_DERIVATION_MISMATCH");
  return {
    status: "PASS",
    investigation,
    modelPayload: buildMwModelPayload(investigation),
    artifactSha256: await hash(zipBytes),
  };
}
