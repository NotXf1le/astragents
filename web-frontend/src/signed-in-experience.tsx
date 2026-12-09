import { AccountSettingsModal, EditProfileModal, RecoveryCodeModal } from './account-settings';
import { ActivityView, mapCloudActivities } from './activity-view';
import type {
  ActivityItem,
  AstragentsHost,
  CommunityDataFreshness,
  FeedPost,
  ProfileIdentity,
  Result,
  SavedResultKey,
} from './app-contracts';
import { WindowChrome } from './app-layout';
import { CommunityAvailabilityNotice, unwrapCommunityResource, useCommunityContent } from './community-context';
import {
  cancelLatestRequest,
  communityPath,
  publicProfilePath,
  updateCommunityPath,
} from './community-navigation';
import {
  CandidatePage,
  CandidateRouteState,
  CommunityFeed,
  EvidenceModal,
  Leaderboard,
  ProfileView,
  PublicProfile,
  SavedView,
} from './community-views';
import { errorMessage } from './lib/renderer-projections';
import { ResearchView } from './browser-lifecycle';
import { Icon, savedResultKey } from './ui-primitives';
import { WebResearchWorkspace, isActiveResearchJob } from './WebResearchWorkspace';
import type { WebResearchPort, WebResearchState } from './WebResearchWorkspace';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCommunityNavigation } from './use-community-navigation';
import { useToast } from './use-toast';
import { useAccountRefresh } from './use-account-refresh';
import { useAccountDialogs } from './use-account-dialogs';

const SHELL_RESEARCH_IDLE_POLL_MS = 15_000;
const SHELL_RESEARCH_ACTIVE_POLL_MS = 5_000;
const RESEARCH_DONE_FLASH_MS = 4_000;

/**
 * Cheap, shell-level research status so a running investigation is visible
 * from every view. Polling pauses while the Research view is open: the
 * workspace polls itself and reports its state through `report`.
 */
function useResearchActivity(port: WebResearchPort | undefined, paused: boolean, onFinished: () => void) {
  const [status, setStatus] = useState<'ready' | 'running' | 'done'>('ready');
  const wasActive = useRef<boolean | null>(null);
  const doneTimer = useRef<number | undefined>(undefined);
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;
  const report = useCallback((state: WebResearchState) => {
    const running = state.jobs.some(isActiveResearchJob);
    const previous = wasActive.current;
    wasActive.current = running;
    if (running) {
      if (doneTimer.current !== undefined) window.clearTimeout(doneTimer.current);
      doneTimer.current = undefined;
      setStatus('running');
      return;
    }
    if (previous === true) {
      setStatus('done');
      if (doneTimer.current !== undefined) window.clearTimeout(doneTimer.current);
      doneTimer.current = window.setTimeout(() => { doneTimer.current = undefined; setStatus('ready'); }, RESEARCH_DONE_FLASH_MS);
      onFinishedRef.current();
    } else if (doneTimer.current === undefined) {
      setStatus('ready');
    }
  }, []);
  useEffect(() => () => { if (doneTimer.current !== undefined) window.clearTimeout(doneTimer.current); }, []);
  useEffect(() => {
    if (!port || paused) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let polling = false;
    const schedule = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      if (controller.signal.aborted || document.visibilityState !== 'visible') return;
      timer = window.setTimeout(() => void poll(), wasActive.current ? SHELL_RESEARCH_ACTIVE_POLL_MS : SHELL_RESEARCH_IDLE_POLL_MS);
    };
    const poll = async () => {
      if (polling || controller.signal.aborted || document.visibilityState !== 'visible') return;
      polling = true;
      try {
        const state = await port.load(controller.signal);
        if (!controller.signal.aborted) report(state);
      } catch {
        // Shell status is best-effort; the Research view reports errors.
      } finally {
        polling = false;
        schedule();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void poll();
      else if (timer !== undefined) { window.clearTimeout(timer); timer = undefined; }
    };
    document.addEventListener('visibilitychange', onVisibility);
    // Right after leaving Research the workspace has just reported fresh state.
    if (wasActive.current === null) void poll();
    else schedule();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [paused, port, report]);
  return { status, report };
}

export function Profile({ host, profile, onUpdateProfile }: {
  host: AstragentsHost;
  profile: ProfileIdentity;
  onUpdateProfile: (profile: ProfileIdentity) => Promise<void>;
}) {

  const community = useCommunityContent();
  const accountActions = host.account.actions;
  const [, setBusy] = useState(false);
  const { toast, showToast, dismissToast } = useToast();
  const accountRefreshEpoch = useAccountRefresh();
  const { view, setView, routeSearch, returnView, selectedCandidate, selectedProfile, candidateRouteStatus, candidateRoundRequest, navigatePrimary, navigateUtility, navigateResearch, openCandidate, openCandidateRound, openPublicProfile, openProfileAnalysis } = useCommunityNavigation(host, community, profile, showToast, setBusy);
  const { settingsOpen, setSettingsOpen, settingsInitialSection, fundingRevision, setFundingRevision, editOpen, setEditOpen, rotatedRecoveryCode, openSettings, showRotatedRecoveryCode, closeRotatedRecoveryCode } = useAccountDialogs();
  const [evidencePost, setEvidencePost] = useState<FeedPost | null>(null);
  const [saved, setSaved] = useState<Set<SavedResultKey>>(() => new Set());
  const [savedPosts, setSavedPosts] = useState<FeedPost[]>([]);
  const [savedFreshness, setSavedFreshness] = useState<CommunityDataFreshness | undefined>(undefined);
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [activityFreshness, setActivityFreshness] = useState<CommunityDataFreshness | undefined>(undefined);
  const [activityThroughId, setActivityThroughId] = useState<string | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const researchActivity = useResearchActivity(host.webResearch, view === 'research', () => {
    if (viewRef.current === 'research') return;
    showToast({ message: 'Investigation finished', actionLabel: 'View report', onAction: navigateResearch });
  });
  const cloudRunnerStatus = host.webResearch ? researchActivity.status : undefined;
  const publicResults = useMemo<Result[]>(
    () => community.ownResults.map((result) => ({ ...result })),
    [community.ownResults],
  );

  useEffect(() => {
    const loadSaved = host.community.loadSavedResults;
    if (!loadSaved) {
      setSaved(new Set());
      setSavedPosts([]);
      setSavedFreshness(undefined);
      return;
    }
    // Saved is not advertised (backend stub); only load it when its route is open.
    if (view !== 'saved') return;
    let active = true;
    const syncSaved = async () => {
      const resource = unwrapCommunityResource(await loadSaved());
      const response = resource.data;
      const posts = host.community.loadResultsByIds
        ? await host.community.loadResultsByIds(response.resultIds)
        : community.feed.filter((post) => post.publicResultId && response.resultIds.includes(post.publicResultId));
      if (active) {
        setSaved(new Set(response.resultIds));
        setSavedPosts(posts);
        setSavedFreshness(resource.freshness);
      }
    };
    void syncSaved().catch((reason: unknown) => {
      if (active) showToast({ message: 'Saved candidates are unavailable: ' + errorMessage(reason), tone: 'error' });
    });
    return () => { active = false; };
  }, [accountRefreshEpoch, community.feed, host.community, view === 'saved']);

  useEffect(() => {
    const loadActivity = host.community.loadActivity;
    if (!loadActivity) {
      setActivities([]);
      setActivityThroughId(null);
      setActivityFreshness(undefined);
      return;
    }
    // Notifications are not advertised (backend stub); only load them when the route is open.
    if (view !== 'activity') return;
    let active = true;
    void loadActivity()
      .then(async (loaded) => {
        const resource = unwrapCommunityResource(loaded);
        const response = resource.data;
        if (!active) return;
        const knownPosts = [...community.feed, ...community.ownResults];
        const knownIds = new Set(knownPosts.flatMap((post) => post.publicResultId ? [post.publicResultId] : []));
        const missingIds = [...new Set(response.events.flatMap((event) => (
          'resultId' in event && !knownIds.has(event.resultId) ? [event.resultId] : []
        )))];
        const hydratedPosts = missingIds.length && host.community.loadResultsByIds
          ? await host.community.loadResultsByIds(missingIds).catch(() => [])
          : [];
        if (!active) return;
        setActivities(mapCloudActivities(response, [...knownPosts, ...hydratedPosts]));
        setActivityThroughId(response.events[0]?.id ?? null);
        setActivityFreshness(resource.freshness);
      })
      .catch((reason: unknown) => {
        if (active) showToast({ message: 'Activity is unavailable: ' + errorMessage(reason), tone: 'error' });
      });
    return () => { active = false; };
  }, [accountRefreshEpoch, community.feed, community.ownResults, host.community, view === 'activity']);

  const share = async (path: string) => {
    const url = host.publicOrigin + path;
    try { await navigator.clipboard?.writeText(url); } catch { /* clipboard is optional in local previews */ }
    showToast({ message: 'Public link copied' });
  };
  const setSavedState = async (id: string, shouldSave: boolean) => {
    if (!host.community.setResultSaved) {
      showToast({ message: 'Saved candidates are temporarily unavailable.', tone: 'error' });
      return false;
    }
    const previousPost = savedPosts.find((post) => post.publicResultId === id);
    setSaved((current) => {
      const next = new Set(current);
      if (shouldSave) next.add(id);
      else next.delete(id);
      return next;
    });
    if (!shouldSave) setSavedPosts((posts) => posts.filter((post) => post.publicResultId !== id));
    try {
      await host.community.setResultSaved(id, shouldSave);
      if (shouldSave) {
        const known = [...community.feed, ...community.ownResults].find((post) => post.publicResultId === id);
        const resolved = known
          ? [known]
          : host.community.loadResultsByIds
            ? await host.community.loadResultsByIds([id])
            : [];
        setSavedPosts((posts) => [
          ...posts.filter((post) => post.publicResultId !== id),
          ...resolved,
        ]);
      }
      return true;
    } catch (reason) {
      setSaved((current) => {
        const next = new Set(current);
        if (shouldSave) next.delete(id);
        else next.add(id);
        return next;
      });
      if (!shouldSave && previousPost) {
        setSavedPosts((posts) => [...posts.filter((post) => post.publicResultId !== id), previousPost]);
      }
      showToast({ message: errorMessage(reason), tone: 'error' });
      return false;
    }
  };
  const toggleSave = (id: SavedResultKey) => {
    if (typeof id !== 'string') {
      showToast({ message: 'Only published Results can be saved.', tone: 'error' });
      return;
    }
    const shouldSave = !saved.has(id);
    void setSavedState(id, shouldSave).then((changed) => {
      if (!changed) return;
      if (shouldSave) {
        showToast({ message: 'Saved to your collection' });
        return;
      }
      showToast({
        message: 'Removed from saved',
        actionLabel: 'Undo',
        onAction: () => { void setSavedState(id, true); },
      });
    });
  };
  const markActivityRead = () => {
    setActivities((items) => items.map((item) => ({ ...item, unread: false })));
    if (!activityThroughId || !host.community.markActivityRead) return;
    void host.community.markActivityRead(activityThroughId).catch((reason: unknown) => {
      showToast({ message: errorMessage(reason), tone: 'error' });
    });
  };
  const unreadCount = activities.filter((item) => item.unread).length;

  return (
    <div className="screen profile-screen product-surface unified-profile-screen">
      <WindowChrome profile={profile} view={view} onNavigate={navigatePrimary} onSettings={()=>openSettings()} {...(host.account.actions ? {onLogout:()=>host.account.actions!.logout()}:{})} onUtility={navigateUtility} unreadCount={unreadCount} savedCount={saved.size} {...(cloudRunnerStatus ? { researchStatus: cloudRunnerStatus, onResearch: navigateResearch } : {})} />
      <CommunityAvailabilityNotice view={view} />
      {view === 'feed' && <CommunityFeed key={routeSearch} onEmptyAction={host.webResearch?navigateResearch:()=>navigatePrimary('profile')} emptyActionLabel={host.webResearch?"Start research":"Go to your profile"} />}
      {view === 'ranking' && <Leaderboard currentProfile={profile} onOpenProfile={(identity) => openPublicProfile(identity, 'ranking')} onEmptyAction={host.webResearch ? navigateResearch : () => navigatePrimary('profile')} emptyActionLabel={host.webResearch ? 'Start research' : 'Go to your profile'} />}
      {view === 'profile' && <ProfileView profile={profile} publicResults={publicResults} onEdit={() => setEditOpen(true)} onShare={() => void share(publicProfilePath(profile.handle))} onOpenPublicResult={openProfileAnalysis} onViewFeed={() => navigatePrimary('feed')} {...(host.webResearch?{onViewResearch:navigateResearch}:{})} />}
      {view === 'research' && host.webResearch && <ResearchView><WebResearchWorkspace key={host.researchOwnerScope??profile.handle} {...(host.researchOwnerScope?{ownerScope:host.researchOwnerScope}:{})} port={host.webResearch} onOpenFundingSettings={()=>openSettings('funding')} fundingRevision={fundingRevision} onStateChange={researchActivity.report} /></ResearchView>}
      {view === 'saved' && <SavedView posts={savedPosts} freshness={savedFreshness} onOpen={(post) => openCandidate(post, 'saved')} onRemove={toggleSave} onBrowse={() => navigatePrimary('feed')} />}
      {view === 'activity' && <ActivityView activities={activities} freshness={activityFreshness} onRead={markActivityRead} onOpen={(post) => openCandidate(post, 'activity')} onEmptyAction={host.webResearch ? navigateResearch : () => navigatePrimary('profile')} emptyActionLabel={host.webResearch ? 'Start research' : 'Go to your profile'} />}
      {view === 'candidate' && selectedCandidate && <CandidatePage candidate={selectedCandidate} profile={profile} isSaved={saved.has(savedResultKey(selectedCandidate))} onBack={() => { cancelLatestRequest(candidateRoundRequest); setView(returnView); updateCommunityPath(host, communityPath(returnView, null, selectedProfile)); }} onSave={() => toggleSave(savedResultKey(selectedCandidate))} onShare={() => void share('/candidate/' + encodeURIComponent(selectedCandidate.publicResultId ?? selectedCandidate.object))} onEvidence={() => setEvidencePost(selectedCandidate)} onOpenProfile={(identity) => openPublicProfile(identity, 'candidate')} onOpenRound={openCandidateRound} />}
      {view === 'candidate' && !selectedCandidate && candidateRouteStatus ? <CandidateRouteState status={candidateRouteStatus} onBack={() => { setView('feed'); updateCommunityPath(host, '/feed'); }} /> : null}
      {view === 'public-profile' && selectedProfile && <PublicProfile identity={selectedProfile} {...(host.community.loadPublicProfile ? { loadProfile: host.community.loadPublicProfile } : {})} onBack={() => { setView(returnView); updateCommunityPath(host, communityPath(returnView, selectedCandidate, null)); }} onViewFeed={() => navigatePrimary('feed')} onOpenCandidate={(post) => openCandidate(post, 'public-profile', { roundId: post.roundId, analysisId: post.analysisId })} onShare={() => void share(publicProfilePath(selectedProfile.handle))} />}

      {accountActions && settingsOpen ? <AccountSettingsModal actions={accountActions} handle={profile.handle} profile={profile} {...(host.webResearch?{researchPort:host.webResearch,onFundingChange:()=>setFundingRevision(value=>value+1)}:{})} initialSection={settingsInitialSection} onClose={() => setSettingsOpen(false)} onRecoveryCode={showRotatedRecoveryCode} /> : null}
      {evidencePost && <EvidenceModal object={evidencePost.object} post={evidencePost} onClose={() => setEvidencePost(null)} />}
      {editOpen && <EditProfileModal profile={profile} onClose={() => setEditOpen(false)} onSave={(nextProfile) => { setBusy(true); void onUpdateProfile(nextProfile).then(() => setEditOpen(false)).catch((error: unknown) => showToast({ message: errorMessage(error), tone: 'error' })).finally(() => setBusy(false)); }} />}
      {rotatedRecoveryCode ? <RecoveryCodeModal recoveryCode={rotatedRecoveryCode} onClose={closeRotatedRecoveryCode} /> : null}
      {toast ? <div className={'toast ' + (toast.tone === 'error' ? 'error' : '')} role={toast.tone === 'error' ? 'alert' : 'status'} aria-live={toast.tone === 'error' ? 'assertive' : 'polite'}>{toast.tone === 'error' ? <button className="toast-close" type="button" onClick={dismissToast} aria-label="Dismiss error"><Icon name="close" size={16} /></button> : <Icon name="check" size={16} />}<span>{toast.message}</span>{toast.actionLabel && toast.onAction ? <button onClick={() => { toast.onAction?.(); dismissToast(); }}>{toast.actionLabel}</button> : null}</div> : null}
    </div>
  );
}
