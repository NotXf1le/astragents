import type { AppAccessGate, AppLegalConsent, AppProfileDraft, AppProps, ProfileIdentity } from './app-contracts';
import { WindowChrome } from './app-layout';
import { errorMessage } from './lib/renderer-projections';
import { HANDLE_PATTERN, Icon, PrimaryButton, palettes } from './ui-primitives';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';

export function UsernameField({ value, onChange, idPrefix, placeholder, autoFocus = false, showSuccessStatus = true, describedBy }: { value: string; onChange: (value: string) => void; idPrefix: string; placeholder?: string; autoFocus?: boolean; showSuccessStatus?: boolean; describedBy?: string }) {
  const hasValue = value.length > 0;
  const lengthValid = value.length >= 3 && value.length <= 24;
  const charactersValid = /^[a-z0-9_]+$/.test(value);
  const valid = lengthValid && charactersValid;
  const showStatus = hasValue && (!valid || showSuccessStatus);
  const statusId = `${idPrefix}-handle-status`;
  const statusMessage = valid
    ? 'Username is valid'
    : !charactersValid
      ? 'Use lowercase letters, numbers, or _'
      : 'Enter at least 3 characters';

  return (
    <label className={`line-field username-field ${hasValue ? (valid ? 'is-valid' : 'is-invalid') : ''}`}>
      <span>Username</span>
      {showStatus ? <small id={statusId} className="username-validation" aria-live="polite">
        <span className={`username-rule ${valid ? 'passed' : 'failed'}`}><Icon name={valid ? 'check' : 'close'} size={11} />{statusMessage}</span>
      </small> : null}
      <div className="handle-input"><b>@</b><input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} maxLength={24} pattern="[a-z0-9_]{3,24}" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus={autoFocus} aria-label="Username" aria-describedby={showStatus ? statusId : describedBy} aria-invalid={hasValue && !valid} /></div>
    </label>
  );
}

const SUGGESTED_HANDLE_SUFFIX = /_[a-z0-9]{4}$/;

/** The checkbox has its own label so following a legal link never toggles consent. */
function LegalConsent({ checked, onChange, termsVersion, privacyVersion }: { checked: boolean; onChange: (checked: boolean) => void; termsVersion: string; privacyVersion: string }) {
  const id = useId();
  const textId = `${id}-text`;
  return (
    <div className="legal-consent">
      <label className="legal-consent-box">
        <input id={id} type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} aria-labelledby={textId} />
        <span className="legal-consent-control" aria-hidden="true"><Icon name="check" size={12} /></span>
      </label>
      <span id={textId} className="legal-consent-text" onClick={(event) => { if (!(event.target instanceof Element && event.target.closest('a'))) onChange(!checked); }}>
        I agree to the <a href="/terms" target="_blank" rel="noreferrer">Terms of Use</a> and <a href="/privacy" target="_blank" rel="noreferrer">Privacy Policy</a>.
        <span className="sr-only"> Terms version {termsVersion}; Privacy version {privacyVersion}.</span>
      </span>
    </div>
  );
}

export function SignIn({ statusMessage, contextMessage, busy = false, onAuthenticated, onBack, managedAuth, initialMode = "login" }: {
  initialMode?: "login"|"signup";
  /** Optional reason shown above the providers, e.g. why sign-in is needed. */
  contextMessage?: string;
  statusMessage?: string | null;
  busy?: boolean;
  onAuthenticated: (intent:"login"|"signup") => void;
  onBack: () => void;
  managedAuth?: AppProps['managedAuth'];
}) {
  const [authMode,setAuthMode]=useState<'login'|'signup'>(managedAuth?.pendingEmail?.intent??initialMode);
  const [email,setEmail]=useState(managedAuth?.pendingEmail?.email??'');
  const [emailSent,setEmailSent]=useState(!!managedAuth?.pendingEmail);
  const [emailCode,setEmailCode]=useState('');
  const [managedBusy,setManagedBusy]=useState(false);
  const [managedNotice,setManagedNotice]=useState('');
  const [resendAt,setResendAt]=useState(managedAuth?.pendingEmail?.resendAt??0);
  const [remaining,setRemaining]=useState(0);
  const managedRequest=useRef(false);
  useEffect(()=>{if(!emailSent)return;const tick=()=>setRemaining(Math.max(0,Math.ceil((resendAt-Date.now())/1000)));tick();const timer=window.setInterval(tick,1000);return()=>window.clearInterval(timer);},[emailSent,resendAt]);
  const runManaged=async (action:()=>Promise<void>,success='')=>{
    if(managedRequest.current)return;managedRequest.current=true;setManagedBusy(true);setManagedNotice('');
    try{await action();setManagedNotice(success);}catch(error){setManagedNotice(error instanceof Error?error.message:'Sign-in unavailable.');}finally{managedRequest.current=false;setManagedBusy(false);}
  };
  return (
    <div className="screen auth-screen product-surface unified-auth-screen auth-production-screen">
      <WindowChrome title={emailSent?"Verify email":authMode==='signup'?"Sign up":"Log in"} />
      <main className="create-main auth-main">
        <section className="create-form auth-form" aria-labelledby="auth-title">
          <div className="auth-card-panel">
          {!emailSent&&<div className="auth-mode-switch" role="group" aria-label="Account action"><button type="button" aria-pressed={authMode==='login'} disabled={busy||managedBusy} onClick={()=>{setAuthMode('login');setManagedNotice('');}}>Log in</button><button type="button" aria-pressed={authMode==='signup'} disabled={busy||managedBusy} onClick={()=>{setAuthMode('signup');setManagedNotice('');}}>Sign up</button></div>}
          {emailSent&&<span className="auth-step-label" aria-label="Verification step">Verify email</span>}
          <h1 id="auth-title">{emailSent?'Check your email':authMode==='signup'?'Create your account':'Welcome back'}</h1>
          <p className="auth-intro">{emailSent?<>If your email is eligible, a code will arrive at <strong>{email}</strong>. Check your spam folder if needed.</>:authMode==='signup'?'Start with 4 free research credits.':'Log in to continue your research.'}</p>
          {statusMessage ? <div className="node-setup-operation-message" role="status">{statusMessage}</div> : null}
          {!emailSent ? <>
            {contextMessage ? <p className="auth-context-message" role="note">{contextMessage}</p> : null}
            {managedAuth?.google && <button type="button" className="auth-provider" disabled={busy||managedBusy} onClick={()=>void runManaged(()=>managedAuth.google!(authMode))}><svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#4285F4" d="M43.6 24.5c0-1.5-.1-2.9-.4-4.3H24v8.2h11a9.4 9.4 0 0 1-4.1 6.1v5.3h6.7c3.9-3.6 6-8.9 6-15.3"/><path fill="#34A853" d="M24 44c5.5 0 10.2-1.8 13.6-5l-6.7-5.2c-1.8 1.2-4.2 1.9-6.9 1.9-5.3 0-9.8-3.6-11.4-8.4H5.7v5.4A20 20 0 0 0 24 44"/><path fill="#FBBC05" d="M12.6 27.3a12 12 0 0 1 0-6.6v-5.4H5.7a20 20 0 0 0 0 17.4z"/><path fill="#EA4335" d="M24 12.3c3 0 5.7 1 7.8 3l5.8-5.8A19.3 19.3 0 0 0 24 4 20 20 0 0 0 5.7 15.3l6.9 5.4c1.6-4.8 6.1-8.4 11.4-8.4"/></svg>{authMode==='signup'?'Sign up with Google':'Log in with Google'}</button>}
            <button type="button" className="auth-provider" disabled={busy||managedBusy} onClick={()=>onAuthenticated(authMode)}>{busy?'Opening sign-in…':authMode==='signup'?'Sign up with ChatGPT':'Log in with ChatGPT'}</button>
            {managedAuth?.email && <><div className="auth-divider"><span>or</span></div><form onSubmit={event=>{event.preventDefault();void runManaged(async()=>{await managedAuth.email!(email.trim(),authMode);setResendAt(Date.now()+60000);setRemaining(60);setEmailSent(true);},'');}}>
              <label className="line-field"><span>Email address</span><input type="email" required value={email} onChange={event=>setEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" /></label>
              <PrimaryButton className="auth-submit" type="submit" disabled={busy||managedBusy||!email.trim()}>{managedBusy?'Sending code…':'Send email code'}</PrimaryButton>
            </form></>}
          </>:managedAuth?.verifyEmail && <><form onSubmit={event=>{event.preventDefault();void runManaged(()=>managedAuth.verifyEmail!(email.trim(),emailCode.trim()));}}>
            <label className="line-field"><span>Verification code</span><input inputMode="numeric" autoComplete="one-time-code" autoFocus required maxLength={10} aria-describedby="otp-hint" value={emailCode} onChange={event=>setEmailCode(event.target.value.replace(/\D/g,''))} /></label>
            <PrimaryButton className="auth-submit" type="submit" disabled={managedBusy||emailCode.length<6}>{managedBusy?'Verifying…':'Verify email'}</PrimaryButton>
            <p id="otp-hint" className="auth-otp-hint">You can paste the entire code.</p>
          </form><div className="auth-code-actions"><button type="button" disabled={managedBusy} onClick={()=>{managedAuth?.cancelEmail?.();setEmailSent(false);setEmailCode('');setManagedNotice('');}}>Change email</button><button type="button" disabled={managedBusy||remaining>0} onClick={()=>void runManaged(async()=>{await managedAuth.email!(email.trim(),authMode);setResendAt(Date.now()+60000);setRemaining(60);},'If your email is eligible, a new code will arrive.')}>{remaining>0?`Resend in ${remaining}s`:'Resend code'}</button></div></>}
          {managedNotice ? <p className="auth-notice" role="status">{managedNotice}</p> : null}
          </div>
          <div className="auth-switch-panel">

            <button className="auth-back" type="button" disabled={managedBusy||busy} onClick={()=>{managedAuth?.cancelEmail?.();onBack();}}><Icon name="back" size={15} />Back to feed</button>
          </div>

        </section>
      </main>
    </div>
  );
}

export function CreateProfile({ initialProfile, legalConsent, busy, onCreate, onBack, linkExistingNative }: {
  initialProfile?: AppProfileDraft;
  legalConsent?: AppLegalConsent;
  busy?: boolean;
  onCreate: (profile: ProfileIdentity) => void;
  onBack: () => void;
  linkExistingNative?: ()=>Promise<void>;
}) {
  const [name, setName] = useState(initialProfile?.name ?? '');
  const [handle, setHandle] = useState(initialProfile?.handle ?? '');
  const [legalAccepted, setLegalAccepted] = useState(false);
  const suggestedHandle = initialProfile?.handle ?? '';
  const showSuggestedHandleHint = SUGGESTED_HANDLE_SUFFIX.test(suggestedHandle) && handle === suggestedHandle;
  const assignedPalette = initialProfile?.palette ?? palettes[1];
  const validHandle = HANDLE_PATTERN.test(handle);
  const canCreate = !busy
    && name.trim().length > 1
    && validHandle
    && (!legalConsent || legalAccepted);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (canCreate) onCreate({ name: name.trim(), handle, palette: assignedPalette });
  };
  return (
    <div className="screen create-screen product-surface unified-auth-screen unified-create-screen auth-production-screen">
      <WindowChrome title="Create profile" />
      <main className="create-main auth-main">
        <form className="create-form auth-form auth-profile-form" aria-labelledby="create-profile-title" onSubmit={submit} onKeyDown={(event) => { if (event.key === 'Enter' && event.target instanceof HTMLInputElement) { event.preventDefault(); event.currentTarget.requestSubmit(); } }}>
          <div className="auth-card-panel">
          <h1 id="create-profile-title">Create your profile</h1><p>Choose how you appear in Astragents. Your first 4 research credits are free.</p>
          {linkExistingNative ? <section className="settings-detail-card">
            <h3>Already have an Astragents profile?</h3>
            <p>Keep your existing profile, research credits and history by linking this verified sign-in.</p>
            <button type="button" className="text-button" disabled={busy} onClick={()=>void linkExistingNative()}>Link my existing ChatGPT account</button>
          </section>:null}
          <div className="auth-profile-fields">
            <div className="auth-profile-field">
              <label className="line-field"><span>Display name</span><input value={name} onChange={(event) => setName(event.target.value.slice(0, 32))} autoComplete="name" autoFocus aria-describedby="create-display-name-hint" /></label>
              <small id="create-display-name-hint" className="auth-profile-hint">2–32 characters. Shown on your public profile.</small>
            </div>
            <div className="auth-profile-field">
              <UsernameField value={handle} onChange={setHandle} idPrefix="create" showSuccessStatus={false} describedBy="create-username-hint" />
              <small id="create-username-hint" className="auth-profile-hint">{showSuggestedHandleHint ? 'You can change this — it appears on your public profile. ' : ''}3–24 lowercase letters, numbers, or underscores.</small>
            </div>
          </div>
          {legalConsent ? <LegalConsent checked={legalAccepted} onChange={setLegalAccepted} termsVersion={legalConsent.termsVersion} privacyVersion={legalConsent.privacyVersion} /> : null}
          <PrimaryButton type="submit" disabled={!canCreate} icon={<Icon name="arrow" size={19} />}>{busy ? 'Creating…' : 'Create profile'}</PrimaryButton>
          </div>
          <button className="auth-profile-back" type="button" onClick={onBack}><Icon name="back" size={15} />Use a different account</button>
        </form>
      </main>
    </div>
  );
}

export function AccountAccessScreen({ gate, onAccept, onRecover, onSignOut }: {
  gate: AppAccessGate;
  onAccept?: () => Promise<void>;
  onRecover?: (recoveryCode: string) => Promise<void>;
  onSignOut?: () => Promise<void>;
}) {
  const [legalAccepted, setLegalAccepted] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const details = gate.kind === 'BLOCKED'
    ? {
        label: 'ACCOUNT PAUSED',
        title: 'This account is unavailable.',
        message: 'Account actions and research are paused. Log out, or contact support to have the account reviewed.',
      }
    : gate.kind === 'DELETED'
      ? {
          label: 'ACCOUNT DELETED',
          title: 'This account was deleted.',
          message: 'Its sign-in is no longer active. You can safely log out of this browser.',
        }
      : gate.kind === 'IDENTITY_REVOKED'
        ? {
            label: 'SIGN-IN UNLINKED',
            title: 'This sign-in is no longer linked.',
            message: 'Enter the recovery code you saved to link this sign-in to your existing Astragents account.',
          }
        : {
            label: 'ACCOUNT TERMS',
            title: 'Review the current versions.',
            message: 'Research remains paused until this account accepts the current Terms and Privacy versions.',
          };
  const accept = async () => {
    if (gate.kind !== 'LEGAL_ACCEPTANCE_REQUIRED' || !legalAccepted || !onAccept || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onAccept();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  const recover = async () => {
    if (gate.kind !== 'IDENTITY_REVOKED' || !onRecover || !recoveryCode.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onRecover(recoveryCode.trim());
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="screen auth-screen account-access-screen product-surface unified-auth-screen">
      <WindowChrome title="Account access" />
      <main className="create-main auth-main">
        <section className="identity-preview auth-preview account-access-preview" aria-hidden="true">
          <span className={`account-access-icon ${gate.kind === 'LEGAL_ACCEPTANCE_REQUIRED' ? 'legal' : 'restricted'}`}>
            <Icon name={gate.kind === 'LEGAL_ACCEPTANCE_REQUIRED' ? 'check' : 'link'} size={32} />
          </span>
        </section>
        <section className="create-form auth-form account-access-form" aria-labelledby="account-access-title">
          <div className="modal-step">{details.label}</div>
          <h1 id="account-access-title">{details.title}</h1>
          <p>{details.message}</p>
          {gate.kind === 'LEGAL_ACCEPTANCE_REQUIRED' ? (
            <>
              <LegalConsent checked={legalAccepted} onChange={setLegalAccepted} termsVersion={gate.termsVersion} privacyVersion={gate.privacyVersion} />
              <PrimaryButton className="auth-submit" disabled={!legalAccepted || !onAccept || busy} onClick={() => void accept()} icon={<Icon name="check" size={19} />}>
                {busy ? 'Saving…' : 'Accept and continue'}
              </PrimaryButton>
            </>
          ) : null}
          {gate.kind === 'IDENTITY_REVOKED' ? (
            <form onSubmit={(event) => { event.preventDefault(); void recover(); }}>
              <label className="line-field">
                <span>Recovery code</span>
                <input value={recoveryCode} onChange={(event) => setRecoveryCode(event.target.value)} autoComplete="off" spellCheck={false} />
              </label>
              <PrimaryButton type="submit" className="auth-submit" disabled={!onRecover || !recoveryCode.trim() || busy} icon={<Icon name="link" size={19} />}>
                {busy ? 'Recovering…' : 'Recover and continue'}
              </PrimaryButton>
            </form>
          ) : null}
          {error ? <div className="inline-error" role="alert">{error}</div> : null}
          <button className="auth-back" type="button" onClick={() => {
            void (onSignOut?.() ?? Promise.resolve()).catch((reason: unknown) => setError(errorMessage(reason)));
          }}><Icon name="logout" size={15} />Log out</button>
        </section>
      </main>
    </div>
  );
}

export function StartupFailureScreen({ message }: { message: string }) {
  const recover = () => window.location.reload();
  return (
    <div className="screen auth-screen account-access-screen product-surface unified-auth-screen">
      <WindowChrome title="Startup error" />
      <main className="create-main auth-main">
        <section className="identity-preview auth-preview account-access-preview" aria-hidden="true">
          <span className="account-access-icon restricted"><Icon name="close" size={32} /></span>
        </section>
        <section className="create-form auth-form account-access-form" aria-labelledby="startup-error-title">
          <div className="modal-step">ASTRAGENTS UNAVAILABLE</div>
          <h1 id="startup-error-title">Astragents could not start.</h1>
          <p>{message}</p>
          <PrimaryButton
            onClick={recover}
            icon={<Icon name="arrow" size={19} />}
          >
            Try again
          </PrimaryButton>
        </section>
      </main>
    </div>
  );
}
