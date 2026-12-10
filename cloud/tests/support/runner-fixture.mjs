import { buildPacket } from '../../runner-js/packet.mjs';
import { PacketSourceRecorder, replayPacketSourceSnapshot } from '../../runner-js/source-snapshot.mjs';
import { encodeSanitizedFits } from '../../runner-js/fits-image.mjs';
import { acquireSsoEvidence, planSsoQueries } from '../../runner-js/sso-acquisition.mjs';
import { assembleSsoArtifact, verifySsoZip } from '../../runner-js/sso-artifact.mjs';
import { verifySciencePacket } from '../../runner-js/verifier.mjs';
import { scientificResources, scientificResourceBytes } from '../../runner-js/scientific-resources.generated.mjs';
import { jsonBytes, parseJsonBytes, sha256Hex } from '../../runner-js/json.mjs';

export const FIXTURE_SECRET = 'runner-js-parity-secret-2026-09-14';
export const FIXTURE_OBJECT_ID = 'ZTF_JS_PORT_FIXTURE';
export const FIXTURE_CREATED_AT = '2026-09-14T00:00:00.000Z';
export const FIXTURE_SNAPSHOT_JD = 2460000.5;
export const FIXTURE_PRE_CANDID = '9007199254740992';
export const FIXTURE_TRIGGER_CANDID = '9007199254740993';
export const FIXTURE_FUTURE_CANDID = '9007199254740994';

function candidate(candid, jd, index, ndethist) {
  return {
    candid,
    jd,
    fid: 2,
    band: 'r',
    pid: 1100 + index,
    field: 42,
    rcid: 3,
    magpsf: 19.0 + index * 0.05,
    sigmapsf: 0.1,
    diffmaglim: 20.5,
    isdiffpos: true,
    fwhm: 2.1,
    elong: 1.05,
    nneg: 0,
    nbad: 0,
    mindtoedge: 100.0,
    chipsf: 1.2,
    snr_psf: 10.0,
    distpsnr1: 8.0,
    ssdistnr: -999.0,
    ssnamenr: null,
    drb: 0.99,
    drbversion: 'd6_m9',
    ra: 10.0 + index * 0.00001,
    dec: 20.0 + index * 0.00001,
    ndethist,
  };
}

function alert(objectId, value) {
  return { candid: value.candid, objectId, candidate: value };
}

function photometry(jd, overrides = {}) {
  return {
    jd,
    band: 'r',
    magpsf: null,
    sigmapsf: null,
    diffmaglim: 20.0,
    isdiffpos: null,
    psfFlux: null,
    psfFluxErr: null,
    snr: null,
    ...overrides,
  };
}

function cutout(seed) {
  const pixels = new Float32Array(9 * 9);
  for (let index = 0; index < pixels.length; index += 1) {
    pixels[index] = Math.fround(seed + (index % 9) * 0.01 - Math.floor(index / 9) * 0.02);
  }
  pixels[40] = Number.NaN;
  const make = (plane) => encodeSanitizedFits({ width: 9, height: 9, pixels, header: {} }, {
    epoch: 1,
    plane,
  });
  return {
    cutoutScience: make('science'),
    cutoutTemplate: make('template'),
    cutoutDifference: make('difference'),
  };
}

export function makeRunnerFixture(fixtureObjectId=FIXTURE_OBJECT_ID) {
  const pre = candidate(FIXTURE_PRE_CANDID, FIXTURE_SNAPSHOT_JD - 1.0, 0, 1);
  const trigger = candidate(FIXTURE_TRIGGER_CANDID, FIXTURE_SNAPSHOT_JD, 1, 2);
  const future = candidate(FIXTURE_FUTURE_CANDID, FIXTURE_SNAPSHOT_JD + 1.0, 2, 99);
  const alerts = [pre, trigger, future].map((value) => alert(fixtureObjectId, value));
  const full = {
    candid: future.candid,
    objectId: fixtureObjectId,
    candidate: future,
    prv_candidates: [pre, trigger, future],
    prv_nondetections: [
      photometry(FIXTURE_SNAPSHOT_JD - 2.0),
      photometry(FIXTURE_SNAPSHOT_JD - 2.0),
      photometry(FIXTURE_SNAPSHOT_JD + 2.0),
    ],
    fp_hists: [
      photometry(FIXTURE_SNAPSHOT_JD - 1.5, {
        field: 42, ccdid: 3, qid: 1, pid: 1100, rfid: 7, programid: 1, procstatus: 0, infobitssci: 0,
      }),
      photometry(FIXTURE_SNAPSHOT_JD - 1.5, {
        field: 42, ccdid: 3, qid: 1, pid: 1100, rfid: 7, programid: 1, procstatus: 0, infobitssci: 0,
      }),
      photometry(FIXTURE_SNAPSHOT_JD + 2.0),
    ],
    properties: {
      classification: 'fixture-only-future-state',
      updated_jd: FIXTURE_SNAPSHOT_JD + 1.0,
    },
  };
  const cutouts = new Map([
    [FIXTURE_PRE_CANDID, cutout(1.0)],
    [FIXTURE_TRIGGER_CANDID, cutout(2.0)],
  ]);
  const provider = [
    async (survey, params) => {
      if (survey !== 'ZTF' || params?.object_id !== fixtureObjectId) throw new Error('FIXTURE_ALERT_REQUEST_INVALID');
      return alerts;
    },
    async (survey, objectId) => {
      if (survey !== 'ZTF' || objectId !== fixtureObjectId) throw new Error('FIXTURE_CROSSMATCH_REQUEST_INVALID');
      return { available: false, reason_code: 'FIXTURE_NOT_REQUESTED' };
    },
    async (survey, candid) => {
      if (survey !== 'ZTF') throw new Error('FIXTURE_CUTOUT_SURVEY_INVALID');
      const value = cutouts.get(String(candid));
      if (!value) throw new Error('FIXTURE_CUTOUT_NOT_FOUND');
      return value;
    },
    async (survey, objectId) => {
      if (survey !== 'ZTF' || objectId !== fixtureObjectId) throw new Error('FIXTURE_OBJECT_REQUEST_INVALID');
      return full;
    },
    async () => null,
  ];
  const scanWindows = [{
    start_jd: FIXTURE_SNAPSHOT_JD - 2.0,
    end_jd: FIXTURE_SNAPSHOT_JD + 0.05,
    alerts,
    provider_alert_count: alerts.length,
    capture_scope: 'complete',
  }];
  const packetParameters = {
    object_id: fixtureObjectId,
    snapshot_jd: FIXTURE_SNAPSHOT_JD,
    trigger_candid: FIXTURE_TRIGGER_CANDID,
    trigger_jd_tolerance_days: 1e-7,
    max_cutout_epochs: 2,
    history_days: 365,
    include_broker_scores: true,
    decision_started_at_utc: FIXTURE_CREATED_AT,
    known_history_partial_reasons: [],
  };
  return { full, alerts, cutouts, provider, scanWindows, packetParameters };
}

export function serializableRunnerFixture(fixture = makeRunnerFixture()) {
  return {
    full: fixture.full,
    alerts: fixture.alerts,
    cutouts: Object.fromEntries([...fixture.cutouts].map(([candid, planes]) => [
      candid,
      Object.fromEntries(Object.entries(planes).map(([name, bytes]) => [name, Buffer.from(bytes).toString('base64')])),
    ])),
    packetParameters: fixture.packetParameters,
  };
}

export async function buildRecordedRunnerFixture({ secret = FIXTURE_SECRET,fixtureObjectId=FIXTURE_OBJECT_ID,historyNormalization='ztf-native-history-v1' } = {}) {
  const fixture = makeRunnerFixture(fixtureObjectId);
  const packetParameters={...fixture.packetParameters,...(historyNormalization==='legacy-history-v0'?{}:{history_normalization:historyNormalization})};
  const recorder = new PacketSourceRecorder({
    providerClient: fixture.provider,
    selectedTriggerAlert: fixture.alerts[1],
    scanWindows: fixture.scanWindows,
    query: {
      start_jd: FIXTURE_SNAPSHOT_JD - 2.0,
      end_jd: FIXTURE_SNAPSHOT_JD + 0.05,
      filters: { survey: 'ZTF', object_id: fixtureObjectId },
      post_filters: {},
      excluded_trigger_candids: [],
    },
    fetchedAtUtc: FIXTURE_CREATED_AT,
  });
  const packetResult = await buildPacket({
    objectId: fixture.packetParameters.object_id,
    snapshotJd: fixture.packetParameters.snapshot_jd,
    triggerCandid: fixture.packetParameters.trigger_candid,
    triggerJdToleranceDays: fixture.packetParameters.trigger_jd_tolerance_days,
    maxCutoutEpochs: fixture.packetParameters.max_cutout_epochs,
    historyDays: fixture.packetParameters.history_days,
    includeBrokerScores: fixture.packetParameters.include_broker_scores,
    decisionStartedAtUtc: fixture.packetParameters.decision_started_at_utc,
    knownHistoryPartialReasons: fixture.packetParameters.known_history_partial_reasons,
    secret,
    nativeAstrometryFetch: null,
    providerClient: recorder.providerClient(),
    selectedTriggerAlert: fixture.alerts[1],
    scanWindows: fixture.scanWindows,
    historyNormalization,
  });
  const snapshot = await recorder.write({
    packetParameters,
    packetId: packetResult.packetId,
    packetContentSha256: packetResult.contentSha256,
    packetManifest: packetResult.manifestBytes,
    packetCounts: packetResult.counts,
  });
  const replayResult = await replayPacketSourceSnapshot(snapshot.zipBytes, { secret });
  return { ...fixture, packetParameters,packetResult, snapshot, replayResult, secret };
}

export async function buildRecordedBundleFixture(options={}) {
  const fixture = await buildRecordedRunnerFixture(options);
  const { files, packet, zipBytes, packetId, contentSha256, manifestBytes } = fixture.packetResult;
  const protocol = scientificResources.protocolManifest;
  const objectFingerprint = 'f'.repeat(64);
  const packetHash = await sha256Hex(zipBytes);
  const binding = {
    schema_version: 'live-decision-binding-v2', mode: 'live', packet_id: packetId,
    packet_sha256: packetHash, trigger_candid: FIXTURE_TRIGGER_CANDID,
    trigger_jd: FIXTURE_SNAPSHOT_JD, object_fingerprint: objectFingerprint,
    session_id: '22222222-2222-4222-8222-222222222222',
    decision_attempt_id: '22222222-2222-4222-8222-222222222222',
    provider_contract_sha256: protocol.sso.provider_contract_sha256,
    matcher_policy_sha256: protocol.sso.matcher_policy_sha256, created_at_utc: FIXTURE_CREATED_AT,
  };
  const indexBytes = files.get('timeline/association_epoch_index.json');
  const index = parseJsonBytes(indexBytes, 'association epoch index');
  const plan = planSsoQueries(index, FIXTURE_TRIGGER_CANDID);
  const acquisition = await acquireSsoEvidence({
    plan, attemptId: binding.decision_attempt_id,
    fetch: async () => { throw new Error('Recorded fixture must not access a provider'); },
    pause: async () => {},
  });
  const context = {
    binding, packet, packetFiles: files, basePacketSha256: packetHash,
    associationEpochIndexSha256: await sha256Hex(indexBytes),
  };
  const sso = await assembleSsoArtifact({
    acquisition, ...context, index, bindingBytes: jsonBytes(binding),
    queryStartedAt: FIXTURE_CREATED_AT, queryCompletedAt: FIXTURE_CREATED_AT,
    finalizedAt: FIXTURE_CREATED_AT,
  });
  const ssoVerification = await verifySsoZip(sso.zipBytes, index, FIXTURE_TRIGGER_CANDID,
    binding.decision_attempt_id, context);
  const deterministic = await verifySciencePacket(files, scientificResources.quorum);
  const summary = {
    schema_version: 'cloud-scientific-summary-v2', packet_id: packetId,
    packet_content_sha256: contentSha256, deterministic_verification: deterministic,
    sso_verification: ssoVerification,
  };
  return {
    ...fixture, deterministic, ssoVerification, objectFingerprint,
    artifacts: new Map([
      ['PACKET_ARCHIVE', zipBytes], ['PACKET_MANIFEST', manifestBytes],
      ['SSO_EVIDENCE', sso.zipBytes], ['SSO_SUMMARY', jsonBytes(summary)],
      ['PROTOCOL_MANIFEST', scientificResourceBytes.protocolManifest],
    ]),
  };
}
