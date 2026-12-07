import type { CommunityContent } from '../app-contracts';

export function mergeCommunityContent(previous: CommunityContent, incoming: CommunityContent): CommunityContent {
  const issues = new Set(incoming.availabilityIssues ?? []);
  const publicUnavailable = issues.has('PUBLIC_RESULTS_UNAVAILABLE');
  const personalUnavailable = issues.has('PERSONAL_RESULTS_UNAVAILABLE');
  const publicFreshness = publicUnavailable && previous.freshness?.public
    ? { ...previous.freshness.public, stale: true }
    : incoming.freshness?.public;
  const personalFreshness = personalUnavailable && previous.freshness?.personal
    ? { ...previous.freshness.personal, stale: true }
    : incoming.freshness?.personal;
  return {
    ...incoming,
    feed: publicUnavailable ? previous.feed : incoming.feed,
    leaderboard: publicUnavailable ? previous.leaderboard : incoming.leaderboard,
    ownResults: personalUnavailable ? previous.ownResults : incoming.ownResults,
    ...(personalUnavailable && previous.currentUser
      ? { currentUser: previous.currentUser }
      : incoming.currentUser
        ? { currentUser: incoming.currentUser }
        : {}),
    ...((publicFreshness || personalFreshness) ? {
      freshness: {
        ...(publicFreshness ? { public: publicFreshness } : {}),
        ...(personalFreshness ? { personal: personalFreshness } : {}),
      },
    } : {}),
  };
}
