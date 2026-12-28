/**
 * The bell, consolidated notification feed, and optional desktop notifications.
 *
 * Related notifications (e.g. multiple comments/replies/suggestions on the same
 * document) are consolidated into a single scannable row so active documents do
 * not flood the panel. Users can also opt in to browser Desktop Notifications.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { endpoints, type NotificationView, type AccessRequest } from '../api.js';
import { Button, RelativeTime, Spinner, EmptyState } from './primitives.js';
import { Avatar } from './Sidebar.js';

const DESKTOP_PREF_KEY = 'oa.notifications.desktop';

export type DesktopStatus = 'unsupported' | 'default' | 'granted' | 'denied';

export function desktopNotificationStatus(): DesktopStatus {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export function isDesktopEnabled(): boolean {
  try {
    return localStorage.getItem(DESKTOP_PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setDesktopEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(DESKTOP_PREF_KEY, enabled ? 'on' : 'off');
  } catch {
    // Ignore storage errors in private browsing.
  }
}

export interface ConsolidatedNotification {
  key: string;
  ids: string[];
  unreadIds: string[];
  read: boolean;
  count: number;
  type: NotificationView['type'];
  createdAt: string;
  actor: NotificationView['actor'];
  artifact: NotificationView['artifact'];
  threadId: string | null;
  summary: string;
  badge: string;
}

function groupCategory(type: NotificationView['type']): string {
  if (type === 'comment' || type === 'reply') return 'discussion';
  return type;
}

function badgeFor(type: NotificationView['type']): string {
  switch (type) {
    case 'assigned':
      return 'Assigned';
    case 'mention':
      return 'Tagged';
    case 'suggestion':
      return 'Suggestion';
    case 'comment':
    case 'reply':
      return 'Comment';
    case 'deleted':
      return 'Deleted';
    case 'permission-change':
      return 'Sharing';
    case 'share':
      return 'Shared';
    case 'access-request':
      return 'Access';
  }
}

function actorLabel(actor: NotificationView['actor']): string {
  return actor?.displayName ?? actor?.email ?? 'Somebody';
}

function formatGroupSummary(items: NotificationView[]): string {
  const latest = items[0]!;
  if (items.length === 1) return latest.summary;

  const uniqueActors: string[] = [];
  for (const item of items) {
    const name = actorLabel(item.actor);
    if (!uniqueActors.includes(name)) uniqueActors.push(name);
  }
  const who =
    uniqueActors.length === 1
      ? uniqueActors[0]!
      : uniqueActors.length === 2
        ? `${uniqueActors[0]} and ${uniqueActors[1]}`
        : `${uniqueActors[0]} and ${uniqueActors.length - 1} others`;
  const what = latest.artifact?.title ?? 'a document';

  switch (groupCategory(latest.type)) {
    case 'discussion':
      return `${who} added ${items.length} comments on ${what}`;
    case 'suggestion':
      return `${who} made ${items.length} suggestions on ${what}`;
    case 'mention':
      return `${who} tagged you ${items.length} times on ${what}`;
    case 'assigned':
      return `${who} assigned you ${items.length} comments on ${what}`;
    case 'permission-change':
      return `${who} updated sharing ${items.length} times on ${what}`;
    default:
      return `${latest.summary} (+${items.length - 1} more)`;
  }
}

/**
 * Consolidates related notifications (same artifact + category) while keeping
 * newest-first order and preserving all underlying IDs for batch mark-read.
 */
export function consolidateNotifications(items: NotificationView[]): ConsolidatedNotification[] {
  const byKey = new Map<string, NotificationView[]>();
  const order: string[] = [];

  for (const item of items) {
    const cat = groupCategory(item.type);
    const key = item.artifact ? `${cat}:${item.artifact.id}` : `${cat}:${item.id}`;
    const bucket = byKey.get(key);
    if (bucket) {
      bucket.push(item);
    } else {
      byKey.set(key, [item]);
      order.push(key);
    }
  }

  return order.map((key) => {
    const bucket = byKey.get(key)!;
    const latest = bucket[0]!;
    const unreadIds = bucket.filter((i) => !i.read).map((i) => i.id);
    return {
      key,
      ids: bucket.map((i) => i.id),
      unreadIds,
      read: unreadIds.length === 0,
      count: bucket.length,
      type: latest.type,
      createdAt: latest.createdAt,
      actor: latest.actor,
      artifact: latest.artifact,
      threadId: latest.threadId,
      summary: formatGroupSummary(bucket),
      badge: badgeFor(latest.type),
    };
  });
}

/**
 * Polls notifications in the background and fires consolidated browser desktop
 * notifications when brand-new unread items arrive (never on initial page load).
 */
export function useNotificationPolling(
  onOpenArtifact: (slug: string, threadId: string | null) => void,
  refreshTrigger: boolean,
) {
  const [unread, setUnread] = useState(0);
  const seenIds = useRef<Set<string> | null>(null);
  const openRef = useRef(onOpenArtifact);
  openRef.current = onOpenArtifact;

  useEffect(() => {
    let alive = true;

    const check = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      endpoints
        .notifications()
        .then((response) => {
          if (!alive) return;
          setUnread(response.unread);

          const freshUnread = response.notifications.filter((n) => !n.read);
          if (seenIds.current === null) {
            seenIds.current = new Set(response.notifications.map((n) => n.id));
            return;
          }

          const newlyArrived = freshUnread.filter((n) => !seenIds.current!.has(n.id));
          for (const n of response.notifications) seenIds.current.add(n.id);

          if (
            newlyArrived.length > 0 &&
            desktopNotificationStatus() === 'granted' &&
            isDesktopEnabled()
          ) {
            const grouped = consolidateNotifications(newlyArrived);
            const first = grouped[0]!;
            const title =
              grouped.length === 1
                ? `Open Artifact · ${first.badge}`
                : `Open Artifact · ${newlyArrived.length} new notifications`;
            const body =
              grouped.length === 1
                ? first.summary
                : `${first.summary} (+${grouped.length - 1} more)`;
            try {
              const note = new Notification(title, {
                body,
                tag: 'open-artifact-notifications',
              });
              note.onclick = () => {
                window.focus();
                if (first.artifact) openRef.current(first.artifact.slug, first.threadId);
                note.close();
              };
            } catch {
              // Some mobile browsers expose Notification without a constructor.
            }
          }
        })
        .catch(() => undefined);
    };

    const onVisibilityChange = () => {
      if (!document.hidden) check();
    };

    check();
    const timer = setInterval(check, 30_000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshTrigger]);

  return { unread, setUnread };
}

type FilterTab = 'all' | 'unread' | 'direct';

export function NotificationsPanel({
  onOpenArtifact,
  onClose,
  onCountChanged,
  anchorClass = 'top-12 left-[calc(100%+8px)]',
}: {
  onOpenArtifact: (slug: string, threadId: string | null) => void;
  onClose: () => void;
  /** So the bell's count keeps up without waiting for the next poll. */
  onCountChanged: (unread: number) => void;
  anchorClass?: string;
}) {
  const [items, setItems] = useState<NotificationView[] | null>(null);
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [desktopStatus, setDesktopStatus] = useState<DesktopStatus>(desktopNotificationStatus);
  const [desktopOn, setDesktopOn] = useState<boolean>(isDesktopEnabled);

  function load() {
    endpoints
      .notifications()
      .then((response) => {
        setItems(response.notifications);
        onCountChanged(response.unread);
      })
      .catch(() => setItems([]));
    endpoints
      .accessRequests()
      .then((response) => setRequests(response.requests))
      .catch(() => setRequests([]));
  }

  useEffect(load, []);

  async function decide(request: AccessRequest, grant: boolean) {
    setBusy(request.id);
    try {
      await endpoints.decideAccessRequest(request.id, grant);
      load();
    } finally {
      setBusy(null);
    }
  }

  async function enableDesktop() {
    if (desktopNotificationStatus() === 'unsupported') return;
    const permission = await Notification.requestPermission();
    setDesktopStatus(permission);
    if (permission === 'granted') {
      setDesktopEnabled(true);
      setDesktopOn(true);
    }
  }

  function toggleDesktop() {
    const next = !desktopOn;
    setDesktopEnabled(next);
    setDesktopOn(next);
  }

  const grouped = useMemo(() => {
    if (!items) return null;
    const all = consolidateNotifications(items);
    if (filter === 'unread') return all.filter((g) => !g.read);
    if (filter === 'direct') {
      return all.filter((g) => g.type === 'assigned' || g.type === 'mention' || g.type === 'permission-change' || g.type === 'deleted');
    }
    return all;
  }, [items, filter]);

  const unread = items?.filter((item) => !item.read).length ?? 0;

  return (
    <div
      className={`oa-pop absolute z-30 flex max-h-[72vh] w-[356px] flex-col overflow-hidden rounded-[--radius-lg] border border-line bg-surface shadow-[--shadow-pop] ${anchorClass}`}
    >
      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line px-3">
        <h2 className="text-[12px] font-semibold uppercase tracking-[0.05em] text-ink-3">
          Notifications
        </h2>
        <div className="flex items-center gap-2.5">
          {desktopStatus === 'granted' && (
            <button
              type="button"
              onClick={toggleDesktop}
              title={desktopOn ? 'Disable desktop alerts' : 'Enable desktop alerts'}
              className="text-[11px] text-ink-3 transition-colors hover:text-ink"
            >
              Desktop: {desktopOn ? 'On' : 'Off'}
            </button>
          )}
          {unread > 0 && (
            <button
              type="button"
              onClick={() => void endpoints.markAllNotificationsRead().then(load)}
              className="text-[11.5px] font-medium text-accent transition-opacity hover:opacity-80"
            >
              Mark all read
            </button>
          )}
        </div>
      </header>

      {/* Filter pills */}
      <div className="flex items-center gap-1 border-b border-line-2 px-3 py-1.5 text-[11.5px]">
        {(
          [
            ['all', 'All'],
            ['unread', 'Unread'],
            ['direct', 'Tagged & Assigned'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setFilter(id)}
            className={[
              'rounded-[--radius-xs] px-2 py-0.5 font-medium transition-colors',
              filter === id
                ? 'bg-sunken text-ink ring-1 ring-line'
                : 'text-ink-3 hover:text-ink',
            ].join(' ')}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Desktop permission prompt (shown only when permission has not been decided) */}
      {desktopStatus === 'default' && (
        <div className="flex items-center justify-between gap-2 border-b border-line-2 bg-sunken px-3 py-2 text-[12px]">
          <span className="text-ink-2">Get desktop alerts for new activity</span>
          <button
            type="button"
            onClick={() => void enableDesktop()}
            className="shrink-0 rounded-[--radius-xs] bg-accent px-2 py-0.5 text-[11.5px] font-medium text-on-accent hover:bg-accent-2"
          >
            Enable
          </button>
        </div>
      )}

      <div className="oa-scroll min-h-0 flex-1 overflow-y-auto">
        {requests.length > 0 && (
          <section className="border-b border-line bg-sunken px-3 py-2.5">
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-3">
              Waiting on you
            </h3>

            {requests.map((request) => (
              <div key={request.id} className="py-1.5">
                <p className="text-[12.5px] leading-relaxed text-ink">
                  Add <span className="font-medium">{request.email}</span> to{' '}
                  <span className="font-medium">{request.artifactTitle}</span>?
                </p>
                <div className="mt-1.5 flex gap-1.5">
                  <Button
                    size="sm"
                    tone="primary"
                    busy={busy === request.id}
                    onClick={() => void decide(request, true)}
                  >
                    Add them
                  </Button>
                  <Button size="sm" onClick={() => void decide(request, false)}>
                    No
                  </Button>
                </div>
              </div>
            ))}
          </section>
        )}

        {grouped === null && (
          <div className="grid h-24 place-items-center">
            <Spinner className="text-ink-3" />
          </div>
        )}

        {grouped?.length === 0 && requests.length === 0 && (
          <EmptyState title={filter === 'unread' ? 'All caught up' : 'Nothing yet'}>
            Comments, suggestions, tags, assignments, and sharing updates appear here.
          </EmptyState>
        )}

        {grouped?.map((group) => (
          <button
            key={group.key}
            type="button"
            onClick={() => {
              if (group.unreadIds.length === 1) {
                void endpoints.markNotificationRead(group.unreadIds[0]!).then(load);
              } else if (group.unreadIds.length > 1) {
                void endpoints.markNotificationsBatchRead(group.unreadIds).then(load);
              }
              if (group.artifact) {
                onOpenArtifact(group.artifact.slug, group.threadId);
                onClose();
              }
            }}
            className="flex w-full gap-2 border-b border-line-2 px-3 py-2.5 text-left transition-colors last:border-0 hover:bg-sunken"
          >
            <span
              aria-hidden="true"
              className={`mt-1.5 size-1.5 shrink-0 rounded-full ${
                group.read ? 'bg-transparent' : 'bg-accent'
              }`}
            />

            {group.actor ? (
              <Avatar email={group.actor.email} size={18} />
            ) : (
              <span aria-hidden="true" className="size-[18px] shrink-0 rounded-full bg-line" />
            )}

            <span className="min-w-0 flex-1">
              <span className="block text-[12.5px] leading-snug text-ink">{group.summary}</span>
              <span className="mt-1 flex items-center gap-1.5 text-[11px] text-ink-3">
                <span className="rounded bg-sunken px-1.5 py-0.5 text-[10px] font-medium text-ink-2 ring-1 ring-line">
                  {group.badge}
                </span>
                {group.count > 1 && (
                  <span className="rounded bg-accent-wash px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-accent">
                    {group.count}
                  </span>
                )}
                <RelativeTime iso={group.createdAt} />
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Compact icon-only bell button for the sidebar header & collapsed rail. */
export function NotificationsIconButton({
  unread,
  open,
  onToggle,
}: {
  unread: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
      title={unread > 0 ? `Notifications (${unread} unread)` : 'Notifications'}
      className={[
        'relative grid size-7 shrink-0 place-items-center rounded-[--radius-sm] transition-colors',
        open ? 'bg-sidebar-active text-ink' : 'text-ink-3 hover:bg-sidebar-hover hover:text-ink',
      ].join(' ')}
    >
      <BellIcon />
      {unread > 0 && (
        <span className="absolute -right-0.5 -top-0.5 grid h-[14px] min-w-[14px] place-items-center rounded-full bg-accent px-1 text-[9px] font-semibold tabular-nums leading-none text-on-accent">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </button>
  );
}

/** Full-width bell row (kept for compatibility). */
export function NotificationsButton({
  unread,
  open,
  onToggle,
}: {
  unread: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
      className={[
        'flex w-full items-center gap-2 rounded-[--radius-sm] px-1.5 py-1.5 text-left text-[12.5px] transition-colors',
        open ? 'bg-sunken text-ink' : 'text-ink-2 hover:bg-sunken hover:text-ink',
      ].join(' ')}
    >
      <BellIcon />
      <span className="flex-1">Notifications</span>
      {unread > 0 && (
        <span className="grid h-[16px] min-w-[16px] shrink-0 place-items-center rounded-full bg-accent px-1 text-[10px] font-semibold tabular-nums text-on-accent">
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </button>
  );
}

function BellIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2a4 4 0 0 0-4 4c0 2.5-.7 3.6-1.2 4.2-.3.3-.1.8.3.8h9.8c.4 0 .6-.5.3-.8C12.7 9.6 12 8.5 12 6a4 4 0 0 0-4-4ZM6.5 12.5a1.6 1.6 0 0 0 3 0"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
