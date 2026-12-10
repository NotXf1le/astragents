import {
  selectNative,
  signInGoogle,
  signInEmail,
  verifyEmailCode,
  saveAuthIntent,
  clearAuthIntent,
  readPendingEmailChallenge,
  clearPendingEmailChallenge,
} from './managed-auth';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App, {
  type AstragentsHost,
  type CommunityResource,
} from '../../web-frontend/src/App';
import '../../web-frontend/src/styles.css';
import './contract-ui.css';
document.documentElement.classList.add('astragents-cloud-theme');
import {
  bootstrapCloudFrontend,
  type CloudFrontendBootstrap,
} from './cloud-adapter';

const root = ReactDOM.createRoot(document.getElementById('root')!);
const PUBLIC_ORIGIN = window.location.origin;

function freshCommunityResource<T>(data: T): CommunityResource<T> {
  return {
    data,
    stale: false,
    fetchedAt: new Date().toISOString(),
  };
}

const unavailableHost: AstragentsHost = {
  publicOrigin: PUBLIC_ORIGIN,
  account: { management: 'inline' },
  community: { source: 'cloud' },
  navigation: { kind: 'browser-history' },
};

try {
  const bootstrap = await bootstrapCloudFrontend();
  root.render(
    <React.StrictMode>
      <CloudApp bootstrap={bootstrap} />
    </React.StrictMode>,
  );
} catch (error) {
  root.render(
    <React.StrictMode>
      <App
        host={unavailableHost}
        initialFatalError={error instanceof Error ? error.message : 'Astragents failed to start.'}
      />
    </React.StrictMode>,
  );
}

function CloudApp({ bootstrap }: { bootstrap: CloudFrontendBootstrap }) {
  const host = React.useMemo<AstragentsHost>(() => ({
    publicOrigin: PUBLIC_ORIGIN,
    account: {
      management: 'inline',
      actions: bootstrap.api,
    },
    community: {
      source: 'cloud',
      loadCommunityContent: () => bootstrap.api.loadCommunityContent(),
      loadPublicProfile: (username: string) => bootstrap.api.loadPublicProfile(username),
      loadSavedResults: async () => freshCommunityResource(await bootstrap.api.loadSavedResults()),
      loadActivity: async () => freshCommunityResource(await bootstrap.api.loadActivity()),
    },
    get researchOwnerScope(){return bootstrap.api.researchOwnerScope;},
    ...(bootstrap.api.webResearchEnabled ? {webResearch: {
      load: (signal?:AbortSignal)=>bootstrap.api.loadWebResearch(signal),
      start: (requestKey:string,funding:'PLATFORM'|'BYOK')=>bootstrap.api.startWebResearch(requestKey,funding),
      connectKey: (key:string)=>bootstrap.api.connectResearchKey(key),
      removeKey: ()=>bootstrap.api.removeResearchKey(),
      detail: (jobId:string)=>bootstrap.api.loadWebResearchDetail(jobId),
      publish: (jobId:string)=>bootstrap.api.publishWebResearch(jobId),
      cancel: (jobId:string)=>bootstrap.api.cancelWebResearch(jobId),
      image: (jobId:string,plane:string,signal?:AbortSignal)=>bootstrap.api.loadWebResearchImage(jobId,plane,signal),
    }} : {}),
    navigation: { kind: 'browser-history' },
  }), [bootstrap.api]);

  const privateRoute=['/research','/profile','/saved','/activity'].includes(window.location.pathname);
  const pendingEmail=bootstrap.managedAuth?.email&&bootstrap.initialAuthStep==='public'&&!bootstrap.initialSnapshot.profile&&!bootstrap.initialAccessGate ? readPendingEmailChallenge() : null;
  return (
    <App
      host={host}
      initialAuthStep={(pendingEmail || (privateRoute && !bootstrap.initialSnapshot.profile)) && bootstrap.initialAuthStep === 'public' ? 'signin' : bootstrap.initialAuthStep}
      initialSnapshot={bootstrap.initialSnapshot}
      {...(bootstrap.initialProfileDraft ? { initialProfileDraft: bootstrap.initialProfileDraft } : {})}
      {...(bootstrap.registrationLegalConsent ? { registrationLegalConsent: bootstrap.registrationLegalConsent } : {})}
      {...(bootstrap.initialAccessGate ? {
        initialAccessGate: bootstrap.initialAccessGate,
        acceptCurrentLegal: () => bootstrap.api.acceptCurrentLegal(),
        recoverAccount: (code: string) => bootstrap.api.recoverAccount(code),
      } : {})}
      {...(bootstrap.api.canLinkExistingNative?{linkExistingNative:()=>bootstrap.api.linkExistingNative()}:{})}
      onAuthenticate={(intent) => {saveAuthIntent(intent);selectNative(); window.location.assign(bootstrap.signInPath);}}
      {...(bootstrap.accountIntentNotice ? {accountIntentNotice:bootstrap.accountIntentNotice,onResolveIntent:(choice:'login'|'signup')=>{if(choice==='signup')saveAuthIntent('signup');else clearAuthIntent();}} : {})}
      {...(bootstrap.managedAuth ? {managedAuth:{...(bootstrap.managedAuth.google?{google:signInGoogle}:{}),...(bootstrap.managedAuth.email?{email:signInEmail,verifyEmail:verifyEmailCode,cancelEmail:clearPendingEmailChallenge,...(pendingEmail?{pendingEmail}:{})}:{})}} : {})}
      saveProfile={(profile) => bootstrap.api.saveCloudProfile(profile)}
      communityContent={bootstrap.communityContent}
    />
  );
}
