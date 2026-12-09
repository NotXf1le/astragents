import type { CommunityContent, PublicProfileSnapshot } from '../../web-frontend/src/app-contracts';
import type { CloudActivityResponse, CloudSavedResultsResponse } from '../../shared/cloud-api';
import { parsePublicUser } from './cloud-account-contract';
import { parseBrowserAccountStats } from './cloud-community-contract';
import { readJsonResponse } from './cloud-response';
import { requireRecord } from './cloud-validation';
import { managedFetch } from './managed-auth';
import type { CloudTransport } from './cloud-transport';

export class CloudCommunityClient {
  private communityRequest: Promise<CommunityContent> | null = null;
  constructor(private readonly transport: Pick<CloudTransport, 'read'>, private readonly isActive: () => boolean) {}
  loadCommunityContent(): Promise<CommunityContent> {
    if (this.communityRequest) return this.communityRequest;
    const request = this.fetchCommunityContent();
    this.communityRequest = request;
    void request.finally(() => {
      if (this.communityRequest === request) this.communityRequest = null;
    }).catch(() => undefined);
    return request;
  }

  async loadPublicProfile(username: string): Promise<PublicProfileSnapshot | null> {
    const normalized = username.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,24}$/u.test(normalized)) return null;
    const response = await managedFetch(
      `/api/v1/community/profiles/${encodeURIComponent(normalized)}`,
      {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      },
    );
    if (response.status === 404) return null;
    const body = requireRecord(await readJsonResponse(response), 'Public profile response is invalid.');
    const user = parsePublicUser(body.user);
    const stats = parseBrowserAccountStats(body.stats);
    if (user.username !== normalized) throw new Error('Public profile identity is invalid.');
    return {
      identity: { handle: user.username, name: user.displayName, palette: [...user.palette], avatarSeed: user.id },
      stats,
      results: [],
    };
  }

  async loadSavedResults(): Promise<CloudSavedResultsResponse> {
    const body = requireRecord(await this.transport.read('/api/v1/me/saved-results'), 'Saved Results response is invalid.');
    if (!Array.isArray(body.resultIds) || body.resultIds.length) throw new Error('Saved Results response is invalid.');
    return { resultIds: [] };
  }

  async loadActivity(): Promise<CloudActivityResponse> {
    const body = requireRecord(await this.transport.read('/api/v1/me/activity'), 'Activity response is invalid.');
    if (!Array.isArray(body.events) || body.events.length || body.unreadCount !== 0) throw new Error('Activity response is invalid.');
    return { events: [], unreadCount: 0 };
  }

  private async fetchCommunityContent(): Promise<CommunityContent> {
    const content: CommunityContent = { feed: [], ownResults: [], leaderboard: [], activities: [] };
    try {
      const body = requireRecord(await this.transport.read('/api/v1/community/ranking'), 'Ranking response is invalid.');
      if (!Array.isArray(body.leaderboard)) throw new Error('Ranking response is invalid.');
      content.leaderboard = body.leaderboard.map(value => {
        const row = requireRecord(value, 'Ranking entry is invalid.');
        const stats = parseBrowserAccountStats(row);
        if (stats.rank === null || stats.rank < 1 || typeof row.username !== 'string' || !/^[a-z0-9_]{3,24}$/.test(row.username) || typeof row.displayName !== 'string' || !Array.isArray(row.palette) || row.palette.length !== 3 || !row.palette.every(c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c))) throw new Error('Ranking entry is invalid.');
        return { rank: stats.rank, handle: row.username, name: row.displayName, palette: row.palette, ...(typeof row.userId === 'string' && row.userId.length > 0 && row.userId.length <= 128 ? { avatarSeed: row.userId } : {}), score: stats.consensusContributionCount, results: stats.completedCount, supported: stats.consensusContributionCount };
      });
    } catch {
      content.availabilityIssues = ['PUBLIC_RESULTS_UNAVAILABLE'];
    }
    if (!this.isActive()) return content;
    try {
      const body = requireRecord(await this.transport.read('/api/v1/me/results'), 'Account results response is invalid.');
      return { ...content, currentUser: parseBrowserAccountStats(body.stats) };
    } catch {
      return { ...content, availabilityIssues: [...(content.availabilityIssues??[]), 'PERSONAL_RESULTS_UNAVAILABLE'] };
    }
  }

}
