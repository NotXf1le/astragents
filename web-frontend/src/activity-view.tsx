import type { CloudActivityEvent, CloudActivityResponse } from '../../shared/cloud-api';
import type { ActivityItem, CommunityDataFreshness, FeedPost } from './app-contracts';
import { OfflineFreshnessNotice } from './community-context';
import { Icon, PrimaryButton } from './ui-primitives';
import { useEffect, useRef } from 'react';

function formatRelativeActivityTime(createdAt: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(createdAt)) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} d`;
}

export function mapCloudActivities(response: CloudActivityResponse, feed: readonly FeedPost[]): ActivityItem[] {
  const byResultId = new Map(feed.flatMap((post) => post.publicResultId ? [[post.publicResultId, post] as const] : []));
  // Legacy desktop-computer sign-in events are not meaningful in the web app.
  const resultEvents = response.events.filter((event): event is Exclude<CloudActivityEvent, { kind: 'COMPUTER_AUTHORIZED' | 'COMPUTER_REVOKED' }> => (
    event.kind !== 'COMPUTER_AUTHORIZED' && event.kind !== 'COMPUTER_REVOKED'
  ));
  return resultEvents.map((event) => {
    const candidate = byResultId.get(event.resultId);
    if (event.kind === 'RESULT_PUBLISHED') return {
      id: event.id,
      kind: 'status',
      title: 'Your result was published.',
      detail: `${event.objectLabel} is now visible on your profile.`,
      time: formatRelativeActivityTime(event.createdAt),
      ...(candidate ? { candidate } : {}),
      unread: event.unread,
    };
    if (event.kind === 'RESULT_INDEPENDENTLY_SUPPORTED') return {
      id: event.id,
      kind: 'support',
      title: 'Your result received independent support.',
      detail: `${event.objectLabel} now has ${event.acceptedSubmissionCount} accepted independent results.`,
      time: formatRelativeActivityTime(event.createdAt),
      ...(candidate ? { candidate } : {}),
      unread: event.unread,
    };
    if (event.kind === 'RESULT_STATUS_CHANGED' && event.eventSubtype === 'SUBMISSION_INVALIDATED') return {
      id: event.id,
      kind: 'status',
      title: 'An accepted analysis was withdrawn.',
      detail: `${event.objectLabel} was recalculated without that analysis.`,
      time: formatRelativeActivityTime(event.createdAt),
      ...(candidate ? { candidate } : {}),
      unread: event.unread,
    };

    return {
      id: event.id,
      kind: 'status',
      title: 'A published result changed.',
      detail: `${event.objectLabel} was updated after additional evidence.`,
      time: formatRelativeActivityTime(event.createdAt),
      ...(candidate ? { candidate } : {}),
      unread: event.unread,
    };
  });
}

function ActivityRow({ item, onOpen }: { item: ActivityItem; onOpen: (post: FeedPost) => void }) {
  const icon = item.kind === 'support' ? 'spark' : item.kind === 'external' ? 'external' : 'check';
  const content = <><span className="activity-icon"><Icon name={icon} size={19} /></span><span className="activity-copy"><strong>{item.title}</strong><small>{item.detail}</small></span><time>{item.time}</time>{item.candidate ? <Icon name="arrow" size={16} /> : null}</>;
  return item.candidate
    ? <button className={`activity-row activity-link ${item.unread ? 'unread' : ''}`} onClick={() => onOpen(item.candidate!)}>{content}</button>
    : <div className={`activity-row activity-notice ${item.unread ? 'unread' : ''}`}>{content}</div>;
}

export function ActivityView({ activities, freshness, onRead, onOpen, onEmptyAction, emptyActionLabel = 'Go to your profile' }: { activities: ActivityItem[]; freshness?: CommunityDataFreshness; onRead: () => void; onOpen: (post: FeedPost) => void; onEmptyAction: () => void; emptyActionLabel?: string }) {
  // Keep unread highlighting while the person reads; mark read when they leave.
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;
  const pendingRead = useRef<number | undefined>(undefined);
  useEffect(() => {
    // A deferred call survives StrictMode's simulated unmount/remount.
    if (pendingRead.current !== undefined) window.clearTimeout(pendingRead.current);
    return () => { pendingRead.current = window.setTimeout(() => onReadRef.current(), 0); };
  }, []);
  return (
    <main className="utility-main activity-main view-enter"><OfflineFreshnessNotice freshness={[freshness]} /><h1 className="sr-only">Notifications</h1>{activities.length ? <section className="activity-list">{activities.map((item) => <ActivityRow key={item.id} item={item} onOpen={onOpen} />)}</section> : <section className="social-empty"><Icon name="bell" size={36} /><h2>No activity yet.</h2><PrimaryButton onClick={onEmptyAction} icon={<Icon name="arrow" size={18} />}>{emptyActionLabel}</PrimaryButton></section>}
    </main>
  );
}
