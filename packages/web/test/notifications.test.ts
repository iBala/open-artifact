import { describe, expect, it } from 'vitest';
import { consolidateNotifications } from '../src/components/Notifications.js';
import type { NotificationView } from '../src/api.js';

function make(overrides: Partial<NotificationView>): NotificationView {
  return {
    id: 'ntf_1',
    type: 'comment',
    createdAt: '2026-12-23T10:00:00.000Z',
    read: false,
    actor: { email: 'alice@example.com', displayName: 'Alice' },
    artifact: { id: 'art_1', slug: 'q4-plan', title: 'Q4 Plan' },
    threadId: 'thr_1',
    summary: 'Alice commented on Q4 Plan',
    ...overrides,
  };
}

describe('consolidateNotifications', () => {
  it('groups multiple comments and replies on the same artifact into one row', () => {
    const grouped = consolidateNotifications([
      make({ id: 'ntf_3', type: 'reply', actor: { email: 'bob@example.com', displayName: 'Bob' } }),
      make({ id: 'ntf_2', type: 'comment', read: true }),
      make({ id: 'ntf_1', type: 'comment' }),
    ]);

    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.count).toBe(3);
    expect(grouped[0]!.unreadIds).toEqual(['ntf_3', 'ntf_1']);
    expect(grouped[0]!.read).toBe(false);
    expect(grouped[0]!.summary).toBe('Bob and Alice added 3 comments on Q4 Plan');
  });

  it('keeps distinct categories and deleted notifications separate', () => {
    const grouped = consolidateNotifications([
      make({ id: 'ntf_a', type: 'assigned', summary: 'Alice assigned you a comment on Q4 Plan' }),
      make({ id: 'ntf_b', type: 'deleted', artifact: null, summary: 'Bob deleted Old Draft' }),
      make({ id: 'ntf_c', type: 'permission-change', summary: 'Bob changed sharing permissions on Q4 Plan' }),
    ]);

    expect(grouped).toHaveLength(3);
    expect(grouped.map((g) => g.badge)).toEqual(['Assigned', 'Deleted', 'Sharing']);
  });
});
