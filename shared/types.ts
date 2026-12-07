import type {
  LiveNodeResult, LivePhase, SsoDisplayOverlay,
} from './live-types.js';
import type {
  CloudActivityResponse,
  CloudCommunityProfileResponse,
  CloudCommunityResultResponse,
  CloudCommunityResponse,
  CloudPublicUser,
  CloudSavedResultsResponse,
  CloudUserResultsResponse,
} from './cloud-api.js';

export type {
  LiveNodeResult, LivePhase, LiveProgressProjection, LiveReportProjection,
  SsoDisplayEpoch, SsoDisplayMarker, SsoDisplayOverlay,
} from './live-types.js';

export type ViewId = 'research' | 'history' | 'settings';
export type ResearchMode = 'live';
export type SessionStatus = 'idle' | 'scheduled' | 'running' | 'stopping' | 'paused' | 'completed' | 'failed';
export type AgentRole = 'live_scientist';
export type AgentSlot = 'scientist' | 'verifier';
export type AgentState = 'waiting' | 'running' | 'completed' | 'failed' | 'skipped';

export type Signal = 'REAL' | 'ARTIFACT' | 'UNCERTAIN';
export type Identity = 'NEW' | 'KNOWN_SOURCE' | 'KNOWN_SOLAR_SYSTEM_OBJECT' | 'UNRESOLVED';
export type Action = 'REJECT' | 'ROUTE_MOVING' | 'WATCH' | 'FOLLOW_UP';
export type AssociationType = 'host_galaxy' | 'coincident_star' | 'known_variable' | 'agn'
  | 'solar_system_object' | 'prior_transient' | 'none' | 'ambiguous';

export interface AssociationAssessment {
  type: AssociationType;
  distance_arcsec: number | null;
  explains_event: boolean | 'unresolved';
  hard_block: boolean;
}

export interface AgentRunState {
  slot: AgentSlot;
  role: AgentRole | 'deterministic_verifier';
  title: string;
  subtitle: string;
  state: AgentState;
  confidence?: number;
  detail?: string;
  runId?: string;
  lineageId?: string;
  model?: string;
  verification?: VerificationReport;
}

export interface CandidateImages {
  scienceEpochs: string[];
  templateEpochs: string[];
  differenceEpochs: string[];
  annotatedDifferenceEpochs: string[];
  badPixelMaskEpochs: string[];
}

export interface CandidateSummary {
  packetId: string;
  mode: ResearchMode;
  counts: {
    positiveDetections: number;
    negativeDetections: number;
    nondetections: number;
    forcedPhotometry: number;
    ndethist: number;
    cutoutEpochs: number;
    distinctNights: number;
  };
  images: CandidateImages;
  ssoDisplayOverlay?: SsoDisplayOverlay;
  integrityVerified: boolean;
  result?: CandidateResult;
}

export interface CandidateResult {
  schema_version: '2.0';
  policy_version: string;
  packet_id: string;
  node_result?: LiveNodeResult;
  signal: Signal;
  identity: Identity;
  action: Action;
  status: 'REJECTED' | 'WATCH' | 'ROUTED_MOVING' | 'READY_FOR_FOLLOW_UP';
  quality: 'valid' | 'artifact_likely' | 'invalid_data' | 'unresolved';
  motion: 'known_sso' | 'moving_supported' | 'stationary_supported' | 'satellite_suspected' | 'unresolved';
  photometric_behavior: 'single_outburst' | 'rising' | 'fading' | 'recurrent' | 'stochastic' | 'periodic' | 'insufficient';
  context: 'stellar' | 'nuclear' | 'off_nuclear_galaxy' | 'hostless' | 'crowded' | 'unresolved';
  association: AssociationAssessment;
  candidate_family: 'supernova_like' | 'nuclear_transient_like' | 'agn_variability_like'
    | 'stellar_transient_like' | 'moving_object' | 'artifact' | 'anomalous' | 'unknown';
  follow_up_priority: 'none' | 'standard' | 'priority';
  tns_readiness: 'not_ready' | 'review_required' | 'ready_for_human_signoff';
  human_signoff_required: boolean;
  human_signoff_present: boolean;
  distinct_lineages: number;
  role_summary: Record<string, {
    reports: number;
    independent_lineages: number;
    supporting_lineages: number;
    required: number;
  }>;
  blockers: string[];
  report_files: Array<string | null>;
  diagnostic_confidences: Array<{ run_id: string | null; role: AgentRole | null; value: number }>;
  reasons: string[];
  missing_evidence: string[];
}

export interface VerificationReport {
  schema_version: '1.0';
  packet_id?: string | null;
  status: 'PASS' | 'FAIL' | 'INDETERMINATE';
  reproduction_pass: boolean;
  inputs: Record<string, unknown>;
  algorithm_versions: Record<string, unknown>;
  checks: Record<string, unknown>;
  computed: Record<string, unknown> & {
    motion?: CandidateResult['motion'];
    association?: AssociationAssessment;
  };
  discrepancies: unknown[];
  warnings: string[];
  hard_blocks: string[];
}

export interface SessionConfig {
  usageSharePercent: number;
  scheduleEnabled: boolean;
  startTime: string;
  endTime: string;
  usageTelemetryUnavailableConsent?: 'run_one_live_candidate';
}

export interface RemoteResearchControlBinding {
  commandId: string;
  revision: number;
}

export interface RunnerControlApplicationState {
  lastAppliedRevision: number;
  commandId?: string;
  outcome?: 'APPLIED' | 'REJECTED';
  safeOutcomeCode?: string | null;
}

export interface ResearchSession {
  id: string;
  status: SessionStatus;
  mode: ResearchMode;
  startedAt?: string;
  endedAt?: string;
  stopReason?: string;
  processedCandidates: number;
  baselineUsagePercent?: number;
  currentUsagePercent?: number;
  consumedUsagePercent: number;
  usageSharePercent: number;
  config?: SessionConfig;
  remoteControl?: RemoteResearchControlBinding;
  pendingCloudClaimId?: string;
  liveProgress?: {
    phase: LivePhase;
    activeTool?: 'inspect_timeline' | 'inspect_epoch' | 'investigate_sso' | 'investigate_multiwavelength';
    lastTool?: 'inspect_timeline' | 'inspect_epoch' | 'investigate_sso' | 'investigate_multiwavelength';
    lastToolFailed?: boolean;
    detail?: string;
    branches?: {
      scientist: 'waiting' | 'running' | 'complete' | 'failed';
      sso: 'waiting' | 'running' | 'verified' | 'unavailable' | 'indeterminate' | 'failed';
    };
  };
  currentCandidate?: CandidateSummary;
  agents: AgentRunState[];
  logs: Array<{ at: string; message: string; level: 'info' | 'success' | 'warning' | 'error' }>;
}

export interface HistoryEntry {
  id: string;
  createdAt: string;
  mode: ResearchMode;
  packetId: string;
  result: CandidateResult;
  publication?: LocalPublicationMetadata;
  reportsPath?: string;
}

export type LocalPublicationReasonCategory =
  | 'validation_rejected'
  | 'validation_invalidated'
  | 'submission_expired'
  | 'cloud_unavailable';

export interface LocalPublicationMetadata {
  submissionId: string;
  reportSha256: string;
  state: 'awaiting_validation' | 'not_published' | 'published';
  reasonCategory?: LocalPublicationReasonCategory;
}

export interface LocalSubmissionStateEvent {
  eventId: string;
  submissionId: string;
  assignmentId: string;
  packetId: string;
  at: string;
  state: 'awaiting_validation' | 'not_published' | 'published';
  reportSha256: string | null;
  reasonCategory?: LocalPublicationReasonCategory;
}

export type HistorySummary = Omit<HistoryEntry, 'reportsPath'>;

export interface LocalNodeProfile {
  name: string;
  handle: string;
  palette: [string, string, string];
}

export interface HistoryDetail {
  entry: HistorySummary;
  candidate: CandidateSummary;
  evidence: {
    result: LiveNodeResult | null;
    reasons: string[];
    missingEvidence: string[];
    quality: CandidateResult['quality'];
    motion: CandidateResult['motion'];
    association: AssociationAssessment;
    tnsReadiness: CandidateResult['tns_readiness'];
    humanSignoffRequired: boolean;
    ssoTerminalState: 'VERIFIED' | 'UNAVAILABLE' | 'INDETERMINATE' | null;
    ssoReasonCodes: string[];
    packetSha256: string | null;
    reportSha256: string | null;
    automaticExternalAction: false;
  };
}

export interface Settings {
  usageSharePercent: number;
  scheduleEnabled: boolean;
  startTime: string;
  endTime: string;
  backgroundRunnerEnabled: boolean;
}

export interface RuntimeStatus {
  desktop: boolean;
  codexInstalled: boolean;
  codexVersion?: string;
  appServerReady: boolean;
  chatgptConnected: boolean;
  planType?: string;
  modelAvailable: boolean;
  exactModel: 'gpt-5.6-luna';
  reasoningEffort: 'max';
  pythonReady: boolean;
  pythonVersion?: string;
  pipelineReady: boolean;
  pipelineSetupMessage?: string;
  cloud: {
    state: 'UNPAIRED' | 'PAIRING' | 'CONNECTED' | 'LEASED' | 'PAUSED';
    origin?: string;
    username?: string;
    sessionId?: string;
    userCode?: string;
    verificationUri?: string;
    pairingExpiresAt?: string;
    leaseExpiresAt?: string;
    assignmentIssuanceEnabled?: boolean;
    minimumSupportedWindowsVersion?: string;
    updateRequired?: boolean;
    error?: string;
  };
  rateLimitUsedPercent?: number;
  rateLimitWindowMins?: number;
  rateLimitResetsAt?: number;
  checking: boolean;
  errors: string[];
}

export interface AppSnapshot {
  settings: Settings;
  runtime: RuntimeStatus;
  session: ResearchSession;
  history: HistorySummary[];
  localSubmissionEvents?: LocalSubmissionStateEvent[];
  profile: LocalNodeProfile | null;
  browserPreview: boolean;
}

export interface DeviceLogin {
  loginId: string;
  verificationUrl: string;
  userCode: string;
}

export interface DesktopCloudResource<T> {
  data: T;
  fetchedAt: string;
  stale: boolean;
}

export interface DesktopCloudCacheEntry<T> {
  data: T;
  fetchedAt: string;
}

export interface DesktopCloudCacheV1 {
  schemaVersion: 'desktop-cloud-cache-v1';
  publicOrigin: string;
  community?: DesktopCloudCacheEntry<CloudCommunityResponse>;
  publicProfiles: Array<{
    username: string;
    resource: DesktopCloudCacheEntry<CloudCommunityProfileResponse | null>;
  }>;
  publicResults?: Array<{
    resultId: string;
    resource: DesktopCloudCacheEntry<CloudCommunityResultResponse | null>;
  }>;
  account?: {
    userId: string;
    sessionId: string;
    user: CloudPublicUser;
    ownResults?: DesktopCloudCacheEntry<CloudUserResultsResponse>;
    savedResults?: DesktopCloudCacheEntry<CloudSavedResultsResponse>;
    activity?: DesktopCloudCacheEntry<CloudActivityResponse>;
  };
}

export type DesktopAccountState =
  | 'guest'
  | 'authorizing'
  | 'active'
  | 'legal_required'
  | 'blocked'
  | 'deleted';

export interface DesktopAccountSnapshot {
  state: DesktopAccountState;
  publicOrigin: string;
  user: CloudPublicUser | null;
}
