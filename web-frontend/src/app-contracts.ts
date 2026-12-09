import type {
  CloudActivityResponse,
  CloudCommunityResultRef,
  CloudPublicEvidence,
  CloudPublicSummary,
  CloudSavedResultMutationResponse,
  CloudSavedResultsResponse,
} from '../../shared/cloud-api';
import type { PublicResultLabel, TaskViewState } from './lib/renderer-projections';
import type { WebResearchPort } from './WebResearchWorkspace';

export type TaskStatus = TaskViewState;

export type PrimaryView = 'feed' | 'profile' | 'ranking';

export type AppView = PrimaryView | 'research' | 'activity' | 'saved' | 'candidate' | 'public-profile';

export type GuestView = 'feed' | 'ranking' | 'candidate' | 'public-profile';

export type ResultStatus = PublicResultLabel | 'UNRESOLVED';

export type ProfileIdentity = {
  name: string;
  handle: string;
  palette: string[];
  avatarSeed?: string;
};

export type Result = {
  id: number;
  image: string;
  object: string;
  status: ResultStatus;
  date: string;
  summary: string;
  supported: number | null;
  historyId?: string;
  publicResultId?: string;
  submissionId?: string;
  analysisId?: string;
  roundId?: string;
  reportSha256?: string;
  communityDetailsUnavailable?: boolean;
  publicationState?: 'awaiting_validation' | 'not_published' | 'published';
  publicationReason?: 'validation_rejected' | 'validation_invalidated' | 'submission_expired' | 'cloud_unavailable';
};

type ObservationFrame = {
  src: string;
  label: string;
  signalDx?: number;
  signalDy?: number;
};

export type FeedPost = Result & {
  author: string;
  name: string;
  palette: string[];
  caption: string;
  minutesAgo: number;
  verified?: number;
  resultBreakdown?: Partial<Record<ResultStatus, number>>;
  resultState?: 'COLLECTING' | 'COMMUNITY CONSENSUS' | 'UNRESOLVED';
  analysesNeeded?: number;
  packetId?: string;
  currentRoundId?: string;
  selectedAnalysisId?: string;
  foundingAnalysisInvalidated?: boolean;
  publicSummary?: CloudPublicSummary;
  series?: ObservationFrame[];
  publicEvidence?: CloudPublicEvidence & { reportSha256: string };
  freshness?: CommunityDataFreshness;
  analyses?: Array<{
    id: string;
    objectRoundId: string;
    result: ResultStatus;
    acceptedAt: string;
    author: ProfileIdentity;
  }>;
  rounds?: Array<{
    id: string;
    packetId: string;
    triggerCandid: string;
    triggerJd: number;
    acceptedSubmissionCount: number;
    state: 'ACTIVE' | 'COMMUNITY_CONSENSUS' | 'UNRESOLVED' | 'INVALIDATED';
    createdAt: string;
    closedAt: string | null;
  }>;
};

export type SavedResultKey = string | number;

type Leader = {
  rank: number;
  handle: string;
  name: string;
  palette: string[];
  avatarSeed?: string;
  score: number;
  results: number;
  supported: number;
};

export type ActivityItem = {
  id: string | number;
  kind: 'support' | 'status' | 'external';
  title: string;
  detail: string;
  time: string;
  candidate?: FeedPost;
  unread?: boolean;
};

export type ToastMessage = {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  tone?: 'status' | 'error';
};

export type AppAuthStep = 'public' | 'signin' | 'profile';

export type BrowserProfile = { name: string; handle: string; palette: [string, string, string]; avatarSeed?: string };
export interface BrowserProfileSnapshot { profile: BrowserProfile | null }

export interface ProfileSaveResult {
  snapshot: BrowserProfileSnapshot;
  recoveryCode?: string;
}

export interface AppProfileDraft {
  name: string;
  handle: string;
  palette: [string, string, string];
}

export interface AppLegalConsent {
  termsVersion: string;
  privacyVersion: string;
}

export interface CloudAccountActions {
  rotateRecoveryCode: () => Promise<string>;
  deleteAccount: (confirmation: string) => Promise<void>;
  logout: () => Promise<void>;
}

export interface AccountPort {
  management: 'inline' | 'external';
  actions?: CloudAccountActions;
}

export interface CommunityDataFreshness {
  stale: boolean;
  fetchedAt: string;
}

export interface CommunityResource<T> {
  data: T;
  stale: boolean;
  fetchedAt: string;
}

export interface CommunityPort {
  source: 'cloud';
  loadCommunityContent?: (scope?: { includePersonal: boolean }) => Promise<CommunityContent>;
  loadPublicProfile?: (username: string) => Promise<PublicProfileSnapshot | null>;
  loadSavedResults?: () => Promise<CommunityResource<CloudSavedResultsResponse>>;
  loadResultsByIds?: (resultIds: string[], roundId?: string) => Promise<FeedPost[]>;
  loadResultsByRefs?: (
    refs: CloudCommunityResultRef[],
    signal?: AbortSignal,
  ) => Promise<FeedPost[]>;
  setResultSaved?: (resultId: string, saved: boolean) => Promise<CloudSavedResultMutationResponse>;
  loadActivity?: () => Promise<CommunityResource<CloudActivityResponse>>;
  markActivityRead?: (throughEventId: string) => Promise<void>;
}

export interface NavigationPort {
  kind: 'browser-history' | 'hash-history';
}

export interface AstragentsHost {
  publicOrigin: string;
  account: AccountPort;
  community: CommunityPort;
  navigation: NavigationPort;
  webResearch?: WebResearchPort;
  researchOwnerScope?:string|undefined;
}

export type AppAccessGate =
  | { kind: 'BLOCKED' }
  | { kind: 'DELETED' }
  | { kind: 'IDENTITY_REVOKED' }
  | ({ kind: 'LEGAL_ACCEPTANCE_REQUIRED' } & AppLegalConsent);

export interface AppProps {
  host: AstragentsHost;
  initialAuthStep?: AppAuthStep;
  initialSnapshot?: BrowserProfileSnapshot;
  initialProfileDraft?: AppProfileDraft;
  registrationLegalConsent?: AppLegalConsent;
  initialAccessGate?: AppAccessGate;
  initialFatalError?: string;
  acceptCurrentLegal?: () => Promise<void>;
  recoverAccount?: (recoveryCode: string) => Promise<ProfileSaveResult>;
  onAuthenticate?: (intent:"login"|"signup") => void;
  accountIntentNotice?: "existing"|"missing";
  onResolveIntent?: (choice:"login"|"signup")=>void;
  linkExistingNative?: ()=>Promise<void>;
  managedAuth?: { google?: (intent:"login"|"signup") => Promise<void>; email?: (email: string,intent:"login"|"signup") => Promise<void>; verifyEmail?: (email:string,code:string)=>Promise<void>; pendingEmail?: {email:string;intent:"login"|"signup";expiresAt:number;resendAt:number}; cancelEmail?:()=>void };
  saveProfile?: (profile: BrowserProfile) => Promise<ProfileSaveResult>;
  communityContent?: CommunityContent;
}

export interface CommunityContent {
  feed: FeedPost[];
  ownResults: FeedPost[];
  leaderboard: Leader[];
  activities: ActivityItem[];
  currentUser?: {
    completedCount: number;
    consensusContributionCount: number;
    calibrationScore: number;
    rank: number | null;
  };
  availabilityIssues?: Array<
    | 'PUBLIC_RESULTS_UNAVAILABLE'
    | 'PERSONAL_RESULTS_UNAVAILABLE'
    | 'SOME_PUBLIC_RESULTS_UNAVAILABLE'
    | 'SOME_PERSONAL_RESULTS_UNAVAILABLE'
  >;
  freshness?: {
    public?: CommunityDataFreshness;
    personal?: CommunityDataFreshness;
  };
}

export interface PublicProfileSnapshot {
  identity: ProfileIdentity;
  stats: {
    rank?: number | null;
    completedCount: number;
    consensusContributionCount: number;
    calibrationScore: number;
  };
  results?: FeedPost[];
  freshness?: CommunityDataFreshness;
}
