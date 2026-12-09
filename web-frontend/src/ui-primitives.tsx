import type { FeedPost, Result, ResultStatus, SavedResultKey } from './app-contracts';
import { useEffect, useId, useMemo, useRef } from 'react';
import { avatarDataUri } from 'agent-avatars';
import type { CSSProperties, ReactNode } from 'react';

export const ERROR_TOAST_TIMEOUT_MS = 60_000;

export function resultRenderKey(result: Pick<Result, 'id' | 'publicResultId' | 'analysisId'>): string {
  if (!result.publicResultId) return `local:${result.id}`;
  return result.analysisId
    ? `${result.publicResultId}:analysis:${result.analysisId}`
    : result.publicResultId;
}

export function savedResultKey(post: FeedPost): SavedResultKey {
  return post.publicResultId ?? post.id;
}

export const HANDLE_PATTERN = /^[a-z0-9_]{3,24}$/;

const FOCUSABLE_SELECTOR = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])';

export const palettes = [
  ['#f5df52', '#f3a623', '#84cbb7'],
  ['#ff765c', '#7148db', '#ffd85f'],
  ['#59c8b4', '#f6d44f', '#1c746b'],
  ['#c5a8ff', '#5b63d8', '#ff8768'],
  ['#f1a1b4', '#ef6f56', '#243043'],
  ['#91d4c8', '#b7e26b', '#f4dd74'],
];

export function Icon({ name, size = 20 }: { name: 'arrow' | 'settings' | 'grid' | 'play' | 'stop' | 'check' | 'close' | 'more' | 'edit' | 'spark' | 'feed' | 'rank' | 'user' | 'bookmark' | 'bell' | 'queue' | 'share' | 'back' | 'clock' | 'link' | 'external' | 'copy' | 'plus' | 'download' | 'refresh' | 'logout' | 'lock' | 'coin' | 'trash'; size?: number }) {
  const props = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  if (name === 'arrow') return <svg {...props}><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
  if (name === 'back') return <svg {...props}><path d="M19 12H5m6-6-6 6 6 6" /></svg>;
  if (name === 'settings') return <svg {...props}><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.1A1.7 1.7 0 0 0 8.5 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3v-4h.1A1.7 1.7 0 0 0 4.6 8.5a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.1A1.7 1.7 0 0 0 15.5 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.12.37.33.7.6 1 .3.3.68.48 1.1.5h.1v4h-.1a1.7 1.7 0 0 0-1.7.5Z"/></svg>;
  if (name === 'grid') return <svg {...props}><rect x="4" y="4" width="6" height="6"/><rect x="14" y="4" width="6" height="6"/><rect x="4" y="14" width="6" height="6"/><rect x="14" y="14" width="6" height="6"/></svg>;
  if (name === 'play') return <svg {...props}><path d="M8 5v14l11-7Z" /></svg>;
  if (name === 'stop') return <svg {...props}><rect x="7" y="7" width="10" height="10" rx="1" /></svg>;
  if (name === 'check') return <svg {...props}><path d="m5 12 4 4L19 6" /></svg>;
  if (name === 'close') return <svg {...props}><path d="M6 6l12 12M18 6 6 18" /></svg>;
  if (name === 'more') return <svg {...props}><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/></svg>;
  if (name === 'edit') return <svg {...props}><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg>;
  if (name === 'feed') return <svg {...props}><path d="M9 4H6a2 2 0 0 0-2 2v3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/><path d="m12 8.5.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9Z"/></svg>;
  if (name === 'rank') return <svg {...props}><path d="M8 21h8M12 17v4"/><path d="M7 4h10v4a5 5 0 0 1-10 0Z"/><path d="M7 6H4v1a4 4 0 0 0 4 4M17 6h3v1a4 4 0 0 1-4 4"/></svg>;
  if (name === 'user') return <svg {...props}><circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>;
  if (name === 'bookmark') return <svg {...props}><path d="M7 4h10v16l-5-3-5 3Z"/></svg>;
  if (name === 'bell') return <svg {...props}><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg>;
  if (name === 'queue') return <svg {...props}><path d="M6 6h14M6 12h14M6 18h10"/><circle cx="3" cy="6" r=".8" fill="currentColor" stroke="none"/><circle cx="3" cy="12" r=".8" fill="currentColor" stroke="none"/><circle cx="3" cy="18" r=".8" fill="currentColor" stroke="none"/></svg>;
  if (name === 'share') return <svg {...props}><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.9 7.6-4.7M8.2 13.1l7.6 4.7"/></svg>;
  if (name === 'clock') return <svg {...props}><circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/></svg>;
  if (name === 'link') return <svg {...props}><path d="M9.6 14.4 8 16a3.5 3.5 0 0 1-5-5l2.4-2.4a3.5 3.5 0 0 1 5 0"/><path d="m14.4 9.6 1.6-1.6a3.5 3.5 0 0 1 5 5l-2.4 2.4a3.5 3.5 0 0 1-5 0"/><path d="m8.8 15.2 6.4-6.4"/></svg>;
  if (name === 'external') return <svg {...props}><path d="M14 5h5v5M19 5l-8 8"/><path d="M18 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>;
  if (name === 'copy') return <svg {...props}><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>;
  if (name === 'plus') return <svg {...props}><path d="M12 5v14M5 12h14"/></svg>;
  if (name === 'download') return <svg {...props}><path d="M12 3v12m-5-5 5 5 5-5"/><path d="M5 20h14"/></svg>;
  if (name === 'refresh') return <svg {...props}><path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M18.4 9A7 7 0 0 0 6.2 6.2L4 9m16 6-2.2 2.8A7 7 0 0 1 5.6 15"/></svg>;
  if (name === 'logout') return <svg {...props}><path d="M10 17l5-5-5-5m5 5H3m9-9h7v18h-7"/></svg>;
  if (name === 'lock') return <svg {...props}><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>;
  if (name === 'coin') return <svg {...props}><circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.2c-.5-.8-1.5-1.2-2.8-1.2-1.6 0-2.8.8-2.8 2s1.2 1.7 2.8 2 2.8.8 2.8 2-1.2 2-2.8 2c-1.3 0-2.3-.4-2.8-1.2M12 6.5V8m0 8v1.5"/></svg>;
  if (name === 'trash') return <svg {...props}><path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3"/></svg>;
  return <svg {...props}><path d="m12 3 1.6 5.2L19 10l-5.4 1.8L12 17l-1.6-5.2L5 10l5.4-1.8Z"/></svg>;
}

export function contractUI() { return typeof document !== 'undefined' && document.documentElement.classList.contains('astragents-cloud-theme'); }

export function BrandMark() {
  return <img className="brand-logo" src={contractUI() ? '/assets/astragents-orbit.webp' : '/assets/astragents-logo-horizontal.svg'} alt="" aria-hidden="true" />;
}

const avatarPaletteIds = ['sand', 'coral', 'aqua', 'violet', 'rose', 'mint'];
const avatarSwatchColors: Record<string, string> = { sand: '#f7e59c', coral: '#fabaa8', aqua: '#9dedf1', violet: '#d4b3f4', rose: '#f7bac4', mint: '#b1f1da' };
/** Background colour of the light agent-avatars palette for a stored profile palette. */
export function avatarSwatchColor(palette: readonly string[] | undefined): string {
  return avatarSwatchColors[avatarPaletteFor(palette)] ?? avatarSwatchColors.coral!;
}
export function avatarPaletteFor(palette: readonly string[] | undefined): string {
  const key = (palette ?? []).join('-').toLowerCase();
  const index = palettes.findIndex((choice) => choice.join('-').toLowerCase() === key);
  return index >= 0 ? avatarPaletteIds[index]! : 'auto';
}
export function avatarSource(seed: string, palette: readonly string[] | undefined, size: number): string {
  try { return avatarDataUri(seed || 'astragents', { namespace: 'astragents/profiles', theme: 'light', size: Math.max(16, Math.min(512, Math.round(size * 2))), palette: avatarPaletteFor(palette) }); }
  catch { return avatarDataUri(seed || 'astragents', { namespace: 'astragents/profiles', theme: 'light', size: Math.max(16, Math.min(512, Math.round(size * 2))) }); }
}
export function OrbitalAvatar({ palette, seed, size = 152, active = false }: { palette: string[]; seed?: string; size?: number; active?: boolean }) {
  const style = { '--avatar-size': `${size}px` } as CSSProperties;
  const src = useMemo(() => avatarSource(seed ?? palette.join('-'), palette, size), [seed, palette, size]);
  return (
    <div aria-hidden="true" className={`avatar-shell agent-avatar ${active ? 'is-active' : ''}`} style={style}>
      <img className="agent-avatar-image" src={src} alt="" width={size} height={size} decoding="async" draggable={false} />
    </div>
  );
}

export function PrimaryButton({ children, onClick, disabled = false, icon, className = '', type = 'button', ariaLabel, ariaPressed }: { children: ReactNode; onClick?: () => void; disabled?: boolean; icon?: ReactNode; className?: string; type?: 'button' | 'submit'; ariaLabel?: string; ariaPressed?: boolean }) {
  return <button type={type} className={`primary-button ${className}`} onClick={onClick} disabled={disabled} aria-label={ariaLabel} aria-pressed={ariaPressed}><span>{children}</span>{icon}</button>;
}

export function StatusPill({ status }: { status: ResultStatus }) {
  const className = status === 'FOLLOW-UP CANDIDATE' ? 'follow-up' : status.toLowerCase().replaceAll(' ', '-');
  return <span className={`status-pill status-${className}`}>{status}</span>;
}

export function ResultsGrid<T extends Result>({ results, onOpen, emptyTitle, emptyCopy, emptyActionLabel, onEmptyAction, additionalTiles }: {
  results: T[];
  additionalTiles?: ReactNode[];
  onOpen: (result: T) => void;
  emptyTitle?: string;
  emptyCopy?: string;
  emptyActionLabel?: string;
  onEmptyAction?: () => void;
}) {
  const guidedEmptyState = Boolean(emptyTitle && emptyCopy && emptyActionLabel && onEmptyAction);
  return (
    <section className="results-section" data-common-region="public-results">
      <h2 className="results-heading">Published results</h2>
      {results.length || additionalTiles?.length ? <div className="results-grid">{additionalTiles}{results.map((result) => <button className="result-tile" key={resultRenderKey(result)} onClick={() => onOpen(result)}>{result.image ? <img src={result.image} alt={`Difference cutout for ${result.object}`} /> : <span className="result-image-unavailable" aria-hidden="true"><Icon name="grid" size={28} /></span>}<span className="result-overlay"><StatusPill status={result.status} /><strong>{result.object}</strong><small>{result.historyId ? 'Result from this computer' : result.communityDetailsUnavailable ? 'Community details unavailable' : `${result.supported} independent result${result.supported === 1 ? '' : 's'}`}</small></span></button>)}</div> : guidedEmptyState ? (
        <div className="results-empty results-empty-guided">
          <div className="results-empty-copy">
            <h2>{emptyTitle}</h2>
            <p>{emptyCopy}</p>
            <button className="results-empty-action" type="button" onClick={onEmptyAction}>
              {emptyActionLabel}
              <Icon name="arrow" size={15} />
            </button>
          </div>
        </div>
      ) : <div className="results-empty"><p>Your completed results will appear here.</p></div>}
    </section>
  );
}

function isVisibleFocusTarget(element: HTMLElement): boolean {
  if (
    element.matches('[disabled], [aria-disabled="true"], [hidden], [inert]')
    || element.closest('[hidden], [inert], [aria-hidden="true"], fieldset[disabled]')
  ) return false;
  const closedDetails = element.closest<HTMLDetailsElement>('details:not([open])');
  if (closedDetails && element !== closedDetails.querySelector(':scope > summary')) return false;
  const style = window.getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  return element.getClientRects().length > 0;
}

export function Modal({ children, onClose, title, className = '', insetScroll = false, dismissible = true }: { children: ReactNode; onClose: () => void; title: string; className?: string; insetScroll?: boolean; dismissible?: boolean }) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  const titleId = useId();
  closeRef.current = onClose;
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const backdrop = backdropRef.current;
    const parent = backdrop?.parentElement;
    const backgroundSiblings = parent ? Array.from(parent.children).filter((element) => element !== backdrop && element instanceof HTMLElement) as HTMLElement[] : [];
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    backgroundSiblings.forEach((element) => { element.setAttribute('inert', ''); element.setAttribute('aria-hidden', 'true'); });
    const focusable = () => dialogRef.current
      ? Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisibleFocusTarget)
      : [];
    window.requestAnimationFrame(() => focusable()[0]?.focus());
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissible) { event.preventDefault(); closeRef.current(); return; }
      if (event.key !== 'Tab') return;
      const controls = focusable();
      if (!controls.length) { event.preventDefault(); dialogRef.current?.focus(); return; }
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', handler);
    return () => {
      document.removeEventListener('keydown', handler);
      document.body.style.overflow = previousOverflow;
      backgroundSiblings.forEach((element) => { element.removeAttribute('inert'); element.removeAttribute('aria-hidden'); });
      opener?.focus();
    };
  }, [dismissible]);
  return <div ref={backdropRef} className="modal-backdrop" onPointerDown={(event) => { if (dismissible && event.currentTarget === event.target) onClose(); }}><section ref={dialogRef} className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}><span className="sr-only" id={titleId}>{title}</span>{dismissible ? <button className="icon-button modal-close" onClick={onClose} aria-label={`Close ${title}`}><Icon name="close" size={18} /></button> : null}{insetScroll ? <div className="modal-scroll-content">{children}</div> : children}</section></div>;
}
