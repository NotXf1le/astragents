import type { AppView, CommunityContent, CommunityDataFreshness, CommunityResource } from './app-contracts';
import { createContext, useContext } from 'react';

export const EMPTY_LIVE_COMMUNITY_CONTENT: CommunityContent = {
  feed: [],
  ownResults: [],
  leaderboard: [],
  activities: [],
};

export const CommunityContentContext = createContext<CommunityContent>(EMPTY_LIVE_COMMUNITY_CONTENT);

export function unwrapCommunityResource<T>(resource: CommunityResource<T>): {
  data: T;
  freshness?: CommunityDataFreshness;
} {
  if (typeof resource.fetchedAt === 'string' && Number.isFinite(Date.parse(resource.fetchedAt))) {
    return {
      data: resource.data,
      freshness: {
        stale: resource.stale,
        fetchedAt: resource.fetchedAt,
      },
    };
  }
  return { data: resource.data };
}

export function useCommunityContent(): CommunityContent {
  return useContext(CommunityContentContext);
}

function oldestStaleFreshness(
  freshness: Array<CommunityDataFreshness | undefined>,
): CommunityDataFreshness | null {
  return freshness
    .filter((entry): entry is CommunityDataFreshness => Boolean(entry?.stale))
    .sort((left, right) => Date.parse(left.fetchedAt) - Date.parse(right.fetchedAt))[0] ?? null;
}

function formatFreshnessTime(value: string): string {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return 'an earlier update';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(parsed);
}

export function OfflineFreshnessNotice({
  freshness,
  detail,
}: {
  freshness: Array<CommunityDataFreshness | undefined>;
  detail?: string | null;
}) {
  const stale = oldestStaleFreshness(freshness);
  if (!stale && !detail) return null;
  return (
    <div className="community-availability-notice" role="status" aria-live="polite">
      {stale ? (
        <strong>
          Offline · showing data from <time dateTime={stale.fetchedAt}>{formatFreshnessTime(stale.fetchedAt)}</time>
        </strong>
      ) : null}
      {detail ? <span>{detail}</span> : null}
    </div>
  );
}

export function CommunityAvailabilityNotice({ view }: { view: AppView }) {
  const community = useCommunityContent();
  const publicView = view === 'feed' || view === 'ranking';
  const personalView = view === 'profile';
  if (!publicView && !personalView) return null;
  const issues = new Set(community.availabilityIssues ?? []);
  const freshness = publicView ? community.freshness?.public : community.freshness?.personal;
  const unavailable = issues.has(publicView ? 'PUBLIC_RESULTS_UNAVAILABLE' : 'PERSONAL_RESULTS_UNAVAILABLE');
  const partial = issues.has(publicView ? 'SOME_PUBLIC_RESULTS_UNAVAILABLE' : 'SOME_PERSONAL_RESULTS_UNAVAILABLE');
  const label = view === 'ranking' ? 'Ranking data' : personalView ? 'Your results' : 'Results';
  const hasData = view === 'ranking' ? community.leaderboard.length > 0 : personalView ? community.ownResults.length > 0 : community.feed.length > 0;
  const message = unavailable
    ? freshness?.stale ? null : hasData ? `${label} could not be refreshed.` : `${label} are temporarily unavailable.`
    : partial && view !== 'ranking' ? 'Some results are unavailable.' : null;
  return <OfflineFreshnessNotice freshness={[freshness]} detail={message} />;
}
