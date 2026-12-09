import type {
  AstragentsHost,
  FeedPost,
  GuestView,
  PrimaryView,
  ProfileIdentity,
  ToastMessage,
} from './app-contracts';
import { ContractLanding, WindowChrome } from './app-layout';
import { CommunityAvailabilityNotice, useCommunityContent } from './community-context';
import {
  beginLatestRequest,
  cancelLatestRequest,
  communityPath,
  communityRoutePath,
  exactAnalysisPost,
  loadCommunityResult,
  publicProfilePath,
  readCommunityRoute,
  routeCandidate,
  unresolvedCandidateRouteId,
  updateCommunityPath,
} from './community-navigation';
import {
  CandidatePage,
  CandidateRouteState,
  CommunityFeed,
  EvidenceModal,
  Leaderboard,
  PublicProfile,
} from './community-views';
import { Icon, contractUI } from './ui-primitives';
import { useEffect, useMemo, useRef, useState } from 'react';

export function GuestExperience({ host, onSignIn }: {
  host: AstragentsHost;
  onSignIn: (intent?:'login'|'signup') => void;
}) {
  const community = useCommunityContent();
  const initialRoute = useMemo(
    () => readCommunityRoute(community, undefined, host.navigation.kind),
    [community, host.navigation.kind],
  );
  const [view, setView] = useState<GuestView>(() => initialRoute?.view === 'ranking'
    || initialRoute?.view === 'candidate'
    || initialRoute?.view === 'public-profile'
    ? initialRoute.view
    : 'feed');
  const [returnView, setReturnView] = useState<GuestView>('feed');
  const [landing,setLanding]=useState(()=>contractUI()&&communityRoutePath(host.navigation.kind)==='/');
  const [selectedCandidate, setSelectedCandidate] = useState<FeedPost | null>(routeCandidate(initialRoute));
  const [selectedProfile, setSelectedProfile] = useState<ProfileIdentity | null>(initialRoute?.profile ?? null);
  const [candidateRouteStatus, setCandidateRouteStatus] = useState<'loading' | 'not-found' | 'error' | null>(null);
  const [evidencePost, setEvidencePost] = useState<FeedPost | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const [routeSearch, setRouteSearch] = useState(() => (typeof window === 'undefined' ? '' : window.location.search));
  // Read the latest community without re-running route restoration (and
  // aborting in-flight loads) on every periodic community refresh.
  const communityRef = useRef(community);
  communityRef.current = community;
  const roundRequest = useRef<{
    generation: number;
    controller: AbortController | null;
  }>({ generation: 0, controller: null });

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    cancelLatestRequest(roundRequest);
  }, []);

  useEffect(() => {
    let active = true;
    const restore = () => {
      const community = communityRef.current;
      const request = beginLatestRequest(roundRequest);
      setRouteSearch(window.location.search);
      const route = readCommunityRoute(community, undefined, host.navigation.kind);
      setLanding(contractUI()&&communityRoutePath(host.navigation.kind)==='/');
      const unresolvedId = unresolvedCandidateRouteId(community, host.navigation.kind);
      if (unresolvedId && (host.community.loadResultsByIds || (route.roundId && host.community.loadResultsByRefs))) {
        setView('candidate');
        setSelectedCandidate(null);
        setSelectedProfile(null);
        setCandidateRouteStatus('loading');
        void loadCommunityResult(host, unresolvedId, route.roundId, request.controller.signal)
          .then((posts) => {
            if (!active || !request.isCurrent()) return;
            const roundId = route.roundId ?? posts[0]?.currentRoundId;
            const post = roundId
              ? exactAnalysisPost(posts[0], roundId, route.analysisId)
              : posts[0];
            if (post) {
              setSelectedCandidate(post);
              setCandidateRouteStatus(null);
            } else {
              setCandidateRouteStatus(route.roundId || route.analysisId ? 'error' : 'not-found');
            }
          })
          .catch(() => {
            if (active && request.isCurrent()) setCandidateRouteStatus('error');
          });
        return;
      }
      if (route.view === 'candidate' && route.candidate && route.roundId
        && (host.community.loadResultsByRefs || host.community.loadResultsByIds)) {
        setView('candidate');
        setSelectedProfile(null);
        setCandidateRouteStatus('loading');
        void loadCommunityResult(
          host,
          route.candidate.publicResultId ?? '',
          route.roundId,
          request.controller.signal,
        ).then(([post]) => {
          if (!active || !request.isCurrent()) return;
          const exact = exactAnalysisPost(post, route.roundId!, route.analysisId);
          if (exact) {
            setSelectedCandidate(exact);
            setCandidateRouteStatus(null);
          } else {
            setCandidateRouteStatus('not-found');
          }
        }).catch(() => {
          if (active && request.isCurrent()) setCandidateRouteStatus('error');
        });
        return;
      }
      const nextView: GuestView = route.view === 'ranking' || route.view === 'candidate' || route.view === 'public-profile'
        ? route.view
        : 'feed';
      setView(nextView);
      setSelectedCandidate(routeCandidate(route));
      setSelectedProfile(route.profile);
      setCandidateRouteStatus(null);
    };
    restore();
    window.addEventListener('popstate', restore);
    window.addEventListener('hashchange', restore);
    return () => {
      active = false;
      cancelLatestRequest(roundRequest);
      window.removeEventListener('popstate', restore);
      window.removeEventListener('hashchange', restore);
    };
  }, [host, host.community, host.navigation.kind]);
  useEffect(() => {
    if (view === 'public-profile' && selectedProfile) {
      updateCommunityPath(host, publicProfilePath(selectedProfile.handle), true);
    }
  }, [host, selectedProfile, view]);

  const navigatePrimary = (next: PrimaryView) => {
    cancelLatestRequest(roundRequest);
    if (next === 'profile') return;
    setLanding(false);
    setView(next);
    updateCommunityPath(host, communityPath(next, null, null));
    setRouteSearch(window.location.search);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const openCandidate = (
    post: FeedPost,
    from: GuestView = view,
    route?: { roundId?: string; analysisId?: string },
  ) => {
    const selected = route?.analysisId ? { ...post, selectedAnalysisId: route.analysisId } : post;
    cancelLatestRequest(roundRequest);
    setReturnView(from);
    setSelectedCandidate(selected);
    setCandidateRouteStatus(null);
    setView('candidate');
    updateCommunityPath(host, communityPath('candidate', selected, null, route?.roundId, route?.analysisId));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const openCandidateRound = (objectRoundId: string) => {
    const publicResultId = selectedCandidate?.publicResultId;
    if (!publicResultId || objectRoundId === selectedCandidate.currentRoundId) return;
    const request = beginLatestRequest(roundRequest);
    void loadCommunityResult(host, publicResultId, objectRoundId, request.controller.signal)
      .then(([post]) => {
        if (!request.isCurrent()) return;
        const exact = exactAnalysisPost(post, objectRoundId);
        if (!exact) {
          setCandidateRouteStatus('not-found');
          return;
        }
        setSelectedCandidate(exact);
        setCandidateRouteStatus(null);
        updateCommunityPath(host, communityPath('candidate', exact, null, objectRoundId));
      })
      .catch(() => {
        if (request.isCurrent() && !request.controller.signal.aborted) {
          setCandidateRouteStatus('error');
        }
      });
  };
  const openPublicProfile = (identity: ProfileIdentity, from: GuestView = view) => {
    setReturnView(from);
    setSelectedProfile(identity);
    cancelLatestRequest(roundRequest);
    setView('public-profile');
    updateCommunityPath(host, communityPath('public-profile', null, identity));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const share = async (path: string) => {
    const url = `${host.publicOrigin}${path}`;
    try { await navigator.clipboard?.writeText(url); } catch { /* clipboard is optional in local previews */ }
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ message: 'Public link copied' });
    toastTimer.current = window.setTimeout(() => setToast(null), 2400);
  };

  if (landing) return <ContractLanding onExplore={()=>navigatePrimary('feed')} onSignIn={onSignIn}/>;
  return (
    <div className="screen guest-screen product-surface unified-profile-screen">
      <WindowChrome guest view={view} onNavigate={navigatePrimary} onSignIn={() => onSignIn('login')} onResearch={() => onSignIn('signup')} />
      <CommunityAvailabilityNotice view={view} />
      {view === 'feed' && <CommunityFeed key={routeSearch} />}
      {view === 'ranking' && <Leaderboard onOpenProfile={(identity) => openPublicProfile(identity, 'ranking')} onEmptyAction={() => onSignIn('signup')} emptyActionLabel="Sign up" />}
      {view === 'candidate' && selectedCandidate && <CandidatePage candidate={selectedCandidate} isSaved={false} onBack={() => { cancelLatestRequest(roundRequest); setView(returnView); updateCommunityPath(host, communityPath(returnView, null, selectedProfile)); }} onSave={() => onSignIn('login')} onShare={() => share(`/candidate/${encodeURIComponent(selectedCandidate.publicResultId ?? selectedCandidate.object)}`)} onEvidence={() => setEvidencePost(selectedCandidate)} onOpenProfile={(identity) => openPublicProfile(identity, 'candidate')} onOpenRound={openCandidateRound} />}
      {view === 'candidate' && !selectedCandidate && candidateRouteStatus ? <CandidateRouteState status={candidateRouteStatus} onBack={() => { setView('feed'); updateCommunityPath(host, '/feed'); }} /> : null}
      {view === 'public-profile' && selectedProfile && <PublicProfile identity={selectedProfile} {...(host.community.loadPublicProfile ? { loadProfile: host.community.loadPublicProfile } : {})} onBack={() => { setView(returnView); updateCommunityPath(host, communityPath(returnView, selectedCandidate, null)); }} onViewFeed={() => { setView('feed'); updateCommunityPath(host, '/feed'); }} onOpenCandidate={(post) => openCandidate(post, 'public-profile', { roundId: post.roundId, analysisId: post.analysisId })} onShare={() => share(publicProfilePath(selectedProfile.handle))} />}
      {evidencePost && <EvidenceModal object={evidencePost.object} post={evidencePost} onClose={() => setEvidencePost(null)} />}
      {toast ? <div className="toast" role="status" aria-live="polite"><Icon name="check" size={16} /><span>{toast.message}</span></div> : null}
    </div>
  );
}
