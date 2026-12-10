import type { AppAccessGate, AppAuthStep, AppLegalConsent, AppProfileDraft, BrowserProfileSnapshot, CommunityContent } from '../../web-frontend/src/app-contracts';
import { accessGate, legalConsent, parseAuthContext } from './cloud-account-contract';
import type { CloudAuthContext } from './cloud-account-contract';
import { readJsonResponse } from './cloud-response';
import { clearAuthIntent, managedFetch, prepareManagedAuth, readAuthIntent } from './managed-auth';
import { CloudAccountClient, cloudSnapshot } from './cloud-account-client';
import { CloudCommunityClient } from './cloud-community-client';
import { CloudResearchClient } from './cloud-research-client';
export { mergeCommunityContent } from '../../web-frontend/src/lib/community-content';

export interface CloudFrontendBootstrap {
  api: CloudFrontendApi;
  initialAuthStep: AppAuthStep;
  initialSnapshot: BrowserProfileSnapshot;
  initialProfileDraft?: AppProfileDraft;
  registrationLegalConsent?: AppLegalConsent;
  initialAccessGate?: AppAccessGate;
  signInPath: string;
  communityContent: CommunityContent;
  managedAuth: Awaited<ReturnType<typeof prepareManagedAuth>>;
  accountIntentNotice?: "existing" | "missing";
}

// Same choices as the profile settings picker; a new account starts with a random one.
const PROFILE_PALETTES: Array<[string, string, string]> = [
  ['#f5df52', '#f3a623', '#84cbb7'],
  ['#ff765c', '#7148db', '#ffd85f'],
  ['#59c8b4', '#f6d44f', '#1c746b'],
  ['#c5a8ff', '#5b63d8', '#ff8768'],
  ['#f1a1b4', '#ef6f56', '#243043'],
  ['#91d4c8', '#b7e26b', '#f4dd74'],
];
function randomProfilePalette(): [string, string, string] {
  const index = crypto.getRandomValues(new Uint32Array(1))[0]! % PROFILE_PALETTES.length;
  return [...PROFILE_PALETTES[index]!];
}

export async function bootstrapCloudFrontend(): Promise<CloudFrontendBootstrap> {
  const managedAuth = await prepareManagedAuth();
  const response = await managedFetch('/api/v1/auth/context', {
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  const context = parseAuthContext(await readJsonResponse(response));
  const intent = readAuthIntent();
  const accountIntentNotice = context.authenticated && intent==='signup' && context.accountState==='ACTIVE' ? 'existing' : context.authenticated && context.accountState==='UNREGISTERED' && (intent==='login'||(context.identityProvider==='MANAGED_AUTH'&&intent!=='signup'&&intent!=='email-login')) ? 'missing' : undefined;
  if(intent && context.authenticated && context.accountState!=='UNREGISTERED' && !accountIntentNotice) clearAuthIntent();
  const initialSnapshot = cloudSnapshot(context.accountState === 'ACTIVE' ? context.user : null);
  const api = new CloudFrontendApi(context, initialSnapshot);
  const communityContent = await api.loadCommunityContent();
  const initialAuthStep: AppAuthStep = context.authenticated && context.accountState === 'UNREGISTERED'
    ? 'profile'
    : 'public';
  const initialProfileDraft = context.authenticated && context.accountState === 'UNREGISTERED'
    ? {
        name: context.suggestedName ?? '',
        handle: context.suggestedUsername ?? '',
        palette: randomProfilePalette(),
      }
    : undefined;
  const registrationLegalConsent = context.accountState === 'UNREGISTERED' && context.legalAcceptance
    ? legalConsent(context.legalAcceptance)
    : undefined;
  const initialAccessGate = accessGate(context);
  return {
    api,
    initialAuthStep,
    initialSnapshot,
    ...(initialProfileDraft ? { initialProfileDraft } : {}),
    ...(registrationLegalConsent ? { registrationLegalConsent } : {}),
    ...(initialAccessGate ? { initialAccessGate } : {}),
    signInPath: context.signInPath,
    communityContent,
    managedAuth,
    ...(accountIntentNotice ? {accountIntentNotice} : {}),
  };
}

export class CloudFrontendApi {
  private readonly account: CloudAccountClient;
  readonly linkExistingNative: CloudAccountClient["linkExistingNative"];
  readonly saveCloudProfile: CloudAccountClient["saveCloudProfile"];
  readonly acceptCurrentLegal: CloudAccountClient["acceptCurrentLegal"];
  readonly recoverAccount: CloudAccountClient["recoverAccount"];
  readonly rotateRecoveryCode: CloudAccountClient["rotateRecoveryCode"];
  readonly deleteAccount: CloudAccountClient["deleteAccount"];
  readonly logout: CloudAccountClient["logout"];
  readonly loadCommunityContent: CloudCommunityClient["loadCommunityContent"];
  readonly loadPublicProfile: CloudCommunityClient["loadPublicProfile"];
  readonly loadSavedResults: CloudCommunityClient["loadSavedResults"];
  readonly loadActivity: CloudCommunityClient["loadActivity"];
  readonly loadWebResearch: CloudResearchClient["loadWebResearch"];
  readonly loadWebResearchDetail: CloudResearchClient["loadWebResearchDetail"];
  readonly publishWebResearch: CloudResearchClient["publishWebResearch"];
  readonly startWebResearch: CloudResearchClient["startWebResearch"];
  readonly connectResearchKey: CloudResearchClient["connectResearchKey"];
  readonly removeResearchKey: CloudResearchClient["removeResearchKey"];
  readonly cancelWebResearch: CloudResearchClient["cancelWebResearch"];
  readonly loadWebResearchImage: CloudResearchClient["loadWebResearchImage"];

  constructor(context: CloudAuthContext, initialSnapshot?: BrowserProfileSnapshot) {
    const account = new CloudAccountClient(context, initialSnapshot);
    const community = new CloudCommunityClient(account.transport, () => account.isActive);
    const research = new CloudResearchClient(account.transport);
    this.account = account;
    this.linkExistingNative = account.linkExistingNative.bind(account);
    this.saveCloudProfile = account.saveCloudProfile.bind(account);
    this.acceptCurrentLegal = account.acceptCurrentLegal.bind(account);
    this.recoverAccount = account.recoverAccount.bind(account);
    this.rotateRecoveryCode = account.rotateRecoveryCode.bind(account);
    this.deleteAccount = account.deleteAccount.bind(account);
    this.logout = account.logout.bind(account);
    this.loadCommunityContent = community.loadCommunityContent.bind(community);
    this.loadPublicProfile = community.loadPublicProfile.bind(community);
    this.loadSavedResults = community.loadSavedResults.bind(community);
    this.loadActivity = community.loadActivity.bind(community);
    this.loadWebResearch = research.loadWebResearch.bind(research);
    this.loadWebResearchDetail = research.loadWebResearchDetail.bind(research);
    this.publishWebResearch = research.publishWebResearch.bind(research);
    this.startWebResearch = research.startWebResearch.bind(research);
    this.connectResearchKey = research.connectResearchKey.bind(research);
    this.removeResearchKey = research.removeResearchKey.bind(research);
    this.cancelWebResearch = research.cancelWebResearch.bind(research);
    this.loadWebResearchImage = research.loadWebResearchImage.bind(research);
  }
  get researchOwnerScope() { return this.account.researchOwnerScope; }
  get canLinkExistingNative() { return this.account.canLinkExistingNative; }
  get webResearchEnabled() { return this.account.webResearchEnabled; }
}
