import type { AppView, PrimaryView, ProfileIdentity, TaskStatus } from './app-contracts';
import { useCommunityContent } from './community-context';
import { communityPath, publicProfilePath } from './community-navigation';
import { matchPublications, navigateInApp, publicPublicationPath, useWebPublications } from './WebPublications';
import { errorMessage } from './lib/renderer-projections';
import { BrandMark, Icon, OrbitalAvatar, contractUI, resultRenderKey } from './ui-primitives';
import { useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import './shell.css';

export function ContractLanding({ onExplore, onSignIn }: {onExplore:()=>void;onSignIn:(intent?:'login'|'signup')=>void}) {
  const [about,setAbout]=useState(false);
  return <section className="contract-landing"><header className="contract-landing-head"><div className="contract-brand"><BrandMark/>Astragents</div><div><button className="contract-outline" onClick={()=>setAbout(!about)}>About us</button><button className="contract-outline" onClick={()=>onSignIn('login')}>Log in</button><button className="contract-gold" onClick={()=>onSignIn('signup')}>Sign up</button></div></header><main className="contract-hero"><span className="contract-eyebrow">Observe. Compare. Discover.</span><h1>Astragents</h1><h2>Explore the Universe.<br/>Discover what others miss.</h2><p>Images of the night sky. Subtle changes.<br/>Explore evidence and independent interpretations of astronomical observations.</p><div className="contract-cta"><button className="contract-gold" onClick={onExplore}>Explore the feed</button></div>{about&&<div className="contract-about" role="region"><h3>About Astragents</h3><p>Astragents brings observations and independent interpretations together to help investigate changes in the night sky. Results are experimental and do not constitute confirmed discoveries.</p></div>}</main></section>;
}

function ContractSearch() {
  const {feed,leaderboard}=useCommunityContent();const [query,setQuery]=useState('');const q=query.trim().toLowerCase();const searchRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(!q)return;const close=(event:PointerEvent)=>{if(!searchRef.current?.contains(event.target as Node))setQuery('');};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close);},[q]);
  const publications=useWebPublications(undefined,{active:!!q,poll:false});
  const webMatches=matchPublications(publications.items,q);
  const posts=q?feed.filter(p=>p.object.toLowerCase().includes(q)||p.author.toLowerCase().includes(q)).slice(0,6):[];
  const people=q?leaderboard.filter(p=>p.handle.toLowerCase().includes(q)||p.name.toLowerCase().includes(q)).slice(0,4):[];
  // Results stay in-app: plain left clicks update history instead of reloading the page.
  const follow=(href:string)=>(event:ReactMouseEvent<HTMLAnchorElement>)=>{navigateInApp(href,event);if(event.defaultPrevented)setQuery('');};
  return <div className="contract-search" ref={searchRef}><input type="search" aria-label="Search published candidates and contributors" placeholder="Search public results" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setQuery('');else if(e.key==='ArrowDown'&&q){e.preventDefault();searchRef.current?.querySelector<HTMLAnchorElement>('a')?.focus();}}}/>{q&&<div className="contract-search-results" role="region" aria-label="Search results" onKeyDown={e=>{if(e.key==='Escape'){setQuery('');searchRef.current?.querySelector('input')?.focus();}}}>{webMatches.map(p=><a key={p.id} href={publicPublicationPath(p.id)} onClick={follow(publicPublicationPath(p.id))}>{p.object}<small>@{p.author} · Published candidate</small></a>)}{posts.map(p=><a key={resultRenderKey(p)} href={communityPath('candidate',p,null)} onClick={follow(communityPath('candidate',p,null))}>{p.object}<small>Published candidate</small></a>)}{people.map(p=><a key={p.handle} href={publicProfilePath(p.handle)} onClick={follow(publicProfilePath(p.handle))}>@{p.handle}<small>Contributor</small></a>)}{publications.status==='loading'&&<p>Searching published results…</p>}{(publications.status==='error'||publications.status==='stale')&&<p>Published results could not be refreshed.</p>}{publications.status==='ready'&&!webMatches.length&&!posts.length&&!people.length&&<p>No matches in the loaded public results.</p>}</div>}</div>;
}

function ResearchNavButton({ status, active, onClick }: { status: TaskStatus; active: boolean; onClick: () => void }) {
  const previousStatus = useRef(status);
  const [showCompleted, setShowCompleted] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    if (status === 'done' && previousStatus.current !== 'done') {
      setShowCompleted(true);
      timer = window.setTimeout(() => setShowCompleted(false), 1200);
    } else if (status !== 'done') {
      setShowCompleted(false);
    }
    previousStatus.current = status;
    return () => { if (timer !== undefined) window.clearTimeout(timer); };
  }, [status]);
  const running = status === 'running';
  const label = running ? 'Running' : showCompleted ? 'Done' : 'Research';
  return (
    <button className={`research-nav-button ${running ? 'is-running' : ''} ${showCompleted ? 'is-complete' : ''} ${active ? 'active' : ''}`} data-capability="cloud-runner" onClick={onClick} aria-label={running ? 'Open running research' : 'Open research'} aria-current={active ? 'page' : undefined}>
      {showCompleted ? <Icon name="check" size={16} /> : <span className="research-nav-glyph" aria-hidden="true"><i /><i /></span>}
      <span>{label}</span>
    </button>
  );
}

/** Compact live status shown on the Research entry points (sidebar and topbar). */
function ResearchStatusBadge({ status }: { status?: TaskStatus }) {
  if (status === 'running') return <span className="shell-research-status is-running"><i className="shell-pulse-dot" aria-hidden="true" />Running</span>;
  if (status === 'done') return <span className="shell-research-status is-done"><Icon name="check" size={14} />Done</span>;
  return null;
}
function researchLabel(status?: TaskStatus) {
  return status === 'running' ? 'Research, investigation running' : status === 'done' ? 'Research, investigation finished' : undefined;
}

// Only intercept focus at a drawer boundary, or when focus has escaped the drawer.
export function mobileNavigationTabTarget(current:number,count:number,backward:boolean):number|null{
  if(count===0)return null;
  if(current<0)return backward?count-1:0;
  if(backward&&current===0)return count-1;
  if(!backward&&current===count-1)return 0;
  // The toggle is earlier in the DOM than the drawer; skip intervening header controls.
  if(!backward&&current===0&&count>1)return 1;
  if(backward&&current===1)return 0;
  return null;
}
export function WindowChrome({ profile, guest = false, onSettings, view, onNavigate, unreadCount, savedCount, researchStatus, onResearch, onUtility, onSignIn, onLogout, title = 'Create profile' }: {
  profile?: ProfileIdentity;
  guest?: boolean;
  onSettings?: () => void;
  view?: AppView;
  onNavigate?: (view: PrimaryView) => void;
  unreadCount?: number;
  savedCount?: number;
  researchStatus?: TaskStatus;
  onResearch?: () => void;
  onUtility?: (view: 'activity' | 'saved') => void;
  onSignIn?: () => void;
  onLogout?: () => Promise<void>;
  title?: string;
}) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [contractAboutOpen,setContractAboutOpen]=useState(false);
  const [accountOpen,setAccountOpen]=useState(false);
  const [logoutBusy,setLogoutBusy]=useState(false);
  const [logoutError,setLogoutError]=useState('');
  const accountRef=useRef<HTMLDivElement>(null);
  const mobileToggleRef=useRef<HTMLButtonElement>(null);
  const sidebarRef=useRef<HTMLElement>(null);
  const legacyMobileToggleRef=useRef<HTMLButtonElement>(null);
  const closeMobileMenu=(restoreFocus=true)=>{
    setMobileMenuOpen(false);
    if(restoreFocus)(mobileToggleRef.current??legacyMobileToggleRef.current)?.focus();
  };
  useEffect(()=>{
    if(!accountOpen)return;
    const close=(event:PointerEvent)=>{if(!accountRef.current?.contains(event.target as Node))setAccountOpen(false);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setAccountOpen(false);accountRef.current?.querySelector('button')?.focus();}};
    document.addEventListener('pointerdown',close);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape);};
  },[accountOpen]);
  const logout=async()=>{if(!onLogout||logoutBusy)return;setLogoutBusy(true);setLogoutError('');try{await onLogout();}catch(error){setLogoutError(errorMessage(error));}finally{setLogoutBusy(false);}};
  const navItems: Array<{ id: PrimaryView; label: string; icon: 'feed' | 'user' | 'rank' }> = [
    { id: 'feed', label: 'Feed', icon: 'feed' },
    { id: 'profile', label: 'My profile', icon: 'user' },
    { id: 'ranking', label: 'Ranking', icon: 'rank' },
  ];
  const utilityItems: Array<{ id: 'saved' | 'activity'; label: string; icon: 'bookmark' | 'bell'; count: number }> = [
    { id: 'saved', label: 'Saved candidates', icon: 'bookmark', count: savedCount ?? 0 },
    { id: 'activity', label: 'Activity', icon: 'bell', count: unreadCount ?? 0 },
  ];
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const toggle=mobileToggleRef.current??legacyMobileToggleRef.current;
    const sidebar=sidebarRef.current;
    const first=sidebar?.querySelector<HTMLButtonElement>('button:not([disabled])');
    first?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if(event.key==='Escape'){event.preventDefault();setMobileMenuOpen(false);toggle?.focus();return;}
      if(event.key!=='Tab'||!sidebar||!toggle)return;
      const controls=[toggle,...sidebar.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
      const target=mobileNavigationTabTarget(controls.indexOf(document.activeElement as HTMLButtonElement),controls.length,event.shiftKey);
      if(target!==null){event.preventDefault();controls[target]?.focus();}
    };
    const mobile=window.matchMedia('(max-width: 840px)');
    const closeOnDesktop=()=>{if(!mobile.matches)setMobileMenuOpen(false);};
    const outside=(event:PointerEvent)=>{
      if(sidebar&&!sidebar.contains(event.target as Node)&&!toggle?.contains(event.target as Node)&&!(event.target instanceof Element&&event.target.closest('.contract-drawer-backdrop')))setMobileMenuOpen(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    if(sidebar){mobile.addEventListener('change',closeOnDesktop);document.addEventListener('pointerdown',outside);}
    return () => {document.removeEventListener('keydown', closeOnEscape);if(sidebar){mobile.removeEventListener('change',closeOnDesktop);document.removeEventListener('pointerdown',outside);}};
  }, [mobileMenuOpen]);
  const chooseUtility = (next: 'saved' | 'activity') => {
    onUtility?.(next);
    setMobileMenuOpen(false);
  };
  if (contractUI() && (profile || guest)) {
    const choose = (action?: ()=>void) => { if(mobileMenuOpen)closeMobileMenu(); action?.(); };
    return <><header className="contract-topbar">
      <button ref={mobileToggleRef} className="contract-mobile-toggle" type="button" aria-label={mobileMenuOpen?'Close menu':'Open menu'} aria-expanded={mobileMenuOpen} aria-controls="contract-sidebar" onClick={()=>{setAccountOpen(false);setMobileMenuOpen(open=>!open);}}>{mobileMenuOpen?<Icon name="close" size={22}/>:<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg>}</button>
      <a className="contract-brand" href="/" aria-label="Astragents home"><BrandMark/><span>Astragents</span></a><ContractSearch/>
      <div className="contract-top-actions">{profile ? <><button className="contract-gold contract-desktop-research" aria-label={researchLabel(researchStatus)} onClick={()=>choose(onResearch??(()=>onNavigate?.('profile')))}>Research<ResearchStatusBadge status={researchStatus}/></button><div className="contract-account-wrap" ref={accountRef}><button className="contract-account" aria-label="Account menu" aria-expanded={accountOpen} aria-controls="contract-account-menu" onClick={()=>{setMobileMenuOpen(false);setAccountOpen(open=>!open);}}><OrbitalAvatar palette={profile.palette} size={30}/></button>{accountOpen&&<div className="contract-account-menu" id="contract-account-menu"><div className="contract-account-identity"><strong>{profile.name}</strong><span>@{profile.handle}</span></div><button type="button" onClick={()=>{setAccountOpen(false);onNavigate?.('profile');}}>My profile</button><button type="button" onClick={()=>{setAccountOpen(false);onSettings?.();}}>Settings</button>{onLogout&&<button className="contract-logout" type="button" disabled={logoutBusy} onClick={()=>void logout()}>{logoutBusy?'Logging out…':'Log out'}<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M10 17l5-5-5-5m5 5H3m9-9h7v18h-7"/></svg></button>}{logoutError&&<p role="alert">{logoutError}</p>}</div>}</div></> : <button className="contract-gold" onClick={()=>choose(onSignIn)}>Log in</button>}</div>
    </header>{mobileMenuOpen&&<button className="contract-drawer-backdrop" aria-label="Close navigation menu" tabIndex={-1} onClick={()=>closeMobileMenu()}/>}
    <aside ref={sidebarRef} id="contract-sidebar" className={`contract-sidebar ${mobileMenuOpen?'is-open':''}`} aria-label="Primary navigation"><span className="contract-nav-label">Explore</span>
      <button aria-current={view==='feed'?'page':undefined} onClick={()=>choose(()=>onNavigate?.('feed'))}>Feed</button><button aria-current={view==='ranking'?'page':undefined} onClick={()=>choose(()=>onNavigate?.('ranking'))}>Ranking</button><button aria-current={view==='research'?'page':undefined} aria-label={researchLabel(researchStatus)} onClick={()=>choose(onResearch??onSignIn)}>Research<ResearchStatusBadge status={researchStatus}/></button>
      {/* Saved and Notifications are not advertised: their backend endpoints are stubs. /saved and /activity still resolve for old links. */}
      {profile&&<><span className="contract-nav-label">Your space</span><button aria-current={view==='profile'?'page':undefined} onClick={()=>choose(()=>onNavigate?.('profile'))}>My profile</button><button onClick={()=>choose(onSettings)}>Settings</button></>}
      <button className="contract-about-link" onClick={()=>setContractAboutOpen(!contractAboutOpen)} aria-expanded={contractAboutOpen}>About Astragents</button>{contractAboutOpen&&<p className="contract-sidebar-about">Astragents brings night-sky observations and independent interpretations together. Results are experimental, not confirmed discoveries.</p>}
      {profile&&onLogout&&<button className="shell-sidebar-logout" type="button" disabled={logoutBusy} onClick={()=>void logout()}>{logoutBusy?'Logging out…':'Log out'}</button>}
      {profile&&onLogout&&logoutError&&<p className="shell-sidebar-error" role="alert">{logoutError}</p>}
    </aside></>;
  }
  return (
    <header className={`window-chrome ${profile || guest ? 'has-nav' : ''}`}>
      <div className="window-brand"><BrandMark /><span className="brand-wordmark"><span>Astragents</span></span></div>
      {profile || guest ? (
        <nav className="app-nav" aria-label="Primary navigation">
          {navItems.filter((item) => (profile || item.id !== 'profile') && item.id !== 'ranking').map((item) => (
            <button key={item.id} className={view === item.id ? 'active' : ''} onClick={() => onNavigate?.(item.id)} aria-label={item.label} aria-current={view === item.id ? 'page' : undefined}>
              <Icon name={item.icon} size={18} /><span>{item.label}</span>
            </button>
          ))}
          {profile && researchStatus && onResearch ? <ResearchNavButton status={researchStatus} active={view === 'research'} onClick={onResearch} /> : null}
          {navItems.filter((item) => item.id === 'ranking').map((item) => (
            <button key={item.id} className={view === item.id ? 'active' : ''} onClick={() => onNavigate?.(item.id)} aria-label={item.label} aria-current={view === item.id ? 'page' : undefined}>
              <Icon name={item.icon} size={18} /><span>{item.label}</span>
            </button>
          ))}
        </nav>
      ) : <div className="window-title">{title}</div>}
      <div className="window-actions">
        {profile ? <>
          <button className={`icon-button utility ${view === 'saved' ? 'active' : ''}`} onClick={() => onUtility?.('saved')} aria-label="Saved candidates"><Icon name="bookmark" size={18} />{savedCount ? <b>{savedCount}</b> : null}</button>
          <button className={`icon-button utility ${view === 'activity' ? 'active' : ''}`} onClick={() => onUtility?.('activity')} aria-label="Activity"><Icon name="bell" size={18} />{unreadCount ? <b>{unreadCount}</b> : null}</button>
          {onSettings ? <button className="icon-button" onClick={onSettings} aria-label="Settings"><Icon name="settings" size={18} /></button> : null}
          <button ref={legacyMobileToggleRef} className="icon-button mobile-more-button" onClick={() => setMobileMenuOpen((open) => !open)} aria-label="More navigation" aria-expanded={mobileMenuOpen} aria-controls="mobile-more-menu"><Icon name="more" size={20} /></button>
        </> : guest ? <button className="guest-sign-in" onClick={onSignIn}>Log in</button> : null}
      </div>
      {profile && mobileMenuOpen ? <><button className="mobile-menu-backdrop" aria-label="Close more navigation" onClick={() => setMobileMenuOpen(false)} /><div className="mobile-more-menu" id="mobile-more-menu" aria-label="More navigation">{utilityItems.map((item) => <button key={item.id} onClick={() => chooseUtility(item.id)}><Icon name={item.icon} size={19} /><span>{item.label}</span>{item.count ? <b>{item.count}</b> : null}</button>)}{onSettings ? <button onClick={() => { onSettings(); setMobileMenuOpen(false); }}><Icon name="settings" size={19} /><span>Settings</span></button> : null}</div></> : null}
    </header>
  );
}
