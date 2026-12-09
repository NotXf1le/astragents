import type {
  AppView,
  AstragentsHost,
  CommunityContent,
  FeedPost,
  GuestView,
  NavigationPort,
  ProfileIdentity,
} from './app-contracts';
import { HANDLE_PATTERN, palettes } from './ui-primitives';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ResolvedCommunityRoute = {
  view: AppView;
  candidate: FeedPost | null;
  profile: ProfileIdentity | null;
  roundId?: string;
  analysisId?: string;
};

export function communityRoutePath(kind: NavigationPort['kind']): string {
  if (typeof window === 'undefined') return '/';
  if (kind === 'hash-history') {
    const value = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
    if (!value.startsWith('/')) return '/';
    const queryIndex = value.indexOf('?');
    return queryIndex >= 0 ? value.slice(0, queryIndex) : value;
  }
  return window.location.pathname;
}

function communityRouteSearch(kind: NavigationPort['kind']): string {
  if (typeof window === 'undefined') return '';
  if (kind === 'hash-history') {
    const value = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
    const queryIndex = value.indexOf('?');
    return queryIndex >= 0 ? value.slice(queryIndex) : '';
  }
  return window.location.search;
}

export function readCommunityRoute(
  community: CommunityContent,
  ownProfile: ProfileIdentity | undefined,
  navigationKind: NavigationPort['kind'],
): ResolvedCommunityRoute {
  const fallback: ResolvedCommunityRoute = {
    view: ownProfile ? 'profile' : 'feed',
    candidate: null,
    profile: null,
  };
  if (typeof window === 'undefined') return fallback;
  const parts = communityRoutePath(navigationKind).split('/').filter(Boolean);
  const params = new URLSearchParams(communityRouteSearch(navigationKind));
  const roundParam = params.get('round');
  const analysisParam = params.get('analysis');
  const roundId = roundParam && UUID_PATTERN.test(roundParam) ? roundParam : undefined;
  const analysisId = analysisParam && UUID_PATTERN.test(analysisParam) ? analysisParam : undefined;
  if (parts.length === 0) return fallback;
  if (parts.length === 1 && parts[0] === 'feed') return { ...fallback, view: 'feed' };
  if (parts.length === 1 && parts[0] === 'ranking') return { ...fallback, view: 'ranking' };
  if (parts.length === 1 && parts[0] === 'profile' && ownProfile) return fallback;
  if (parts.length === 1 && parts[0] === 'research' && ownProfile) return { ...fallback, view: 'research' };
  if (parts.length === 1 && parts[0] === 'saved' && ownProfile) return { ...fallback, view: 'saved' };
  if (parts.length === 1 && parts[0] === 'activity' && ownProfile) return { ...fallback, view: 'activity' };
  if (parts.length === 1 && parts[0]?.startsWith('@')) {
    let handle: string;
    try {
      handle = decodeURIComponent(parts[0].slice(1)).trim().toLowerCase();
    } catch {
      return fallback;
    }
    if (!HANDLE_PATTERN.test(handle)) return fallback;
    const leader = community.leaderboard.find((item) => item.handle === handle);
    const post = community.feed.find((item) => item.author === handle);
    return {
      view: 'public-profile',
      candidate: null,
      profile: leader
        ? { handle: leader.handle, name: leader.name, palette: leader.palette }
        : post
          ? { handle: post.author, name: post.name, palette: post.palette }
          : { handle, name: handle, palette: palettes[1]! },
    };
  }
  if (parts.length !== 2) return fallback;
  let value: string;
  try {
    value = decodeURIComponent(parts[1]!);
  } catch {
    return fallback;
  }
  if (parts[0] === 'candidate') {
    const candidate = [...community.feed, ...community.ownResults].find((post) => (
      post.publicResultId ? post.publicResultId === value : post.object === value
    )) ?? null;
    if (!candidate && !UUID_PATTERN.test(value)) return fallback;
    return {
      view: 'candidate',
      candidate,
      profile: null,
      ...(roundId ? { roundId } : {}),
      ...(analysisId ? { analysisId } : {}),
    };
  }
  if (parts[0] === 'profile') {
    const handle = value.trim().toLowerCase();
    if (!HANDLE_PATTERN.test(handle)) return fallback;
    const leader = community.leaderboard.find((item) => item.handle === handle);
    const post = community.feed.find((item) => item.author === handle);
    const profile = leader
      ? { handle: leader.handle, name: leader.name, palette: leader.palette }
      : post
        ? { handle: post.author, name: post.name, palette: post.palette }
        : { handle, name: handle, palette: palettes[1]! };
    return { view: 'public-profile', candidate: null, profile };
  }
  return fallback;
}

export function unresolvedCandidateRouteId(
  community: CommunityContent,
  navigationKind: NavigationPort['kind'],
): string | null {
  if (typeof window === 'undefined') return null;
  const parts = communityRoutePath(navigationKind).split('/').filter(Boolean);
  if (parts.length !== 2 || parts[0] !== 'candidate') return null;
  let id: string;
  try {
    id = decodeURIComponent(parts[1]!);
  } catch {
    return null;
  }
  if (!UUID_PATTERN.test(id)) return null;
  const known = [...community.feed, ...community.ownResults].some((post) => post.publicResultId === id);
  return known ? null : id;
}

export function communityPath(
  view: AppView | GuestView,
  candidate: FeedPost | null,
  profile: ProfileIdentity | null,
  roundId?: string,
  analysisId?: string,
): string {
  if (view === 'candidate' && candidate) {
    const path = `/candidate/${encodeURIComponent(candidate.publicResultId ?? candidate.object)}`;
    const params = new URLSearchParams();
    if (roundId) params.set('round', roundId);
    if (analysisId) params.set('analysis', analysisId);
    const query = params.toString();
    return query ? `${path}?${query}` : path;
  }
  if (view === 'public-profile' && profile) return publicProfilePath(profile.handle);
  if (view === 'ranking') return '/ranking';
  if (view === 'profile') return '/profile';
  if (view === 'research') return '/research';
  if (view === 'saved') return '/saved';
  if (view === 'activity') return '/activity';
  return '/feed';
}

type LatestRequestState = {
  generation: number;
  controller: AbortController | null;
};

type LatestRequestRef = { current: LatestRequestState };

export function beginLatestRequest(requestRef: LatestRequestRef) {
  const generation = requestRef.current.generation + 1;
  requestRef.current.controller?.abort();
  const controller = new AbortController();
  requestRef.current = { generation, controller };
  return {
    controller,
    generation,
    isCurrent: () => (
      requestRef.current.generation === generation
      && requestRef.current.controller === controller
    ),
  };
}

export function cancelLatestRequest(requestRef: LatestRequestRef): void {
  requestRef.current.controller?.abort();
  requestRef.current = { generation: requestRef.current.generation + 1, controller: null };
}

export function publicProfilePath(handle: string): string {
  return `/@${encodeURIComponent(handle)}`;
}

export function routeCandidate(route: ResolvedCommunityRoute): FeedPost | null {
  if (!route.candidate) return null;
  return route.analysisId
    ? { ...route.candidate, selectedAnalysisId: route.analysisId }
    : route.candidate;
}

export function loadCommunityResult(
  host: AstragentsHost,
  publicResultId: string,
  objectRoundId?: string,
  signal?: AbortSignal,
): Promise<FeedPost[]> {
  if (objectRoundId && host.community.loadResultsByRefs) {
    return host.community.loadResultsByRefs([{ publicResultId, objectRoundId }], signal);
  }
  if (host.community.loadResultsByIds) {
    return host.community.loadResultsByIds([publicResultId], objectRoundId);
  }
  return Promise.resolve([]);
}

export function exactAnalysisPost(
  post: FeedPost | undefined,
  objectRoundId: string,
  analysisId?: string,
  fallback?: FeedPost,
): FeedPost | undefined {
  if (!post || post.currentRoundId !== objectRoundId) return undefined;
  if (!analysisId) return post;
  const previewAnalysis = post.analyses?.find((analysis) => (
    analysis.id === analysisId && analysis.objectRoundId === objectRoundId
  ));
  const fallbackAnalysis = post.publicResultId
    && fallback?.publicResultId === post.publicResultId
    && fallback.currentRoundId === objectRoundId
    ? fallback.analyses?.find((analysis) => (
        analysis.id === analysisId && analysis.objectRoundId === objectRoundId
      ))
    : undefined;
  const selectedAnalysis = previewAnalysis ?? fallbackAnalysis;
  if (!selectedAnalysis) return undefined;
  return {
    ...post,
    analyses: previewAnalysis
      ? post.analyses
      : [...(post.analyses ?? []), selectedAnalysis],
    selectedAnalysisId: analysisId,
  };
}

export function updateCommunityPath(host: AstragentsHost, path: string, replace = false): void {
  if (typeof window === 'undefined') return;
  if (communityRoutePath(host.navigation.kind) + communityRouteSearch(host.navigation.kind) === path) return;
  const target = host.navigation.kind === 'hash-history'
    ? `${window.location.pathname}${window.location.search}#${path}`
    : path;
  window.history[replace ? 'replaceState' : 'pushState'](null, '', target);
}
