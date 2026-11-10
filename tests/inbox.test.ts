import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notifications } from '@/db/schema';
import { createHarness, type Harness } from './harness';
import { inboxCounts, listInbox, resolveNotification, snoozeNotification } from '@/server/inbox';

/**
 * The inbox badge must agree with the inbox list: an item someone snoozed or
 * finished is gone from both, and nothing from another workspace is counted.
 */

let h: Harness;
let ids: string[];
beforeAll(async () => {
  h = await createHarness();
  const row = (workspaceId: string, title: string) => ({
    workspaceId, kind: 'follow_up' as const, title, whatHappened: 'x', whyItMatters: 'y',
  });
  const made = await h.db
    .insert(notifications)
    .values([row(h.workspaceId, 'one'), row(h.workspaceId, 'two'), row(h.workspaceId, 'three'), row(h.otherWorkspaceId, 'theirs')])
    .returning({ id: notifications.id });
  ids = made.map((m) => m.id);
});
afterAll(async () => h.cleanup());

describe('inbox counts', () => {
  it('match the list, and leave out snoozed and finished items', async () => {
    const ctx = h.ctxFor('owner');
    const total = async () => (await inboxCounts(ctx))['total'];
    const listed = async () => (await listInbox(ctx, { limit: 50 })).length;

    expect(await total()).toBe(3);
    expect(await listed()).toBe(3);

    await snoozeNotification(ctx, ids[0]!, 3);
    expect(await total()).toBe(2);
    expect(await listed()).toBe(2);

    await resolveNotification(ctx, ids[1]!);
    expect(await total()).toBe(1);
    expect(await listed()).toBe(1);
  });

  it("cannot snooze or finish another workspace's item", async () => {
    const ctx = h.ctxFor('owner');
    await snoozeNotification(ctx, ids[3]!, 3);
    await resolveNotification(ctx, ids[3]!);
    expect((await inboxCounts(h.otherCtx))['total']).toBe(1);
  });
});
