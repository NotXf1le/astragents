import type { WebCandidateRepository } from "../db/web-candidate-repository.js";
import type { Env } from "../env.js";
import type { ScientificRepository } from "../db/scientific-repository.js";
import type { ScientificService } from "./scientific-service.js";
import { ApiError } from "../http/errors.js";

// @ts-ignore The portable runner modules are JavaScript by design and are bundled
// into both the Worker and the Windows runner.
import { acquireTrigger } from "../../runner-js/acquisition.mjs";
// @ts-ignore See the note above.
import type { createBabamulClient } from "../../runner-js/babamul-client.mjs";
// @ts-ignore See the note above.
import { PacketSourceRecorder, replayPacketSourceSnapshot } from "../../runner-js/source-snapshot.mjs";
// @ts-ignore See the note above.
import { buildPacket, HISTORY_NORMALIZATION_VERSION } from "../../runner-js/packet.mjs";
// @ts-ignore See the note above.
import { planSsoQueries } from "../../runner-js/sso-acquisition.mjs";
// @ts-ignore See the note above.
import { fetchSkybotRequest } from "../../runner-js/skybot.mjs";
// @ts-ignore See the note above.
import { assembleSsoArtifact, verifySsoZip } from "../../runner-js/sso-artifact.mjs";
// @ts-ignore See the note above.
import { verifyCloudBundle } from "../../runner-js/protocol.mjs";
// @ts-ignore See the note above.
import { parseJsonBytes, sha256Hex, stableJson, utf8 } from "../../runner-js/json.mjs";
// @ts-ignore See the note above.
import { scientificResources, scientificResourceBytes } from "../../runner-js/scientific-resources.generated.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CANDID = /^(?:0|[1-9][0-9]{0,31})$/u;
const MACHINE_CODE = /^[A-Z][A-Z0-9_]{0,127}$/u;
type Bytes = Uint8Array;

function canonicalBytes(value: unknown): Bytes {
  return utf8(`${stableJson(value)}\n`);
}

function nowUtc(): string {
  return new Date().toISOString();
}

function requireRecord(value: unknown, code: string): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(code);
  return value as Record<string, any>;
}

function requireString(value: unknown, pattern: RegExp, code: string): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(code);
  return value;
}

function requireFinite(value: unknown, code: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(code);
  return value;
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function isTransportFailure(error: unknown): boolean {
  if (error instanceof Error && error.message === "BABAMUL_UNAVAILABLE") return false;
  if (isAbort(error)) return true;
  if (error instanceof TypeError) return true;
  const message = error instanceof Error ? error.message : "";
  return /(?:PROVIDER_|SKYBOT_|BABAMUL_|NETWORK|TIMEOUT|FETCH_FAILED|HTTP_5\d\d)/u.test(message);
}

function machineCode(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : "";
  return MACHINE_CODE.test(message) ? message : fallback;
}

function tupleProvider(client: any): any[] {
  return [
    async (survey: string, params: Record<string, unknown>) => {
      if (survey !== "ZTF") throw new Error("BABAMUL_SURVEY_INVALID");
      return client.getAlerts(params);
    },
    async (survey: string, objectId: string) => {
      if (survey !== "ZTF") throw new Error("BABAMUL_SURVEY_INVALID");
      return client.getCrossMatches(objectId);
    },
    async (survey: string, candid: string) => {
      if (survey !== "ZTF") throw new Error("BABAMUL_SURVEY_INVALID");
      return client.getCutouts(candid);
    },
    async (survey: string, objectId: string) => {
      if (survey !== "ZTF") throw new Error("BABAMUL_SURVEY_INVALID");
      return client.getObject(objectId);
    },
    async () => client.getProfile(),
  ];
}

function requireScientificConfig(env: ScientificRunnerConfig): { token: string; baseUrl: string; packetSecret: string; fingerprintKey: string } {
  const token = env.BABAMUL_API_TOKEN ?? "";
  const baseUrl = (env.BABAMUL_API_BASE_URL ?? "https://babamul.caltech.edu/api/babamul").trim().replace(/\/+$/u, "");
  const packetSecret = env.ASTRAGRID_PACKET_SECRET ?? "";
  const fingerprintKey = env.ASTRAGENTS_OBJECT_FINGERPRINT_KEY ?? "";
  if (!token || !packetSecret || packetSecret.length < 32 || !fingerprintKey || fingerprintKey.length < 32) {
    throw new ApiError(503, "SCIENTIFIC_RUNNER_NOT_CONFIGURED", "The private scientific runner is not configured");
  }
  if (!/^https:\/\/(?:babamul\.caltech\.edu|babamul\.umn\.edu)\/api\/babamul$/u.test(baseUrl)) {
    throw new ApiError(503, "SCIENTIFIC_RUNNER_NOT_CONFIGURED", "The private scientific provider endpoint is not configured");
  }
  return { token, baseUrl, packetSecret, fingerprintKey };
}

export interface ScientificRunnerOutcome {
  status: "IDLE" | "REFILL_VERIFIED" | "REFILL_COMPLETED" | "VALIDATION_COMPLETED" | "ROUND_MUTATIONS_PROCESSED";
  validationState?: "ACCEPTED" | "QUEUED" | "REJECTED";
  validationCode?: string;
  packetId?: string;
  objectRoundId?: string;
  sourceObjectId?:string;
  triggerJd?:number;
}

export type ScientificRunnerConfig = Pick<Env, "BABAMUL_API_TOKEN" | "BABAMUL_API_BASE_URL" | "ASTRAGRID_PACKET_SECRET" | "ASTRAGENTS_OBJECT_FINGERPRINT_KEY" | "CURRENT_ANALYSIS_PROTOCOL_VERSION">;
export interface ScientificRunnerPorts {
  candidates: Pick<WebCandidateRepository, "claimWebRefill" | "failWebRefill">;
  history: Pick<ScientificRepository, "recentTriggerCandids">;
  scientific: Pick<ScientificService, "registerBundle"> & { artifacts: Pick<ScientificService["artifacts"], "putBytes"> };
  createProvider: typeof createBabamulClient;
  fetch: typeof globalThis.fetch;
}

export class ScientificRunnerService {
  constructor(private readonly env: ScientificRunnerConfig, private readonly ports: ScientificRunnerPorts) {}

  // Web-only acquisition uses an independent durable job and never creates a Node session.
  // Call only from the trusted scheduler after checking web acquisition configuration.
  async runWebRefill(now = Math.floor(Date.now()/1000),signal?:AbortSignal):Promise<ScientificRunnerOutcome>{
    requireScientificConfig(this.env);
    const repository=this.ports.history;
    const candidates=this.ports.candidates;
    const runnerId="web-refill:"+crypto.randomUUID();
    const job=await candidates.claimWebRefill(runnerId,now,now+900);
    if(!job)return {status:"IDLE"};
    try { return await this.acquireBundle({...job,excludedTriggerCandids:await repository.recentTriggerCandids(job.protocol_version)},now,signal,
      body=>this.ports.scientific.registerBundle(runnerId,body,Math.floor(Date.now()/1000)),
      (id,code)=>candidates.failWebRefill(id,runnerId,code,Math.floor(Date.now()/1000)));
    } catch(error) { await candidates.failWebRefill(job.id,runnerId,"SCIENTIFIC_BUILD_FAILED",Math.floor(Date.now()/1000)); throw error; }
  }

  // Read-only live smoke: acquire and replay the same canonical packet and
  // SkyBoT evidence as the queue, without any artifact write or credit spend.
  async probeWebCandidate(now=Math.floor(Date.now()/1000)):Promise<ScientificRunnerOutcome>{
    requireScientificConfig(this.env);
    const repository=this.ports.history;
    return this.acquireBundle({id:crypto.randomUUID(),excludedTriggerCandids:await repository.recentTriggerCandids(this.env.CURRENT_ANALYSIS_PROTOCOL_VERSION)},now,AbortSignal.timeout(25000),async()=>{throw new Error("PROBE_MUST_NOT_REGISTER")},async()=>{},true);
  }

  // Acquisition and deterministic replay are independent of the assignment transport.
  // Registration remains the responsibility of the caller holding the durable lease.
  private async acquireBundle(jobValue: unknown, now: number, signal: AbortSignal|undefined, register: (body: unknown) => Promise<{packetId:string;objectRoundId:string}>, fail: (jobId:string,code:string)=>Promise<unknown>, dryRun=false): Promise<ScientificRunnerOutcome> {
    const job = requireRecord(jobValue, "REFILL_JOB_INVALID");
    const jobId = requireString(job.id, UUID, "REFILL_JOB_ID_INVALID");
    const config = requireScientificConfig(this.env);
    let cloudWriteStarted = false;
    let stage = "TRIGGER_ACQUISITION";
    const started = Date.now();
    try {
      const protocol = scientificResources.protocolManifest;
      const liveFilter = scientificResources.liveFilter;
      const client = this.ports.createProvider({ token: config.token, baseUrl: config.baseUrl, fetch: this.ports.fetch, signal });
      const acquired = await acquireTrigger(client, {
        excludedTriggerCandids: Array.isArray(job.excludedTriggerCandids) ? job.excludedTriggerCandids : [],
        now: Date.now() / 86400000 + 2440587.5,
        lookbackDays: 7,
        signal,
      });
      const alert = acquired.alert as Record<string, any>;
      const objectId = requireString(alert.objectId, /.+/u, "SOURCE_OBJECT_ID_INVALID");
      const triggerCandid = requireString(String(alert.candid ?? alert.candidate?.candid), CANDID, "TRIGGER_CANDID_INVALID");
      const triggerJd = requireFinite(Number(alert.candidate?.jd), "TRIGGER_JD_INVALID");
      // @ts-ignore The portable runner module is JavaScript by design.
      const fingerprint = await (await import("../../runner-js/object-identity.mjs")).objectFingerprint(
        config.fingerprintKey,
        { source: "BABAMUL", survey: "ZTF", sourceObjectId: objectId },
      );
      const fetchedAt = nowUtc();
      const packetParameters = {
        object_id: objectId,
        snapshot_jd: triggerJd,
        trigger_candid: triggerCandid,
        trigger_jd_tolerance_days: 1e-7,
        max_cutout_epochs: 12,
        history_days: 365,
        include_broker_scores: true,
        decision_started_at_utc: fetchedAt,
        known_history_partial_reasons: [],
        history_normalization: HISTORY_NORMALIZATION_VERSION,
      };
      const recorder = new PacketSourceRecorder({
        providerClient: tupleProvider(client),
        selectedTriggerAlert: alert,
        scanWindows: acquired.scanWindows,
        query: {
          start_jd: acquired.queryStart,
          end_jd: acquired.queryEnd,
          filters: liveFilter.filters,
          post_filters: liveFilter.post_filters ?? {},
          excluded_trigger_candids: Array.isArray(job.excludedTriggerCandids) ? [...job.excludedTriggerCandids].sort() : [],
        },
        fetchedAtUtc: fetchedAt,
      });
      stage = "PACKET_BUILD";
      const packetResult = await buildPacket({
        objectId: packetParameters.object_id,
        snapshotJd: packetParameters.snapshot_jd,
        triggerCandid: packetParameters.trigger_candid,
        triggerJdToleranceDays: packetParameters.trigger_jd_tolerance_days,
        maxCutoutEpochs: packetParameters.max_cutout_epochs,
        historyDays: packetParameters.history_days,
        includeBrokerScores: packetParameters.include_broker_scores,
        decisionStartedAtUtc: packetParameters.decision_started_at_utc,
        knownHistoryPartialReasons: packetParameters.known_history_partial_reasons,
        historyNormalization: packetParameters.history_normalization,
        secret: config.packetSecret,
        providerClient: recorder.providerClient(),
        selectedTriggerAlert: alert,
        scanWindows: acquired.scanWindows,
        signal,
      });
      stage = "SOURCE_SNAPSHOT";
      const snapshot = await recorder.write({
        packetParameters,
        packetId: packetResult.packetId,
        packetContentSha256: packetResult.contentSha256,
        packetManifest: packetResult.manifestBytes,
        packetCounts: packetResult.counts,
      });
      stage = "SOURCE_REPLAY";
      await replayPacketSourceSnapshot(snapshot.zipBytes, { secret: config.packetSecret });
      const packetArchiveSha256 = await sha256Hex(packetResult.zipBytes);
      const packetFiles = packetResult.files as Map<string, Bytes>;
      const index = parseJsonBytes(packetFiles.get("timeline/association_epoch_index.json"), "association epoch index");
      const decisionAttemptId = crypto.randomUUID();
      const binding = {
        schema_version: "live-decision-binding-v2",
        mode: "live",
        packet_id: packetResult.packetId,
        packet_sha256: packetArchiveSha256,
        trigger_candid: triggerCandid,
        trigger_jd: triggerJd,
        object_fingerprint: fingerprint,
        session_id: jobId,
        decision_attempt_id: decisionAttemptId,
        provider_contract_sha256: protocol.sso.provider_contract_sha256,
        matcher_policy_sha256: protocol.sso.matcher_policy_sha256,
        created_at_utc: fetchedAt,
      };
      const bindingBytes = canonicalBytes(binding);
      const plan = planSsoQueries(index, triggerCandid);
      stage = "CATALOG_ACQUISITION";
      const queryStartedAt = nowUtc();
      // @ts-ignore The portable runner module is JavaScript by design.
      const acquisition = await (await import("../../runner-js/sso-acquisition.mjs")).acquireSsoEvidence({
        plan,
        attemptId: decisionAttemptId,
        signal,
        fetch: (request: any, options: any) => fetchSkybotRequest(request, { ...options, fetch: this.ports.fetch }),
      });
      const queryCompletedAt = nowUtc();
      stage = "CATALOG_ASSEMBLY";
      const sso = await assembleSsoArtifact({
        acquisition,
        binding,
        bindingBytes,
        packet: packetResult.packet,
        index,
        basePacketSha256: packetArchiveSha256,
        associationEpochIndexSha256: await sha256Hex(packetFiles.get("timeline/association_epoch_index.json")),
        queryStartedAt,
        queryCompletedAt,
        finalizedAt: queryCompletedAt,
      });
      stage = "CATALOG_REPLAY";
      const ssoVerification = await verifySsoZip(sso.zipBytes, index, triggerCandid, decisionAttemptId, {
        binding,
        packet: packetResult.packet,
        packetFiles,
        basePacketSha256: packetArchiveSha256,
        associationEpochIndexSha256: await sha256Hex(packetFiles.get("timeline/association_epoch_index.json")),
      });
      if (ssoVerification.status !== "PASS") throw new Error("SSO_EVIDENCE_REPLAY_FAILED");
      stage = "PACKET_VERIFICATION";
      // @ts-ignore The portable runner module is JavaScript by design.
      const deterministic = await (await import("../../runner-js/verifier.mjs")).verifySciencePacket(packetFiles, scientificResources.quorum);
      const scientificSummary = {
        schema_version: "cloud-scientific-summary-v2",
        packet_id: packetResult.packetId,
        packet_content_sha256: packetResult.contentSha256,
        deterministic_verification: deterministic,
        sso_verification: ssoVerification,
      };
      if(dryRun)return {status:"REFILL_VERIFIED",packetId:packetResult.packetId,sourceObjectId:objectId,triggerJd};
      const artifacts = new Map<string, any>();
      const put = async (kind: any, bytes: Bytes, mediaType: string) => {
        const row = await this.ports.scientific.artifacts.putBytes({ bytes, kind, mediaType, now });
        artifacts.set(kind, row);
        return row;
      };
      stage = "ARTIFACT_STORAGE";
      cloudWriteStarted = true;
      const snapshotArtifact = await put("SOURCE_SNAPSHOT", snapshot.zipBytes, "application/zip");
      const packetArtifact = await put("PACKET_ARCHIVE", packetResult.zipBytes, "application/zip");
      const packetManifestArtifact = await put("PACKET_MANIFEST", packetResult.manifestBytes, "text/plain");
      const ssoArtifact = await put("SSO_EVIDENCE", sso.zipBytes, "application/zip");
      const summaryArtifact = await put("SSO_SUMMARY", canonicalBytes(scientificSummary), "application/json");
      const protocolArtifact = await put("PROTOCOL_MANIFEST", scientificResourceBytes.protocolManifest, "application/json");
      const receiptId = crypto.randomUUID();
      const receipt = {
        schema_version: "babamul-source-receipt-v1",
        id: receiptId,
        source: "BABAMUL",
        survey: "ZTF",
        source_object_id: objectId,
        object_fingerprint: fingerprint,
        trigger_candid: triggerCandid,
        trigger_jd: triggerJd,
        query_window_start_jd: acquired.queryStart,
        query_window_end_jd: acquired.queryEnd,
        live_filter_version: liveFilter.schema_version,
        live_filter_sha256: protocol.live_filter.sha256,
        snapshot_artifact_sha256: snapshotArtifact.sha256,
        fetched_at_utc: fetchedAt,
      };
      const receiptArtifact = await put("SOURCE_RECEIPT", canonicalBytes(receipt), "application/json");
      stage = "BUNDLE_REGISTRATION";
      const completed = await register({
        protocolVersion: protocol.analysis_protocol_version,
        protocolRelease: {
          manifestSha256: protocolArtifact.sha256,
          pipelinePackageVersion: protocol.pipeline.version,
          requiredModel: protocol.scientist.required_model,
          reasoningEffort: protocol.scientist.reasoning_effort,
        },
        sourceReceipt: {
          id: receiptId,
          sourceObjectId: objectId,
          objectFingerprint: fingerprint,
          triggerCandid,
          triggerJd,
          queryWindowStartJd: acquired.queryStart,
          queryWindowEndJd: acquired.queryEnd,
          liveFilterVersion: liveFilter.schema_version,
          liveFilterSha256: protocol.live_filter.sha256,
          receiptArtifactSha256: receiptArtifact.sha256,
          snapshotArtifactSha256: snapshotArtifact.sha256,
          fetchedAt,
        },
        bundle: {
          objectRoundId: crypto.randomUUID(),
          packetId: packetResult.packetId,
          packetContentSha256: packetResult.contentSha256,
          packetArchiveSha256: packetArtifact.sha256,
          packetManifestSha256: packetManifestArtifact.sha256,
          ssoEvidenceSha256: ssoArtifact.sha256,
          ssoSummarySha256: summaryArtifact.sha256,
        },
        jobId,
      });
      return { status: "REFILL_COMPLETED", packetId: completed.packetId, objectRoundId: completed.objectRoundId };
    } catch (error) {
      const code = machineCode(error, "SCIENTIFIC_BUILD_FAILED");
      console.error("Scientific bundle build failed", {
        jobId,
        code,
        stage,
        elapsedMs:Date.now()-started,
        category:signal?.aborted?"DEADLINE_OR_ABORT":error instanceof TypeError?"TYPE_ERROR":error instanceof SyntaxError?"INVALID_JSON":error instanceof RangeError?"RANGE_ERROR":"OTHER",
        httpStatus: error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : null,
      });
      if (!cloudWriteStarted && !isTransportFailure(error)) {
        try {
          await fail(jobId, ["NO_ELIGIBLE_CANDIDATE", "BABAMUL_UNAVAILABLE"].includes(code) ? code : "SCIENTIFIC_BUILD_FAILED");
        } catch {
          // The lease or control plane may have changed; the original failure remains non-evidence.
        }
      }
      throw error;
    }
  }
}
