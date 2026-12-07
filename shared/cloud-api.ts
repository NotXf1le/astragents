/** Public-safe Cloud ↔ Node API contracts. No Cloud secrets or provider credentials belong here. */

export interface CloudApiError {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export interface CloudServiceInfo {
  service: "astragents-cloud";
  apiVersion: "v1";
  status: "ready" | "not_ready";
  databaseSchemaVersion: number | null;
  identityProvider: "CHATGPT_SITES";
  nodeAuth: "browser_pairing";
  logicalNodePolicy: "one_per_user";
  executorPolicy: "single_active_lease";
  assignmentIssuanceEnabled: boolean;
  minimumSupportedWindowsVersion: string;
  nodePolicy: {
    pairingTtlSeconds: number;
    pairingPollIntervalSeconds: number;
    refreshTokenTtlSeconds: number;
    accessTokenTtlSeconds: number;
    executorLeaseSeconds: number;
    recommendedHeartbeatSeconds: number;
    maximumActiveSessions: number;
  };
}

export interface CloudPublicUser {
  id: string;
  username: string;
  displayName: string;
  palette: [string, string, string];
  status: "ACTIVE" | "BLOCKED" | "DELETED";
  calibrationScore: number;
  completedCount: number;
  consensusContributionCount: number;
  createdAt: string;
}

export type CloudPublicResultLabel =
  | "LIKELY_ARTIFACT"
  | "KNOWN_OBJECT"
  | "WATCH"
  | "FOLLOW_UP_CANDIDATE";

export interface CloudPublicEvidenceImage {
  sourceId: string;
  epochId: string;
  plane: "science" | "template" | "difference" | "difference_annotated";
  sha256: string;
  mediaType: "image/png";
  url: string;
}

export interface CloudPublicEvidence {
  schemaVersion: "cloud-public-evidence-v1";
  triggerCandid: string;
  triggerJd: number;
  images: CloudPublicEvidenceImage[];
}

export interface CloudPublicSummary {
  primaryHypothesis: string;
  nextTest: string | null;
  missingEvidence: string[];
}

export type CloudCommunityState = "COLLECTING" | "COMMUNITY_CONSENSUS" | "UNRESOLVED";

export interface CloudCommunityAnalysis {
  id: string;
  postId: string;
  objectRoundId: string;
  objectLabel: string;
  reportSha256: string;
  result: CloudPublicResultLabel;
  acceptedAt: string;
  author: {
    userId: string;
    username: string;
    displayName: string;
    palette: [string, string, string];
  };
}

export interface CloudCommunityRound {
  id: string;
  objectLabel: string;
  packetId: string;
  triggerCandid: string;
  triggerJd: number;
  acceptedSubmissionCount: number;
  state: "ACTIVE" | "COMMUNITY_CONSENSUS" | "UNRESOLVED" | "INVALIDATED";
  createdAt: string;
  closedAt: string | null;
}

export interface CloudCommunityPost {
  id: string;
  objectFingerprint: string;
  foundingRoundId: string;
  foundingAnalysisInvalidated: boolean;
  currentRoundId: string;
  objectLabel: string;
  packetId: string;
  reportSha256: string;
  result: CloudPublicResultLabel | null;
  acceptedSubmissionCount: number;
  requiredAgreement: 3;
  communityState: CloudCommunityState;
  resultBreakdown: Partial<Record<CloudPublicResultLabel, number>>;
  createdAt: string;
  updatedAt: string;
  author: {
    userId: string;
    username: string;
    displayName: string;
    palette: [string, string, string];
  };
  publicSummary?: CloudPublicSummary;
  evidence?: CloudPublicEvidence;
  analyses?: CloudCommunityAnalysis[];
  rounds?: CloudCommunityRound[];
}

/** Internal desktop code is being migrated in the same release; the wire shape is CloudCommunityPost. */
export type CloudCommunityResult = CloudCommunityPost;

export interface CloudCommunityLeader {
  rank: number;
  userId: string;
  username: string;
  displayName: string;
  palette: [string, string, string];
  completedCount: number;
  consensusContributionCount: number;
  calibrationScore: number;
}

export interface CloudPublicReadWarning {
  resultId: string;
  code: "PUBLIC_RESULT_UNAVAILABLE";
}

export interface CloudCommunityResponse {
  results: CloudCommunityPost[];
  leaderboard: CloudCommunityLeader[];
  warnings?: CloudPublicReadWarning[];
}

export interface CloudUserResultStats {
  completedCount: number;
  consensusContributionCount: number;
  calibrationScore: number;
  rank: number | null;
}

export interface CloudUserResultsResponse {
  results: CloudCommunityAnalysis[];
  stats: CloudUserResultStats;
  warnings?: CloudPublicReadWarning[];
}

export interface CloudCommunityResultResponse {
  result: CloudCommunityPost;
}

export interface CloudCommunityResultRef {
  publicResultId: string;
  objectRoundId: string;
}

export type CloudCommunityBulkResultItem =
  | (CloudCommunityResultRef & {
      status: "OK";
      result: CloudCommunityPost;
    })
  | (CloudCommunityResultRef & {
      status: "UNAVAILABLE" | "TEMPORARILY_UNAVAILABLE";
    });

export interface CloudCommunityBulkResultResponse {
  items: CloudCommunityBulkResultItem[];
}

export interface CloudCommunityProfileResponse {
  user: CloudPublicUser;
  results: CloudCommunityAnalysis[];
  stats: CloudUserResultStats;
  warnings?: CloudPublicReadWarning[];
}

export interface CloudSavedResultsResponse {
  resultIds: string[];
}

export interface CloudSavedResultMutationResponse {
  resultId: string;
  saved: boolean;
}

interface CloudActivityEventBase {
  id: string;
  createdAt: string;
  unread: boolean;
  eventSubtype: "SUBMISSION_INVALIDATED" | "UNAVAILABLE" | null;
  submissionId: string | null;
}

export type CloudActivityEvent =
  | (CloudActivityEventBase & {
      kind: "RESULT_PUBLISHED";
      resultId: string;
      objectLabel: string;
      result: CloudPublicResultLabel;
    })
  | (CloudActivityEventBase & {
      kind: "RESULT_INDEPENDENTLY_SUPPORTED";
      resultId: string;
      objectLabel: string;
      acceptedSubmissionCount: number;
    })
  | (CloudActivityEventBase & {
      kind: "RESULT_STATUS_CHANGED";
      resultId: string;
      objectLabel: string;
      result: CloudPublicResultLabel;
    })
  | (CloudActivityEventBase & {
      kind: "COMPUTER_AUTHORIZED" | "COMPUTER_REVOKED";
      deviceLabel: string;
    });

export interface CloudActivityResponse {
  events: CloudActivityEvent[];
  unreadCount: number;
}

export interface CloudActivityReadRequest {
  throughEventId: string;
}

export interface CloudActivityReadResponse {
  throughEventId: string;
  unreadCount: number;
}

export type CloudWindowsReleaseResponse =
  | { available: false }
  | {
      available: true;
      release: {
        version: string;
        sha256: string;
        byteLength: number;
        downloadUrl: "/download/windows";
        minimumCloudApiVersion: "v1";
        publishGate: "APPROVED";
      };
    };

export interface CloudNodeSession {
  id: string;
  deviceLabel: string;
  platform: string;
  clientVersion: string;
  status: string;
  activeExecutor: boolean;
  createdAt: string;
  lastSeenAt: string;
  refreshExpiresAt: string;
  executorLeaseExpiresAt: string | null;
}

export interface NodePairingCreateRequest {
  deviceLabel: string;
  clientVersion: string;
  platform: "WINDOWS";
}

export interface NodePairingCreateResponse {
  pairingId: string;
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresAt: string;
  pollIntervalSeconds: number;
}

export interface NodePairingPreviewResponse {
  userCode: string;
  deviceLabel: string;
  platform: "WINDOWS";
  clientVersion: string;
  expiresAt: string;
  cancelToken: string;
}

export interface NodePairingApprovalResponse {
  sessionId: string;
  deviceLabel: string;
}

export interface NodePairingCancelRequest {
  deviceCode: string;
}

export type NodePairingCancelResponse =
  | { status: "CANCELLED" }
  | { status: "EXPIRED" };

export type NodePairingPollResponse =
  | { status: "PENDING"; retryAfterSeconds: number }
  | { status: "EXPIRED" }
  | {
      status: "APPROVED";
      refreshToken: string;
      accessToken: string;
      accessTokenExpiresAt: string;
    };

export interface NodeAccessTokenResponse {
  accessToken: string;
  accessTokenExpiresAt: string;
}

export interface NodeAccessTokenRequest {
  refreshToken: string;
  clientVersion?: string;
}

export interface NodeContextResponse {
  user: CloudPublicUser;
  sessionId: string;
  activeExecutor: boolean;
  executorEpoch: number;
  leaseExpiresAt: string | null;
}

export interface NodeExecutorResponse {
  active: boolean;
  executorEpoch: number;
  leaseExpiresAt: string;
  activeSessionId?: string;
}

export interface NodeResearchMutationRequest {
  clientVersion: string;
}

export type NodeExecutorClaimRequest = NodeResearchMutationRequest;
export type NodeAssignmentClaimRequest = NodeResearchMutationRequest;

export interface NodeHeartbeatResponse {
  activeExecutor: boolean;
  executorEpoch: number;
  leaseExpiresAt: string | null;
}

export interface NodeHeartbeatRequest {
  clientVersion: string;
}
export type RunnerSafeState =
  | "SETUP_REQUIRED"
  | "IDLE"
  | "SCHEDULED"
  | "STARTING"
  | "RUNNING"
  | "STOPPING"
  | "PAUSED"
  | "FAILED"
  | "UPDATE_REQUIRED";

export interface RunnerSafeStatus {
  state: RunnerSafeState;
  readiness: {
    codexAuthenticated: boolean;
    codexAvailable: boolean;
    pythonAvailable: boolean;
    pipelineReady: boolean;
  };
  runnerVersion: string;
  clientVersion: string;
  usageSharePercent: number;
  progress: {
    phase: string;
    processedCount: number;
    startedAt: string | null;
    updatedAt: string | null;
  } | null;
  safeErrorCode: string | null;
}

export type RunnerControlKind = "START" | "STOP";
export type RunnerControlState = "PENDING" | "APPLIED" | "REJECTED" | "EXPIRED" | "SUPERSEDED";

export interface RunnerControlCommand {
  commandId: string;
  revision: number;
  kind: RunnerControlKind;
  targetSessionId: string;
  targetExecutorEpoch: number;
  state: RunnerControlState;
  expiresAt: string | null;
  safeOutcomeCode: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface CloudRunnerResponse {
  activeAssignmentId?: string | null;
  activeComputer: {
    sessionId: string;
    deviceLabel: string;
    clientVersion: string;
    executorEpoch: number;
    leaseExpiresAt: string | null;
    lastSeenAt: string;
  } | null;
  availability: "NO_COMPUTER" | "OFFLINE" | "STALE" | "ONLINE" | "UPDATE_REQUIRED";
  status: RunnerSafeStatus | null;
  statusRevision: number;
  statusUpdatedAt: string | null;
  command: RunnerControlCommand | null;
}

export interface BrowserRunnerControlRequest {
  commandId: string;
  kind: RunnerControlKind;
}

/** Private display of the owner's current assignment, never a Feed publication. */
export interface CloudResearchPreview {
  assignmentId: string;
  packetId: string;
  objectId: string;
  epochId: string;
  detections: number;
  nights: number;
  images: Array<{ plane: "science" | "template" | "difference"; dataUrl: string }>;
}

export interface NodeRunnerSyncRequest {
  status: RunnerSafeStatus;
  acknowledgement?: {
    commandId: string;
    revision: number;
    outcome: "APPLIED" | "REJECTED";
    safeOutcomeCode: string | null;
  };
}

export interface NodeRunnerSyncResponse {
  statusRevision: number;
  serverUpdatedAt: string;
  command: RunnerControlCommand | null;
}

export type CloudArtifactKind =
  | "PACKET_ARCHIVE"
  | "PACKET_MANIFEST"
  | "SSO_EVIDENCE"
  | "SSO_SUMMARY"
  | "PROTOCOL_MANIFEST"
  | "SCIENTIST_SESSION"
  | "MULTIWAVELENGTH_EVIDENCE"
  | "CANONICAL_REPORT"
  | "COMPLETION_MARKER";

export interface CloudArtifactDescriptor {
  kind: CloudArtifactKind;
  sha256: string;
  mediaType: string;
  byteLength: number;
}

export interface CloudAssignment {
  id: string;
  objectRoundId: string;
  sourceObjectId: string;
  objectFingerprint: string;
  packetId: string;
  packetContentSha256: string;
  protocolVersion: "cloud-analysis-protocol-v3";
  triggerCandid: string;
  triggerJd: number;
  issuedAt: string;
  expiresAt: string;
  startBy: string;
  startedAt: string | null;
  executionPhase: "PREPARING" | "STARTED";
  bundle: {
    schemaVersion: "cloud-scientific-bundle-v2";
    createdAt: string;
    artifacts: CloudArtifactDescriptor[];
  };
}

export type CloudAssignmentClaimResponse =
  | { status: "ASSIGNED"; claimId: string; assignment: CloudAssignment }
  | { status: "BUNDLE_PENDING"; claimId: string; refillJobId: string; retryAfterSeconds: number }
  | { status: "POOL_BUSY"; claimId: string; retryAfterSeconds: number }
  | { status: "ISSUANCE_PAUSED"; claimId: string }
  | { status: "CLAIM_TERMINAL"; claimId: string; terminalReason: string };

export interface CloudAssignmentStartResponse {
  executionPhase: "STARTED";
  startedAt: string;
  expiresAt: string;
}

export type ScientificArtifactRole = "SCIENTIST_SESSION" | "MULTIWAVELENGTH_EVIDENCE";
export type MultiwavelengthDomain = "X_RAY" | "INFRARED" | "ULTRAVIOLET" | "RADIO";

export interface CloudScientificArtifactDescriptor extends CloudArtifactDescriptor {
  kind: ScientificArtifactRole;
  role: ScientificArtifactRole;
  domain: MultiwavelengthDomain | null;
}

export interface CloudScientistSubmission {
  schemaVersion: "cloud-scientist-submission-v1";
  assignmentId: string;
  idempotencyKey: string;
  packetContentSha256: string;
  protocolVersion: "cloud-analysis-protocol-v3";
  scientistSession: CloudScientificArtifactDescriptor;
  multiwavelengthEvidence: CloudScientificArtifactDescriptor[];
  toolLog: {
    schemaVersion: "cloud-scientist-tool-log-v1";
    events: Array<{ at: string; kind: "PROGRESS" | "WARNING" | "RESULT"; message: string }>;
  };
  node: {
    nodeVersion: string;
    codexVersion: string;
    model: "gpt-5.6-luna";
    reasoningEffort: "max";
  };
}

export interface CloudSubmissionStatus {
  id: string;
  assignmentId: string;
  validationState: "PENDING" | "ACCEPTED" | "REJECTED" | "INVALIDATED";
  validationCode: string | null;
  canonicalReportSha256: string | null;
  completionMarkerSha256: string | null;
  submittedAt: string;
  validatedAt: string | null;
  artifacts?: CloudArtifactDescriptor[];
  idempotencyKey?: string;
}
