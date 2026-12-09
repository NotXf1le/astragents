import { UsernameField } from './account-screens';
import type { CloudAccountActions, ProfileIdentity } from './app-contracts';
import { errorMessage } from './lib/renderer-projections';
import { ResearchFundingSettings } from './ResearchFundingSettings';
import { HANDLE_PATTERN, Icon, Modal, OrbitalAvatar, PrimaryButton, palettes, avatarSwatchColor } from './ui-primitives';
import type { WebResearchPort } from './WebResearchWorkspace';
import { useState } from 'react';
import type { FormEvent } from 'react';

type SettingsIcon = 'clock' | 'user' | 'link' | 'close' | 'lock' | 'coin' | 'trash';

type SettingsNavItem = { id: string; label: string; icon: SettingsIcon; onClick?: () => void; href?: string };

function SettingsHeader({ title, onBack, onClose }: { title: string; onBack?: () => void; onClose: () => void }) {
  return <header className="settings-header">{onBack ? <button type="button" className="settings-back" onClick={onBack} aria-label={'Back from ' + title}><Icon name="back" size={19} /></button> : <span className="settings-header-spacer" aria-hidden="true" />}<h2>{title}</h2><button type="button" className="settings-header-close" onClick={onClose} aria-label="Close settings"><Icon name="close" size={19} /></button></header>;
}

function SettingsSidebar({ section, items, onSelect, onClose }: { section: string; items: SettingsNavItem[]; onSelect: (id: string) => void; onClose: () => void }) {
  const visibleItems = items;
  return <aside className="settings-sidebar" aria-label="Settings sections">
    <button type="button" className="settings-sidebar-close" onClick={onClose} aria-label="Close settings"><Icon name="close" size={20} /></button>
    <div className="settings-sidebar-title">Settings</div>
    <nav className="settings-sidebar-nav">
      {visibleItems.map((item) => {
        const active = item.id === section;
        const className = 'settings-sidebar-item' + (active ? ' is-active' : '') + (item.id==='danger'?' settings-nav-danger':'');
        const content = <><Icon name={item.icon} size={18} /><span>{item.label}</span></>;
        if (item.href) return <a key={item.id} className={className} href={item.href} target="_blank" rel="noreferrer">{content}</a>;
        return <button key={item.id} type="button" className={className} onClick={item.onClick ?? (() => onSelect(item.id))} aria-current={active ? 'page' : undefined}>{content}</button>;
      })}
      {visibleItems.length === 0 ? <p className="settings-sidebar-empty">No matching settings</p> : null}
    </nav>
  </aside>;
}

function SettingsRow({ icon, title, summary, onClick, href, danger = false }: { icon: SettingsIcon; title: string; summary: string; onClick?: () => void; href?: string; danger?: boolean }) {
  const className = 'settings-row' + (danger ? ' is-danger' : '');
  const content = <><span className="settings-row-icon" aria-hidden="true"><Icon name={icon} size={21} /></span><span className="settings-row-copy"><strong>{title}</strong><small>{summary}</small></span><Icon name="arrow" size={17} /></>;
  if (href) return <a className={className} href={href} target="_blank" rel="noreferrer">{content}</a>;
  return <button type="button" className={className} onClick={onClick}>{content}</button>;
}

export type AccountSettingsSection = 'home'|'access'|'danger'|'funding';

export function AccountSettingsModal({ actions, handle, profile, researchPort, initialSection = 'home', onFundingChange, onClose, onRecoveryCode }: {
  actions: CloudAccountActions;
  handle: string;
  profile?: ProfileIdentity;
  researchPort?:WebResearchPort;
  initialSection?:AccountSettingsSection;
  onFundingChange?:()=>void;
  onClose: () => void;
  onRecoveryCode: (code: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [rotationConfirmationOpen, setRotationConfirmationOpen] = useState(false);
  const [section, setSection] = useState<AccountSettingsSection>(initialSection==='funding'&&!researchPort?'home':initialSection);
  const run = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} title="Settings" className="cloud-account-modal account-settings-modal" insetScroll={false}>
      <div className="settings-layout">
        <SettingsSidebar section={section} onSelect={(id) => setSection(id as AccountSettingsSection)} onClose={onClose} items={[{ id: 'home', label: 'Overview', icon: 'user' }, { id: 'access', label: 'Access & security', icon: 'lock' }, ...(researchPort?[{id:'funding',label:'Research funding',icon:'coin' as const}]:[]), { id: 'danger', label: 'Delete account', icon: 'trash' }]} />
        <section className="settings-panel">
          <SettingsHeader title={section === 'home' ? 'Account settings' : section === 'access' ? 'Access & security' : section==='funding'?'Research funding':'Delete account'} onBack={section === 'home' ? undefined : () => setSection('home')} onClose={onClose} />
          <div className="settings-scroll-region">
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {section === 'home' ? <div className="settings-home"><div className="settings-account-summary">{profile&&<OrbitalAvatar palette={profile.palette} seed={profile.avatarSeed ?? profile.handle} size={48}/>}<div><strong>{profile?.name??handle}</strong><span>@{handle}</span></div></div><div className="settings-group-label">Account</div><div className="settings-row-list"><SettingsRow icon="lock" title="Access & security" summary="Recovery code" onClick={() => setSection('access')} /></div>{researchPort&&<><div className="settings-group-label">Research</div><div className="settings-row-list"><SettingsRow icon="coin" title="Research funding" summary="Credits and personal OpenAI API key" onClick={()=>setSection('funding')}/></div></>}<div className="settings-group-label">Session</div><button type="button" className="settings-logout-row" disabled={busy} onClick={()=>void run(()=>actions.logout())}>{busy?'Please wait…':'Log out'}<Icon name="logout" size={18} /></button><div className="settings-group-label">Account management</div><div className="settings-row-list"><SettingsRow icon="trash" title="Delete account" summary="Permanently close your account" danger onClick={() => setSection('danger')} /></div></div> : null}
        {section==='funding'&&researchPort&&<ResearchFundingSettings port={researchPort} {...(onFundingChange?{onChange:onFundingChange}:{})}/>}
        {section === 'access' ? <section className="settings-detail" aria-label="Account access"><p className="settings-intro settings-detail-lead">Keep a recovery option in case you lose access to your sign-in method.</p><section className="settings-detail-card"><div className="settings-section-heading"><div><h3>Recovery code</h3><p>Replace it if the current code is lost or exposed.</p></div>{rotationConfirmationOpen ? null : <button type="button" className="text-button" disabled={busy} onClick={() => setRotationConfirmationOpen(true)}>Replace recovery code</button>}</div>{rotationConfirmationOpen ? <div className="cloud-account-confirm" role="group" aria-labelledby="rotate-recovery-title"><strong id="rotate-recovery-title">Replace your recovery code?</strong><p>Your current code will stop working immediately. Make sure you are ready to save the new one.</p><div><button type="button" className="text-button" disabled={busy} onClick={() => setRotationConfirmationOpen(false)}>Keep current code</button><PrimaryButton disabled={busy} onClick={() => void run(async () => { const code = await actions.rotateRecoveryCode(); setRotationConfirmationOpen(false); onRecoveryCode(code); })}>Replace code</PrimaryButton></div></div> : null}</section></section> : null}
        {section === 'danger' ? <section className="settings-detail settings-danger-detail" aria-labelledby="danger-title"><div className="settings-detail-intro"><h3 id="danger-title">Delete account</h3><p>Your profile and username are removed, your sign-in methods and recovery code stop working, and you are logged out. Your published results are hidden from the feed and your profile. Scientific evidence is kept for reproducibility, as described in the <a href="/privacy" target="_blank" rel="noreferrer">privacy notice</a>. This cannot be undone.</p></div><div className="settings-danger-panel"><p id="danger-confirmation-help">Type <b>{handle}</b> to confirm.</p><label className="settings-danger-confirmation"><span>Username confirmation</span><input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} aria-describedby="danger-confirmation-help" autoComplete="off" spellCheck={false} /></label><button type="button" disabled={busy || confirmation !== handle} onClick={() => void run(async () => { await actions.deleteAccount(confirmation); await actions.logout(); })}>Delete account</button></div></section> : null}
          </div>
        </section>
      </div>
    </Modal>
  );
}

export function EditProfileModal({ profile, onClose, onSave }: { profile: ProfileIdentity; onClose: () => void; onSave: (profile: ProfileIdentity) => void }) {
  const [name, setName] = useState(profile.name);
  const [handle, setHandle] = useState(profile.handle);
  const [selectedPalette, setSelectedPalette] = useState(profile.palette);
  const validHandle = HANDLE_PATTERN.test(handle);
  const handleChanged = handle !== profile.handle;
  const changed = name.trim() !== profile.name || handleChanged || selectedPalette.join('-') !== profile.palette.join('-');
  const canSave = changed && name.trim().length >= 2 && validHandle;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (canSave) onSave({ name: name.trim(), handle, palette: selectedPalette });
  };
  return (
    <Modal onClose={onClose} title="Edit profile" className="edit-modal">
      <form onSubmit={submit} onKeyDown={(event) => { if (event.key === 'Enter' && event.target instanceof HTMLInputElement) { event.preventDefault(); event.currentTarget.requestSubmit(); } }}>
        <h2>Edit profile</h2>
        <div className="edit-avatar-preview"><OrbitalAvatar palette={selectedPalette} seed={profile.avatarSeed ?? profile.handle} size={112} /></div>
        <div className="edit-profile-fields">
          <label className="line-field"><span>Display name</span><input value={name} onChange={(event) => setName(event.target.value.slice(0, 32))} autoComplete="name" /></label>
          <UsernameField value={handle} onChange={setHandle} idPrefix="edit" {...(handleChanged ? { describedBy: 'edit-username-warning' } : {})} />
          {handleChanged ? <small id="edit-username-warning" className="edit-username-warning" role="note">Changing your username changes your profile link. Old links will stop working.</small> : null}
        </div>
        <div className="avatar-picker"><span>Color</span><div className="palette-row">{palettes.map((palette, index) => <button key={palette.join('-')} type="button" className={`palette-choice ${palette.join('-') === selectedPalette.join('-') ? 'selected' : ''}`} onClick={() => setSelectedPalette(palette)} aria-label={`Select color ${index + 1}`} aria-pressed={palette.join('-') === selectedPalette.join('-')}><span className="palette-swatch" style={{ background: avatarSwatchColor(palette) }} /></button>)}</div></div>
        <div className="edit-profile-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <PrimaryButton type="submit" disabled={!canSave}>Save profile</PrimaryButton>
        </div>
      </form>
    </Modal>
  );
}

export function RecoveryCodeModal({ recoveryCode, onClose }: { recoveryCode: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(recoveryCode);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Modal onClose={onClose} title="Save recovery code" className="recovery-code-modal" dismissible={false}>
      <h2>Save your recovery code</h2>
      <p>You'll need it only if you lose access to your sign-in method. We cannot restore access without this code, and it will not be shown again. Save it in your password manager or another safe place.</p>
      <code>{recoveryCode}</code>
      <PrimaryButton onClick={() => void copy()} icon={<Icon name={copied ? 'check' : 'copy'} size={17} />}>{copied ? 'Copied' : 'Copy recovery code'}</PrimaryButton>
      <button className="recovery-code-confirm secondary-button" type="button" onClick={onClose}><span>I’ve saved the code</span><Icon name="check" size={17} /></button>
    </Modal>
  );
}
