import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppView, AstragentsHost, CommunityContent, FeedPost, PrimaryView, ProfileIdentity, Result, ToastMessage } from './app-contracts';
import { beginLatestRequest, cancelLatestRequest, communityPath, exactAnalysisPost, loadCommunityResult, publicProfilePath, readCommunityRoute, routeCandidate, unresolvedCandidateRouteId, updateCommunityPath } from './community-navigation';
import { errorMessage } from './lib/renderer-projections';

export function useCommunityNavigation(host: AstragentsHost, community: CommunityContent, profile: ProfileIdentity, showToast: (toast: ToastMessage) => void, setBusy: (busy: boolean) => void) {
  const initialRoute = useMemo(
    () => readCommunityRoute(community, profile, host.navigation.kind),
    [community, host.navigation.kind, profile],
  );
  const [view, setView] = useState<AppView>(initialRoute?.view ?? 'profile');
  const [returnView, setReturnView] = useState<AppView>('feed');
  const [selectedCandidate, setSelectedCandidate] = useState<FeedPost | null>(routeCandidate(initialRoute));
  const [selectedProfile, setSelectedProfile] = useState<ProfileIdentity | null>(initialRoute?.profile ?? null);
  const [candidateRouteStatus, setCandidateRouteStatus] = useState<'loading' | 'not-found' | 'error' | null>(null);
  // CommunityFeed reads ?publication= from the URL; remount it when the query changes.
  const [routeSearch, setRouteSearch] = useState(() => (typeof window === 'undefined' ? '' : window.location.search));
  // Read the latest community/profile without re-running route restoration
  // (and aborting in-flight loads) on every community refresh or App render.
  const communityRef = useRef(community);
  communityRef.current = community;
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const candidateRoundRequest = useRef<{
    generation: number;
    controller: AbortController | null;
  }>({ generation: 0, controller: null });

  useEffect(() => {
    let active = true;
    const restore = () => {
      const community = communityRef.current;
      const profile = profileRef.current;
      const request = beginLatestRequest(candidateRoundRequest);
      setRouteSearch(window.location.search);
      const route = readCommunityRoute(community, profile, host.navigation.kind);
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
      setView(route.view);
      setSelectedCandidate(routeCandidate(route));
      setSelectedProfile(route.profile);
      setCandidateRouteStatus(null);
    };
    restore();
    window.addEventListener('popstate', restore);
    window.addEventListener('hashchange', restore);
    return () => {
      active = false;
      cancelLatestRequest(candidateRoundRequest);
      window.removeEventListener('popstate', restore);
      window.removeEventListener('hashchange', restore);
    };
  }, [host, host.community, host.navigation.kind, profile.handle]);

  useEffect(() => {
    if (view === 'public-profile' && selectedProfile) {
      updateCommunityPath(host, publicProfilePath(selectedProfile.handle), true);
    }
  }, [host, selectedProfile, view]);

  useEffect(() => () => {
    cancelLatestRequest(candidateRoundRequest);
  }, []);

  const navigatePrimary = (next: PrimaryView) => {
    cancelLatestRequest(candidateRoundRequest);
    setView(next);
    updateCommunityPath(host, communityPath(next, null, null));
    setRouteSearch(window.location.search);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const navigateUtility = (next: 'activity' | 'saved') => {
    cancelLatestRequest(candidateRoundRequest);
    setView(next);
    updateCommunityPath(host, communityPath(next, null, null));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const navigateResearch = () => {
    cancelLatestRequest(candidateRoundRequest);
    setView('research');
    updateCommunityPath(host, communityPath('research', null, null));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const openCandidate = (
    post: FeedPost,
    from: AppView = view,
    route?: { roundId?: string; analysisId?: string },
  ) => {
    const selected = route?.analysisId ? { ...post, selectedAnalysisId: route.analysisId } : post;
    cancelLatestRequest(candidateRoundRequest);
    setCandidateRouteStatus(null);
    setReturnView(from);
    setSelectedCandidate(selected);
    setView('candidate');
    updateCommunityPath(host, communityPath('candidate', selected, null, route?.roundId, route?.analysisId));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const openCandidateRound = (roundId: string) => {
    const postId = selectedCandidate?.publicResultId;
    if (!postId || roundId === selectedCandidate.currentRoundId) return;
    const request = beginLatestRequest(candidateRoundRequest);
    setBusy(true);
    void loadCommunityResult(host, postId, roundId, request.controller.signal)
      .then(([post]) => {
        if (!request.isCurrent()) return;
        const exact = exactAnalysisPost(post, roundId);
        if (!exact) {
          showToast({ message: 'This research round is temporarily unavailable.', tone: 'error' });
          return;
        }
        setSelectedCandidate(exact);
        updateCommunityPath(host, communityPath('candidate', exact, null, roundId));
      })
      .catch((reason: unknown) => {
        if (!request.controller.signal.aborted && request.isCurrent()) {
          showToast({ message: errorMessage(reason), tone: 'error' });
        }
      })
      .finally(() => {
        if (request.isCurrent()) setBusy(false);
      });
  };
  const openPublicProfile = (identity: ProfileIdentity, from: AppView = view) => {
    cancelLatestRequest(candidateRoundRequest);
    setReturnView(from);
    setSelectedProfile(identity);
    setView('public-profile');
    updateCommunityPath(host, communityPath('public-profile', null, identity));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const openProfileAnalysis = (result: Result) => {
    const postId = result.publicResultId;
    const analysisId = result.analysisId ?? result.submissionId;
    const roundId = result.roundId;
    if (!postId || !analysisId || !roundId) return;
    const profilePost = community.ownResults.find((post) => (
      post.publicResultId === postId
      && post.currentRoundId === roundId
      && post.analysisId === analysisId
    ));
    const loaded = exactAnalysisPost(
      community.feed.find((post) => post.publicResultId === postId),
      roundId,
      analysisId,
      profilePost,
    );
    if (loaded) {
      openCandidate(loaded, 'profile', { roundId, analysisId });
      return;
    }
    const request = beginLatestRequest(candidateRoundRequest);
    void loadCommunityResult(host, postId, roundId, request.controller.signal)
      .then(([post]) => {
        if (!request.isCurrent()) return;
        const exact = exactAnalysisPost(post, roundId, analysisId, profilePost);
        if (exact) openCandidate(exact, 'profile', { roundId, analysisId });
        else showToast({ message: 'This published result is temporarily unavailable.', tone: 'error' });
      })
      .catch((reason: unknown) => {
        if (!request.controller.signal.aborted && request.isCurrent()) {
          showToast({ message: errorMessage(reason), tone: 'error' });
        }
      });
  };
  return { view, setView, routeSearch, returnView, selectedCandidate, selectedProfile, candidateRouteStatus, candidateRoundRequest, navigatePrimary, navigateUtility, navigateResearch, openCandidate, openCandidateRound, openPublicProfile, openProfileAnalysis };
}
