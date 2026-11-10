import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { integrations, users, workspaceMembers } from '@/db/schema';
import { createHarness, type Harness } from './harness';
import { connectIntegration, disconnectIntegration, listIntegrations } from '@/server/integrations/manage';
import type { Ctx } from '@/server/context';

/**
 * Whose connection is whose.
 *
 * A personal connection (a mailbox, a Pocket, a Zoom login) belongs to the
 * person who made it: a teammate neither sees it as their own nor can
 * disconnect it. A workspace-wide one (Slack) has no owner, and connecting it
 * again must reuse its row rather than add another.
 */

let h: Harness;
let alex: Ctx;
let sam: Ctx;

beforeAll(async () => {
  h = await createHarness();
  alex = h.ctxFor('owner');
  const [second] = await h.db.insert(users).values({ email: `sam-${Date.now()}@example.test`, name: 'Sam Teammate' }).returning();
  await h.db.insert(workspaceMembers).values({ workspaceId: h.workspaceId, userId: second!.id, role: 'admin', status: 'active' });
  sam = { ...h.ctxFor('admin'), userId: second!.id, actor: { type: 'user', id: second!.id, label: 'Sam Teammate' } };
});
afterAll(async () => h.cleanup());

const rowsFor = (provider: 'slack' | 'gmail') =>
  h.db.select().from(integrations).where(and(eq(integrations.workspaceId, h.workspaceId), eq(integrations.provider, provider)));
const statusFor = async (ctx: Ctx, provider: string) => (await listIntegrations(ctx)).find((r) => r.provider === provider)?.status;

describe('a workspace-wide connection', () => {
  it('reconnects into the same row instead of adding another', async () => {
    await connectIntegration(alex, 'slack');
    await connectIntegration(alex, 'slack');
    expect(await rowsFor('slack')).toHaveLength(1);

    await disconnectIntegration(alex, 'slack');
    expect(await statusFor(alex, 'slack')).toBe('disconnected');

    await connectIntegration(alex, 'slack');
    expect(await rowsFor('slack')).toHaveLength(1);
    expect(await statusFor(alex, 'slack')).toBe('demo');
    // Shared: a teammate sees it connected too.
    expect(await statusFor(sam, 'slack')).toBe('demo');
  });

  it('cleans up duplicate rows left by the old behaviour', async () => {
    await h.db.insert(integrations).values({ workspaceId: h.workspaceId, provider: 'slack', userId: null, status: 'disconnected', mode: 'demo' });
    expect(await rowsFor('slack')).toHaveLength(2);
    expect(await statusFor(alex, 'slack')).toBe('demo');
    await connectIntegration(alex, 'slack');
    expect(await rowsFor('slack')).toHaveLength(1);
  });
});

describe('a personal connection', () => {
  it('shows as connected only to the person who connected it', async () => {
    await connectIntegration(alex, 'gmail');
    expect(await statusFor(alex, 'gmail')).toBe('demo');
    expect(await statusFor(sam, 'gmail')).toBe('disconnected');
  });

  it("is not disconnected by a teammate disconnecting theirs", async () => {
    await connectIntegration(sam, 'gmail');
    expect(await rowsFor('gmail')).toHaveLength(2);

    await disconnectIntegration(sam, 'gmail');
    expect(await statusFor(sam, 'gmail')).toBe('disconnected');
    expect(await statusFor(alex, 'gmail')).toBe('demo');
  });

  it('never appears in another workspace', async () => {
    expect(await statusFor(h.otherCtx, 'gmail')).toBe('disconnected');
    expect(await statusFor(h.otherCtx, 'slack')).toBe('disconnected');
  });
});
