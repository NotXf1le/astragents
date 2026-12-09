import {
  AccountAccessScreen,
  CreateProfile,
  SignIn,
  StartupFailureScreen,
} from './account-screens';
import { RecoveryCodeModal } from './account-settings';
import type { AppAccessGate, AppAuthStep, AppProps, BrowserProfileSnapshot, ProfileIdentity } from './app-contracts';
import { WindowChrome } from './app-layout';
import { CommunityContentContext, EMPTY_LIVE_COMMUNITY_CONTENT } from './community-context';
import { GuestExperience } from './guest-experience';
import { mergeCommunityContent } from './lib/community-content';
import { errorMessage, toBrowserProfile } from './lib/renderer-projections';
import { subscribeWindowFocus } from './browser-lifecycle';
import { Profile } from './signed-in-experience';
import { ERROR_TOAST_TIMEOUT_MS, Icon, PrimaryButton } from './ui-primitives';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export { mergeCommunityContent } from './lib/community-content';

export type { ProfileIdentity, AppAuthStep, ProfileSaveResult, AppProfileDraft, AppLegalConsent, CloudAccountActions, AccountPort, CommunityDataFreshness, CommunityResource, CommunityPort, NavigationPort, AstragentsHost, AppAccessGate, AppProps, CommunityContent, PublicProfileSnapshot } from './app-contracts';

export { resultRenderKey, OrbitalAvatar, ResultsGrid } from './ui-primitives';

export { EMPTY_LIVE_COMMUNITY_CONTENT } from './community-context';

export { AccountSettingsModal } from './account-settings';

export { readCommunityRoute, beginLatestRequest, cancelLatestRequest, exactAnalysisPost } from './community-navigation';


// History state marker for the sign-in screen, so browser Back returns to the
// public view instead of leaving the site. No dedicated /login route is served
// by the backend (see FRONTEND_ROUTES in cloud/src/http/app.ts).
const AUTH_HISTORY_KEY = 'astragentsAuthScreen';
const PRIVATE_PATHS = ['/', '/research', '/profile', '/saved', '/activity'];
function isAuthHistoryEntry(state: unknown): boolean {
  return !!state && typeof state === 'object' && (state as Record<string, unknown>)[AUTH_HISTORY_KEY] === true;
}

export default function App({
  host,
  initialAuthStep = 'public',
  initialSnapshot,
  initialProfileDraft,
  registrationLegalConsent,
  initialAccessGate,
  initialFatalError,
  acceptCurrentLegal,
  recoverAccount,
  onAuthenticate,
  accountIntentNotice,
  onResolveIntent,
  linkExistingNative,
  managedAuth,
  saveProfile: saveProfileOverride,
  communityContent = EMPTY_LIVE_COMMUNITY_CONTENT,
}: AppProps) {
  const [effectiveCommunity, setEffectiveCommunity] = useState(communityContent);
  const [authStep, setAuthStep] = useState<AppAuthStep>(initialAuthStep);
  const [initialSignInMode,setInitialSignInMode]=useState<'login'|'signup'>('login');
  const [intentNotice,setIntentNotice]=useState(accountIntentNotice);
  const [snapshot, setSnapshot] = useState<BrowserProfileSnapshot | null>(initialSnapshot ?? null);
  const [startupError, setStartupError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [accessGate, setAccessGate] = useState<AppAccessGate | undefined>(initialAccessGate);
  const profileMutation = useRef(false);
  const authenticatedHandle = snapshot?.profile?.handle;
  // Bootstrap already fetched community content for the initial identity;
  // skip only that first immediate refresh.
  const initialCommunityHandle = useRef<string | undefined | null>(initialSnapshot?.profile?.handle);

  useEffect(() => setEffectiveCommunity(communityContent), [communityContent]);
  useEffect(() => {
    if (!startupError) return;
    const timer = window.setTimeout(() => setStartupError(null), ERROR_TOAST_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [startupError]);
  useEffect(() => {
    const load = host.community.loadCommunityContent;
    if (!load) return;
    let active = true;
    const refresh = () => {
      void load({ includePersonal: Boolean(authenticatedHandle) })
        .then((incoming) => {
          if (active) setEffectiveCommunity((current) => mergeCommunityContent(current, incoming));
        })
        .catch((reason: unknown) => {
          if (active) setStartupError('Community data could not refresh: ' + errorMessage(reason));
        });
    };
    const bootstrapFresh = communityContent !== EMPTY_LIVE_COMMUNITY_CONTENT && initialCommunityHandle.current === authenticatedHandle;
    initialCommunityHandle.current = null;
    if (!bootstrapFresh) refresh();
    const timer = window.setInterval(refresh, 60_000);
    const refreshOnFocus = () => refresh();
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const unsubscribeFocus = subscribeWindowFocus(refreshOnFocus);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      unsubscribeFocus();
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [authenticatedHandle, host.community]);

  // Give the sign-in screen its own history entry, so browser Back returns to the public view.
  const browserHistory = host.navigation.kind === 'browser-history';
  useEffect(() => {
    if (!browserHistory || authStep !== 'signin' || isAuthHistoryEntry(window.history.state)) return;
    const path = window.location.pathname + window.location.search;
    // A private route reached while signed out (e.g. /research) gets a public entry behind it.
    if (PRIVATE_PATHS.slice(1).includes(window.location.pathname)) window.history.replaceState(null, '', '/feed');
    window.history.pushState({ [AUTH_HISTORY_KEY]: true }, '', path);
  }, [authStep, browserHistory]);
  useEffect(() => {
    if (!browserHistory) return;
    const onPopState = (event: PopStateEvent) => {
      if (isAuthHistoryEntry(event.state)) setAuthStep((step) => (step === 'public' ? 'signin' : step));
      else setAuthStep((step) => (step === 'signin' ? 'public' : step));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [browserHistory]);
  const leaveSignIn = () => {
    if (browserHistory && isAuthHistoryEntry(window.history.state)) {
      // The popstate handler returns to the public view.
      window.history.back();
      return;
    }
    if (browserHistory && PRIVATE_PATHS.includes(window.location.pathname)) window.history.replaceState(null, '', '/feed');
    setAuthStep('public');
  };

  const saveProfile = async (nextProfile: ProfileIdentity) => {
    if (profileMutation.current) return;
    profileMutation.current = true;
    setAuthBusy(true);
    try {
      const result = saveProfileOverride
        ? await saveProfileOverride(toBrowserProfile(nextProfile))
        : (() => { throw new Error('Cloud profile editing is unavailable.'); })();
      // A brand-new profile lands on Research, where its free credits are.
      if (!snapshot?.profile && result.snapshot.profile && host.webResearch && host.navigation.kind === 'browser-history') {
        window.history.replaceState(null, '', '/research');
      }
      setSnapshot(result.snapshot);
      if (result.recoveryCode) setRecoveryCode(result.recoveryCode);
      setStartupError(null);
    } finally {
      profileMutation.current = false;
      setAuthBusy(false);
    }
  };
  const authenticate = (intent:"login"|"signup") => {
    if (onAuthenticate) {
      onAuthenticate(intent);
      return;
    }
    setAuthStep('profile');
  };

  const snapshotProfile = snapshot?.profile;
  const profile = useMemo<ProfileIdentity | null>(
    () => (snapshotProfile ? { ...snapshotProfile, palette: [...snapshotProfile.palette] } : null),
    [snapshotProfile],
  );

  let content: ReactNode;
  if (initialFatalError) {
    content = <StartupFailureScreen message={initialFatalError} />;
  } else if (accessGate) {
    content = (
      <AccountAccessScreen
        gate={accessGate}
        {...(host.account.actions ? {
          onSignOut: async () => {
            await host.account.actions?.logout();
          },
        } : {})}
        {...(acceptCurrentLegal ? {
          onAccept: async () => {
            await acceptCurrentLegal();
                  setAccessGate(undefined);
          },
        } : {})}
        {...(recoverAccount ? {
          onRecover: async (code: string) => {
            const result = await recoverAccount(code);
            setSnapshot(result.snapshot);
            if (result.recoveryCode) setRecoveryCode(result.recoveryCode);
                  setAccessGate(undefined);
          },
        } : {})}
      />
    );
  } else if (intentNotice) {
    content=<div className="screen auth-screen product-surface unified-auth-screen auth-production-screen"><WindowChrome title="Account"/><main className="create-main auth-main"><section className="create-form auth-form"><div className="auth-card-panel"><h1>{intentNotice==='existing'?'You already have an account':'No profile found'}</h1><p>{intentNotice==='existing'?'Your existing profile, research history and credits are ready.':'This verified sign-in is not linked to an Astragents profile. If you already registered, use your original sign-in method.'}</p>{intentNotice==='existing'?<PrimaryButton className="auth-submit" onClick={()=>{onResolveIntent?.('login');setIntentNotice(undefined);}}>Log in</PrimaryButton>:<><PrimaryButton className="auth-submit" disabled={authBusy} onClick={()=>{setAuthBusy(true);void host.account.actions?.logout().catch(error=>{setStartupError(errorMessage(error));setAuthBusy(false);});}}>Try another login</PrimaryButton>{linkExistingNative&&<button type="button" className="auth-provider" disabled={authBusy} onClick={()=>{setAuthBusy(true);void linkExistingNative().catch(error=>{setStartupError(errorMessage(error));setAuthBusy(false);});}}>Link existing ChatGPT profile</button>}<button type="button" className="auth-provider" disabled={authBusy} onClick={()=>{onResolveIntent?.('signup');setIntentNotice(undefined);setAuthStep('profile');}}>Create a new profile</button></>}</div></section></main></div>;
  } else if (profile) {
    content = <Profile host={host} profile={profile} onUpdateProfile={saveProfile} />;
  } else if (authStep === 'public') {
    content = <GuestExperience host={host} onSignIn={(intent='login') => { setInitialSignInMode(intent);setAuthNotice(null); setAuthStep('signin'); window.scrollTo({ top: 0, behavior: 'instant' }); }} />;
  } else if (authStep === 'signin') {
    content = <SignIn initialMode={initialSignInMode} {...(initialSignInMode==='signup'?{contextMessage:'Create an account to run research. You start with 4 free credits.'}:{})} statusMessage={authNotice} busy={authBusy} onBack={leaveSignIn} onAuthenticated={authenticate} {...(managedAuth ? {managedAuth} : {})} />;
  } else {
    content = <CreateProfile {...(linkExistingNative?{linkExistingNative:async()=>{if(authBusy)return;setAuthBusy(true);try{await linkExistingNative();}catch(error){setStartupError(errorMessage(error));}finally{setAuthBusy(false);}}}:{})} initialProfile={initialProfileDraft} legalConsent={registrationLegalConsent} busy={authBusy} onBack={() => setAuthStep('signin')} onCreate={(nextProfile) => { void saveProfile(nextProfile).catch((error: unknown) => setStartupError(errorMessage(error))); window.scrollTo({ top: 0, behavior: 'instant' }); }} />;
  }
  return <CommunityContentContext.Provider value={effectiveCommunity}>{content}{recoveryCode ? <RecoveryCodeModal recoveryCode={recoveryCode} onClose={() => setRecoveryCode(null)} /> : null}{startupError ? <div className="toast error" role="alert" aria-live="assertive"><button className="toast-close" type="button" onClick={() => setStartupError(null)} aria-label="Dismiss error"><Icon name="close" size={16} /></button><span>{startupError}</span></div> : null}</CommunityContentContext.Provider>;
}
