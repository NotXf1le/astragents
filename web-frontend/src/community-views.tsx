import type { CloudPublicEvidence } from '../../shared/cloud-api';
import type {
  CommunityDataFreshness,
  CommunityPort,
  FeedPost,
  ProfileIdentity,
  PublicProfileSnapshot,
  Result,
  ResultStatus,
  SavedResultKey,
} from './app-contracts';
import { OfflineFreshnessNotice, useCommunityContent } from './community-context';
import {
  Icon,
  Modal,
  OrbitalAvatar,
  PrimaryButton,
  ResultsGrid,
  StatusPill,
  resultRenderKey,
  savedResultKey,
} from './ui-primitives';
import { WebPublications, WebPublicationTile, WebPublicationStatus, WebPublicationPagination, navigateInApp, selectedPublicationId, useWebPublications } from './WebPublications';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

export function EvidenceModal({ object, post, onClose }: { object?: string; post?: FeedPost; onClose: () => void }) {
  const packetId = post?.packetId ?? object ?? 'COMMUNITY DEMO';
  const publicEvidence = post?.publicEvidence;
  const evidenceResults = publicEvidence ? [
    { source: 'REPORT', result: `Immutable report ${publicEvidence.reportSha256.slice(0, 12)}…`, state: 'neutral' },
    {
      source: 'TRIGGER',
      result: `ZTF alert ${publicEvidence.triggerCandid} · JD ${publicEvidence.triggerJd}`,
      state: 'neutral',
    },
    {
      source: 'IMAGES',
      result: `${publicEvidence.images.length} packet-bound ZTF image${publicEvidence.images.length === 1 ? '' : 's'}`,
      state: publicEvidence.images.length ? 'neutral' : 'limited',
    },
  ] : [];
  return (
    <Modal onClose={onClose} title={`Evidence package for ${packetId}`} className="evidence-modal" insetScroll><div className="modal-step">EVIDENCE PACKAGE</div><h2>{packetId}</h2>{publicEvidence ? <PublicEvidenceImageStrip compact object={post?.object ?? object ?? packetId} evidence={publicEvidence} /> : <p>The public evidence artifact is not available in this view. No measurements or verification claims are being inferred.</p>}<div className="evidence-list">{evidenceResults.map((item, index) => <div className={item.state} key={`${item.source}-${index}`}><Icon name={item.state === 'limited' ? 'clock' : item.state === 'neutral' ? 'link' : 'check'} size={16} /><span>{item.source}</span><strong>{item.result}</strong></div>)}</div><p>{publicEvidence ? 'Astragents verifies the packet identity and published image bytes. The scientific label is an AI-generated agent result, not an astronomical confirmation.' : 'AI-generated result. It is evidence for review, not an astronomical confirmation.'}</p></Modal>
  );
}

function PublicEvidenceImageStrip({ compact = false, object, evidence }: { compact?: boolean; object: string; evidence: CloudPublicEvidence }) {
  const latestEpoch = evidence.images.reduce<string | null>(
    (latest, image) => latest === null || image.epochId > latest ? image.epochId : latest,
    null,
  );
  const latest = evidence.images.filter((image) => image.epochId === latestEpoch);
  const preferredDifference = latest.find((image) => image.plane === 'difference_annotated')
    ?? latest.find((image) => image.plane === 'difference');
  const planes = [
    {
      plane: 'science',
      label: 'science',
      image: latest.find((image) => image.plane === 'science'),
    },
    {
      plane: 'template',
      label: 'reference',
      image: latest.find((image) => image.plane === 'template'),
    },
    {
      plane: 'difference',
      label: 'difference',
      image: preferredDifference,
    },
  ] as const;
  return <div className={`image-strip ${compact ? 'compact' : ''}`}>{planes.map(({ plane, label, image }) => <figure className={image ? '' : 'unavailable'} key={plane}>{image ? <img src={image.url} alt={`Published ${plane} cutout for ${object}`} /> : <div className="image-strip-unavailable" role="img" aria-label={`Published ${plane} cutout unavailable for ${object}`}><Icon name="grid" size={22} /><span>Unavailable</span></div>}<figcaption>{label}</figcaption></figure>)}</div>;
}

function useLocationSearch(): string {
  const [search, setSearch] = useState(() => typeof window !== 'undefined' ? window.location.search : '');
  useEffect(() => {
    const sync = () => setSearch(window.location.search);
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  return search;
}

function PageTitle({ title, description }: { title: string; description: string }) {
  return <header className="community-page-title"><h1>{title}</h1><p>{description}</p></header>;
}

function EmptyState({ icon, title, copy, action, live = false }: { icon: Parameters<typeof Icon>[0]['name']; title: string; copy: string; action?: ReactNode; live?: boolean }) {
  return <section className="social-empty community-empty" {...(live ? { 'aria-live': 'polite' as const } : {})}><Icon name={icon} size={36} /><h2>{title}</h2><p>{copy}</p>{action}</section>;
}

export function CommunityFeed({ onEmptyAction, emptyActionLabel }: {
  onEmptyAction?: () => void;
  emptyActionLabel?: string;
}) {
  const selectedId = selectedPublicationId(useLocationSearch());
  const publications = useWebPublications(undefined,{selectedId});
  return (
    <main className="community-main feed-main view-enter">
      {selectedId
        ? <header className="community-page-title feed-selected-head"><a className="feed-back-link" href="/feed" onClick={(event) => navigateInApp('/feed', event)}><span aria-hidden="true">←</span> All results</a><h1>Published result</h1></header>
        : <PageTitle title="Feed" description="Verdicts published by participants' research agents." />}
      <WebPublicationStatus status={publications.status} />
      {selectedId && publications.status === 'ready' && !publications.items.some(post => post.id === selectedId) &&
        <p role="status" className="community-availability-notice">This published result is unavailable.</p>}
      <WebPublications items={publications.items} selectedId={selectedId} hasMore={!!publications.nextCursor} renderAvatar={(palette, author, authorId) => <OrbitalAvatar palette={palette} seed={authorId ?? author} size={26} />} />
      {!selectedId&&<WebPublicationPagination state={publications}/>}
      {!selectedId && publications.status === 'ready' && !publications.items.length && !publications.nextCursor &&
        <EmptyState icon="feed" title="No public results yet." copy="Results published by participants' research agents will appear here." action={onEmptyAction && emptyActionLabel ? <PrimaryButton onClick={onEmptyAction} icon={<Icon name="arrow" size={18} />}>{emptyActionLabel}</PrimaryButton> : null} />}
    </main>
  );
}

type RankedLeader = ReturnType<typeof useCommunityContent>['leaderboard'][number] & { displayRank: number };

function withDisplayRanks(leaders: ReturnType<typeof useCommunityContent>['leaderboard']): RankedLeader[] {
  const ranked: RankedLeader[] = [];
  leaders.forEach((leader, index) => {
    const previous = ranked[index - 1];
    const tied = previous && previous.score === leader.score && previous.results === leader.results;
    ranked.push({ ...leader, displayRank: tied ? previous.displayRank : leader.rank });
  });
  return ranked;
}

const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;

export function Leaderboard({ currentProfile, onOpenProfile, onEmptyAction, emptyActionLabel }: { currentProfile?: ProfileIdentity; onOpenProfile: (identity: ProfileIdentity) => void; onEmptyAction?: () => void; emptyActionLabel?: string }) {
  const community = useCommunityContent();
  const leaders = community.leaderboard;
  const unavailable = !leaders.length && (community.availabilityIssues??[]).some(issue=>issue==='PUBLIC_RESULTS_UNAVAILABLE'||issue==='SOME_PUBLIC_RESULTS_UNAVAILABLE');
  const ranked = withDisplayRanks(leaders);
  const topThree = ranked.slice(0, 3);
  const podium = topThree.length === 3 ? [topThree[1]!, topThree[0]!, topThree[2]!] : topThree;
  const rest = ranked.slice(3);
  const openLeader = (leader: RankedLeader) => onOpenProfile({ handle: leader.handle, name: leader.name, palette: leader.palette, ...(leader.avatarSeed ? { avatarSeed: leader.avatarSeed } : {}) });
  return (
    <main className="community-main ranking-main view-enter">
      <PageTitle title="Ranking" description="Contributors ranked by independent support for their published results." />
      {leaders.length ? <><section className={`leader-podium podium-count-${podium.length}`} aria-label="Top contributors">{podium.map((leader) => {
        const isCurrent = leader.handle === currentProfile?.handle;
        const isFirst = leader.displayRank === 1;
        return <button className={`podium-person ${isFirst ? 'podium-1' : `podium-place-${leader.displayRank}`} ${isCurrent ? 'is-current' : ''}`} aria-label={`Open profile ${leader.handle}${isCurrent ? ' (you)' : ''}, rank ${leader.displayRank}`} key={leader.handle} onClick={() => openLeader(leader)}><div className="podium-rank">{leader.displayRank}</div><OrbitalAvatar palette={leader.palette} seed={leader.avatarSeed ?? leader.handle} size={isFirst ? 112 : 88} /><strong>{leader.handle}{isCurrent ? <em className="podium-you">You</em> : null}</strong><span>{leader.score.toLocaleString()} impact · {plural(leader.results, 'result')}</span></button>;
      })}</section>
      {rest.length>0&&<section className="ranking-list" aria-label="Leaderboard"><div className="ranking-list-head" aria-hidden="true"><span>Rank</span><span>Contributor</span><span className="ranking-head-contribution">Contribution</span><span className="ranking-head-impact">Impact</span></div>{rest.map((leader) => {
        const isCurrent = leader.handle === currentProfile?.handle;
        return <article className={`ranking-row ${isCurrent ? 'is-current' : ''}`} key={`${leader.rank}-${leader.handle}`}><div className="ranking-position" aria-label={`Rank ${leader.displayRank}`}>{leader.displayRank}</div><button className="ranking-person" aria-label={`Open profile ${leader.handle}`} onClick={() => openLeader(leader)}><OrbitalAvatar palette={leader.palette} seed={leader.avatarSeed ?? leader.handle} size={48} /><span className="ranking-identity"><strong>{leader.handle}{isCurrent ? <em>YOU</em> : null}</strong><span>{leader.name}</span></span></button><div className="ranking-metrics"><span><strong>{leader.results.toLocaleString()}</strong> {leader.results === 1 ? 'result' : 'results'}</span><span><strong>{leader.supported.toLocaleString()}</strong> {leader.supported === 1 ? 'support' : 'supports'}</span></div><div className="ranking-score"><strong>{leader.score.toLocaleString()}</strong><small>impact</small></div></article>;
      })}</section>}<p className="ranking-footnote">Impact measures independent support for published results.</p></> : unavailable
        ? <EmptyState icon="rank" title="Ranking is temporarily unavailable." copy="The ranking could not be loaded right now." action={<PrimaryButton onClick={() => window.location.reload()} icon={<Icon name="refresh" size={18} />}>Retry</PrimaryButton>} />
        : <EmptyState icon="rank" title="No ranking data yet." copy="The ranking starts when the first verified result is published." action={onEmptyAction && emptyActionLabel ? <PrimaryButton onClick={onEmptyAction} icon={<Icon name="arrow" size={18} />}>{emptyActionLabel}</PrimaryButton> : null} />}
    </main>
  );
}

export function CandidatePage({ candidate, profile, isSaved, onBack, onSave, onShare, onEvidence, onOpenProfile, onOpenRound }: {
  candidate: FeedPost;
  profile?: ProfileIdentity;
  isSaved: boolean;
  onBack: () => void;
  onSave: () => void;
  onShare: () => void;
  onEvidence: () => void;
  onOpenProfile: (identity: ProfileIdentity) => void;
  onOpenRound?: (roundId: string) => void;
}) {
  const decisions = candidate.analyses ?? [];
  const selectedAnalysis = candidate.selectedAnalysisId
    ? decisions.find((analysis) => analysis.id === candidate.selectedAnalysisId)
    : undefined;
  const completedCount = candidate.supported ?? 0;
  const communityState = candidate.resultState ?? 'COLLECTING';
  const breakdownEntries = (Object.entries(candidate.resultBreakdown ?? {}) as Array<[ResultStatus, number]>)
    .filter(([, count]) => Number(count) > 0)
    .sort((left, right) => right[1] - left[1]);
  const publicSummary = candidate.publicSummary;
  const headline = publicSummary?.primaryHypothesis
    ?? (selectedAnalysis ? `${selectedAnalysis.result} in this independent analysis.` : candidate.summary);
  const explanation = publicSummary?.nextTest
    ? publicSummary.nextTest
    : candidate.caption;
  return (
    <main className="candidate-main view-enter">
      <button className="back-button" onClick={onBack}><Icon name="back" size={18} />Back</button>
      <OfflineFreshnessNotice freshness={[candidate.freshness]} />
      <header className="candidate-object-header">
        <div className="candidate-object-heading"><h1>{candidate.object}</h1><p><button type="button" onClick={() => onOpenProfile({ handle: candidate.author, name: candidate.name, palette: candidate.palette })}>Analysis by @{candidate.author}</button>{candidate.foundingAnalysisInvalidated ? ' · Founding analysis withdrawn' : ''}</p></div>
        <div className="candidate-object-actions"><StatusPill status={candidate.status} /><button className={`round-action candidate-bookmark-action ${isSaved ? 'active' : ''}`} onClick={onSave} aria-label={!profile ? 'Sign in to save candidate' : isSaved ? 'Remove saved candidate' : 'Save candidate'} aria-pressed={profile ? isSaved : undefined}><Icon name="bookmark" size={18} /></button><button className="round-action candidate-share-action" onClick={onShare} aria-label="Share candidate"><Icon name="share" size={18} /></button></div>
        {onOpenRound && candidate.rounds && candidate.rounds.length > 1 ? <label className="candidate-round-selector">Round <select value={candidate.currentRoundId ?? ''} onChange={(event) => onOpenRound(event.target.value)} aria-label="Select research round">{candidate.rounds.map((round, index) => <option value={round.id} key={round.id}>{index === 0 ? 'Current round' : `Round ${candidate.rounds!.length - index}`} · {round.acceptedSubmissionCount} analyses</option>)}</select></label> : null}
      </header>
      <section className="candidate-hero object-overview">
        <div className="candidate-visual">{candidate.publicEvidence ? <PublicEvidenceImageStrip object={candidate.object} evidence={candidate.publicEvidence} /> : candidate.image ? <img src={candidate.image} alt={`Difference cutout for ${candidate.object}`} /> : <div className="candidate-image-unavailable" role="img" aria-label={`No public cutout is available for ${candidate.object}`}><Icon name="grid" size={36} /><span>Public cutout unavailable</span></div>}</div>
        <div className="candidate-summary">
          <span className="candidate-summary-kicker">AI assessment</span>
          <h2>{headline}</h2>
          <p>{publicSummary?.nextTest&&<strong>Next check: </strong>}{explanation}</p>
          {publicSummary?.missingEvidence.length ? <details className="candidate-missing-evidence"><summary>Evidence limitations</summary><ul>{publicSummary.missingEvidence.map(code=><li key={code}>{code==='CATALOG_CONTEXT_NOT_AVAILABLE_AS_OF_TRIGGER'?'Catalog context at the observation time was unavailable':(/^[A-Z0-9_]+$/.test(code)?code.toLowerCase().replaceAll('_',' ').replace(/^./,c=>c.toUpperCase()):code)}</li>)}</ul><details><summary>Technical evidence codes</summary><code>{publicSummary.missingEvidence.join(' · ')}</code></details></details> : null}
          {candidate.publicEvidence ? <p className="object-observation-date">Observed {new Date((candidate.publicEvidence.triggerJd-2440587.5)*86400000).toISOString().slice(0,10)} UTC</p> : null}
          {selectedAnalysis ? <div className="candidate-personal-result"><span>{profile && selectedAnalysis.author.handle === profile.handle ? 'Your analysis' : 'Selected analysis'}</span><strong>{selectedAnalysis.result}</strong><small>Accepted {new Date(selectedAnalysis.acceptedAt).toLocaleString()}</small></div> : null}
        </div>
      </section>
      <section className="object-source-section"><a className="object-source-link" href={'https://alerce.online/object/'+encodeURIComponent(candidate.object)} target="_blank" rel="noreferrer">Light curve & catalog context in ALeRCE ↗</a></section>
      <section className="candidate-evidence-preview">
        <div className="candidate-section-title"><div><h2>Independent analyses</h2></div><button className="text-button" onClick={onEvidence}>Evidence & verification details <Icon name="arrow" size={15} /></button></div>
        {candidate.communityDetailsUnavailable
          ? <div className="candidate-analysis-overview"><small>Community details are temporarily unavailable. The accepted analysis is still preserved.</small></div>
          : <div className="candidate-analysis-overview"><div className="feed-analysis-chips">{breakdownEntries.map(([status, count], index) => <span className={index === 0 ? 'leading' : ''} key={status}>{status} · {count}</span>)}</div><small>{communityState === 'COMMUNITY CONSENSUS' ? 'Community consensus' : communityState === 'UNRESOLVED' ? 'No consensus' : `${completedCount} of 3 baseline analyses`}</small></div>
        }
        <div className="decision-list">{decisions.map((analysis) => <div key={analysis.id}><OrbitalAvatar palette={analysis.author.palette} seed={analysis.author.handle} size={38} /><span><strong>{analysis.author.handle}</strong><small>{new Date(analysis.acceptedAt).toLocaleString()}</small></span><b>{analysis.result}</b></div>)}</div>
      </section>
    </main>
  );
}

function ProfileName({ name, handle }: { name: string; handle: string }) {
  const displayName = name.trim() || handle;
  return <div className="profile-name-block"><h1>{displayName}</h1><p className="profile-handle">@{handle}</p></div>;
}

function ProfileCount({ count, singular, plural: pluralLabel }: { count: number | null; singular: string; plural: string }) {
  return <span><strong>{count === null ? '—' : count.toLocaleString()}</strong> {count === 1 ? singular : pluralLabel}</span>;
}

export function PublicProfile({ identity, loadProfile, onBack, onViewFeed, onOpenCandidate, onShare }: {
  identity: ProfileIdentity;
  loadProfile?: NonNullable<CommunityPort['loadPublicProfile']>;
  onBack: () => void;
  onViewFeed: () => void;
  onOpenCandidate: (post: FeedPost) => void;
  onShare: () => void;
}) {
  const community = useCommunityContent();
  const publications=useWebPublications(identity.handle);
  const webPublications=publications.items;
  const [requestVersion, setRequestVersion] = useState(0);
  const [remoteState, setRemoteState] = useState<
    { status: 'loading' }
    | { status: 'ready'; profile: PublicProfileSnapshot }
    | { status: 'not-found' }
    | { status: 'error' }
  >(() => loadProfile
    ? { status: 'loading' }
    : {
        status: 'ready',
        profile: {
          identity,
          stats: {
            completedCount: 0,
            consensusContributionCount: 0,
            calibrationScore: 0,
          },
        },
      });

  useEffect(() => {
    if (loadProfile) return;
    const leader = community.leaderboard.find((item) => item.handle === identity.handle);
    setRemoteState({
      status: 'ready',
      profile: {
        identity,
        stats: {
          completedCount: leader?.results ?? 0,
          consensusContributionCount: leader?.supported ?? 0,
          calibrationScore: 0,
        },
      },
    });
  }, [community, identity, loadProfile]);

  useEffect(() => {
    if (!loadProfile) return;
    let active = true;
    setRemoteState({ status: 'loading' });
    void loadProfile(identity.handle)
      .then((profile) => {
        if (!active) return;
        setRemoteState(profile ? { status: 'ready', profile } : { status: 'not-found' });
      })
      .catch(() => {
        if (active) setRemoteState({ status: 'error' });
      });
    return () => { active = false; };
  }, [identity.handle, loadProfile, requestVersion]);

  if (remoteState.status !== 'ready') {
    const loading = remoteState.status === 'loading';
    const missing = remoteState.status === 'not-found';
    return (
      <main className="public-profile-main view-enter">
        <button className="back-button" onClick={onBack}><Icon name="back" size={18} />Back</button>
        <section className="social-empty public-profile-state" aria-live="polite">
          <OrbitalAvatar palette={identity.palette} seed={identity.avatarSeed ?? identity.handle} size={92} />
          <h1>{loading ? 'Loading profile…' : missing ? 'Profile not found.' : 'Profile is temporarily unavailable.'}</h1>
          <p>{loading
            ? `Opening @${identity.handle}.`
            : missing
              ? `@${identity.handle} may have been renamed or removed.`
              : 'Astragents could not load this profile. Your place in the app is unchanged.'}</p>
          {!loading ? <div className="public-profile-state-actions">
            {remoteState.status === 'error' ? <button className="text-button" onClick={() => setRequestVersion((version) => version + 1)}>Try again</button> : null}
            <button className="text-button" onClick={onViewFeed}>View Feed</button>
          </div> : null}
        </section>
      </main>
    );
  }

  const resolved = remoteState.profile;
  const displayPosts = resolved.results
    ?? community.feed.filter((post) => post.author === resolved.identity.handle);
  const leader = community.leaderboard.find((item) => item.handle === resolved.identity.handle);
  return (
    <main className="profile-main public-profile-ready view-enter">
      <button className="back-button public-profile-back" onClick={onBack}><Icon name="back" size={18} />Back</button>
      <OfflineFreshnessNotice freshness={[resolved.freshness]} />
      <section className="profile-header own-profile-header" data-common-region="profile-header">
        <OrbitalAvatar palette={resolved.identity.palette} seed={resolved.identity.avatarSeed ?? resolved.identity.handle} size={164} />
        <div className="profile-info"><div className="profile-title-row"><ProfileName name={resolved.identity.name} handle={resolved.identity.handle} /><button className="icon-button profile-share" onClick={onShare} aria-label={`Copy link to @${resolved.identity.handle}`}><Icon name="share" size={17} /></button></div><div className="profile-stats"><ProfileCount count={publications.status==='ready'||publications.status==='stale'?Math.max(resolved.stats.completedCount,displayPosts.length+webPublications.length):null} singular="published result" plural="published results" /><ProfileCount count={resolved.stats.consensusContributionCount} singular="support" plural="supports" /><span><strong>{(leader?.rank ?? resolved.stats.rank) ? `#${leader?.rank ?? resolved.stats.rank}` : '—'}</strong> rank</span></div></div>
      </section>
      <div className="profile-publication-status"><WebPublicationStatus status={publications.status}/></div>
      {(displayPosts.length>0||webPublications.length>0||(publications.status==='ready'&&!publications.nextCursor))&&<ResultsGrid
        results={displayPosts}
        additionalTiles={webPublications.map(publication=><WebPublicationTile key={publication.id} publication={publication}/>)}
        onOpen={onOpenCandidate}
        emptyTitle="No published results yet."
        emptyCopy="Published research from this contributor will appear here."
        emptyActionLabel="View Feed"
        onEmptyAction={onViewFeed}
      />}
      <WebPublicationPagination state={publications}/>
    </main>
  );
}

export function SavedView({ posts, freshness, onOpen, onRemove, onBrowse }: { posts: FeedPost[]; freshness?: CommunityDataFreshness; onOpen: (post: FeedPost) => void; onRemove: (id: SavedResultKey) => void; onBrowse: () => void }) {
  return (
    <main className="utility-main saved-main view-enter"><OfflineFreshnessNotice freshness={[freshness, ...posts.map((post) => post.freshness)]} /><h1 className="sr-only">Saved</h1>{posts.length ? <section className="saved-grid">{posts.map((post) => <article key={resultRenderKey(post)}><button className="saved-image" onClick={() => onOpen(post)} aria-label={`Open saved candidate ${post.object}`}>{post.image ? <img src={post.image} alt={`Difference cutout for ${post.object}`} /> : <span className="result-image-unavailable" aria-hidden="true"><Icon name="grid" size={28} /></span>}<StatusPill status={post.status} /></button><div><button onClick={() => onOpen(post)}><strong>{post.object}</strong><span>{post.author}</span></button><button className="icon-button saved-remove" onClick={() => onRemove(savedResultKey(post))} aria-label={`Remove ${post.object} from saved candidates`}><Icon name="bookmark" size={19} /></button></div></article>)}</section> : <EmptyState icon="bookmark" title="No saved candidates yet." copy="Candidates you save will appear here." action={<PrimaryButton onClick={onBrowse} icon={<Icon name="arrow" size={18} />}>Browse Feed</PrimaryButton>} />}</main>
  );
}

export function CandidateRouteState({ status, onBack }: {
  status: 'loading' | 'not-found' | 'error';
  onBack: () => void;
}) {
  return (
    <main className="utility-main view-enter">
      <EmptyState
        live
        icon={status === 'loading' ? 'refresh' : 'grid'}
        title={status === 'loading' ? 'Loading result…' : status === 'not-found' ? 'Result not found.' : 'Result is temporarily unavailable.'}
        copy={status === 'loading' ? 'Opening the published result.' : 'Return to Feed without losing the rest of your session.'}
        action={status !== 'loading' ? <PrimaryButton onClick={onBack} icon={<Icon name="arrow" size={18} />}>View Feed</PrimaryButton> : null}
      />
    </main>
  );
}

export function ProfileView({ profile, publicResults, onEdit, onShare, onOpenPublicResult, onViewFeed, onViewResearch }: {
  profile: ProfileIdentity;
  publicResults: Result[];
  onEdit?: () => void;
  onShare?: () => void;
  onOpenPublicResult: (result: Result) => void;
  onViewFeed: () => void;
  onViewResearch?: () => void;
}) {
  const community = useCommunityContent();
  const publications=useWebPublications(profile.handle);
  const webPublications=publications.items;
  const currentLeader = community.leaderboard.find((leader) => leader.handle === profile.handle);
  const statistics = useMemo(() => ({
    tasks: Math.max(community.currentUser?.completedCount??0,publicResults.length+webPublications.length),
    secondary: community.currentUser?.consensusContributionCount
      ?? publicResults.reduce((total, result) => total + (result.supported ?? 0), 0),
    rank: community.currentUser?.rank ?? currentLeader?.rank ?? null,
  }), [community.currentUser, currentLeader?.rank, publicResults,webPublications.length]);
  return (
    <main className="profile-main view-enter">
      <section className="profile-header own-profile-header" data-common-region="profile-header"><OrbitalAvatar palette={profile.palette} seed={profile.avatarSeed ?? profile.handle} size={164} /><div className="profile-info"><div className="profile-title-row"><ProfileName name={profile.name} handle={profile.handle} />{onEdit ? <button className="edit-profile" onClick={onEdit}><Icon name="edit" size={15} />Edit profile</button> : null}{onShare ? <button className="icon-button profile-share" onClick={onShare} aria-label={`Copy link to @${profile.handle}`}><Icon name="share" size={17} /></button> : null}</div><div className="profile-stats"><ProfileCount count={publications.status==='ready'||publications.status==='stale'?statistics.tasks:null} singular="published result" plural="published results" /><ProfileCount count={statistics.secondary} singular="support" plural="supports" /><span><strong>{statistics.rank === null ? '—' : `#${statistics.rank}`}</strong> rank</span></div></div></section>
      <div className="profile-publication-status"><WebPublicationStatus status={publications.status}/></div>
      {(publicResults.length>0||webPublications.length>0||(publications.status==='ready'&&!publications.nextCursor))&&<ResultsGrid
        results={publicResults}
        additionalTiles={webPublications.map(publication=><WebPublicationTile key={publication.id} publication={publication}/>)}
        onOpen={onOpenPublicResult}
        emptyTitle="No published results yet."
        emptyCopy={onViewResearch?"Private investigations are available in Research.":"Published results appear here."}
        emptyActionLabel={onViewResearch?"Open Research":"View Feed"}
        onEmptyAction={onViewResearch??onViewFeed}
      />}
      <WebPublicationPagination state={publications}/>
    </main>
  );
}
