import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  accounts,
  billingSubscriptions,
  notes,
  sessions,
  users,
  workspaceMembers,
  workspaces,
} from '@/db/schema';
import { createHarness, type Harness } from './harness';
import { deleteOwnAccount, planAccountDeletion } from '@/server/account';

/**
 * Deleting your own account, as app stores and privacy law require.
 *
 * Alone in a workspace: the workspace and everything in it go, and a paid
 * plan is cancelled first. With teammates: the workspace stays with them and
 * is never left without an owner. A typed email confirms it; a shared demo
 * account cannot be deleted.
 */

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => h.cleanup());

let n = 0;
async function person(name: string) {
  n++;
  const [u] = await h.db.insert(users).values({ email: `${name.toLowerCase()}-${n}@example.test`, name }).returning();
  return u!;
}
async function workspace(name: string, isDemo = false) {
  n++;
  const [w] = await h.db.insert(workspaces).values({ name, slug: `${name.toLowerCase()}-${n}`, isDemo }).returning();
  return w!;
}
async function join(workspaceId: string, userId: string, role: 'owner' | 'admin' | 'manager' | 'member' | 'viewer') {
  await h.db.insert(workspaceMembers).values({ workspaceId, userId, role, status: 'active' });
}

const noCancel = async () => {
  throw new Error('should not cancel');
};

describe('alone in a workspace', () => {
  it('deletes the person, the workspace and everything in it, cancelling the plan first', async () => {
    const solo = await person('Solo');
    const ws = await workspace('Solo Studio');
    await join(ws.id, solo.id, 'owner');
    await h.db.insert(accounts).values({ workspaceId: ws.id, name: 'Client Co' });
    await h.db.insert(sessions).values({ userId: solo.id, tokenHash: `t-${n}`, expiresAt: new Date(Date.now() + 86_400_000) } as never);
    await h.db.insert(billingSubscriptions).values({
      workspaceId: ws.id,
      stripeSubscriptionId: 'sub_123',
      status: 'active',
      trialEndsAt: new Date(),
    } as never);

    const cancelled: string[] = [];
    const plan = await deleteOwnAccount(h.db, solo.id, `  ${solo.email.toUpperCase()} `, async (id) => {
      cancelled.push(id);
    });

    expect(plan.deleted.map((w) => w.name)).toEqual(['Solo Studio']);
    expect(cancelled).toEqual(['sub_123']);
    expect(await h.db.select().from(users).where(eq(users.id, solo.id))).toHaveLength(0);
    expect(await h.db.select().from(workspaces).where(eq(workspaces.id, ws.id))).toHaveLength(0);
    expect(await h.db.select().from(accounts).where(eq(accounts.workspaceId, ws.id))).toHaveLength(0);
    expect(await h.db.select().from(sessions).where(eq(sessions.userId, solo.id))).toHaveLength(0);
  });

  it('deletes nothing if the plan cannot be cancelled', async () => {
    const payer = await person('Payer');
    const ws = await workspace('Paid Shop');
    await join(ws.id, payer.id, 'owner');
    await h.db.insert(billingSubscriptions).values({
      workspaceId: ws.id,
      stripeSubscriptionId: 'sub_456',
      status: 'active',
      trialEndsAt: new Date(),
    } as never);

    await expect(
      deleteOwnAccount(h.db, payer.id, payer.email, async () => {
        throw new Error('Stripe could not be reached.');
      }),
    ).rejects.toThrow(/Stripe/);
    expect(await h.db.select().from(users).where(eq(users.id, payer.id))).toHaveLength(1);
    expect(await h.db.select().from(workspaces).where(eq(workspaces.id, ws.id))).toHaveLength(1);
  });
});

describe('with teammates', () => {
  it('leaves the workspace to them and hands ownership to the most senior', async () => {
    const owner = await person('Owner');
    const manager = await person('Manager');
    const admin = await person('Admin');
    const ws = await workspace('Shared Agency');
    await join(ws.id, owner.id, 'owner');
    await join(ws.id, manager.id, 'manager');
    await join(ws.id, admin.id, 'admin');
    await h.db.insert(notes).values({ workspaceId: ws.id, authorId: owner.id, body: 'Call notes', subjectType: 'account', subjectId: 'acc_x' });

    expect((await planAccountDeletion(h.db, owner.id)).left).toEqual([{ id: ws.id, name: 'Shared Agency', newOwner: 'Admin' }]);
    await deleteOwnAccount(h.db, owner.id, owner.email, noCancel);

    expect(await h.db.select().from(workspaces).where(eq(workspaces.id, ws.id))).toHaveLength(1);
    const roles = await h.db
      .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, ws.id));
    expect(roles.find((r) => r.userId === admin.id)?.role).toBe('owner');
    expect(roles.some((r) => r.userId === owner.id)).toBe(false);

    // The note stays for the team, without the deleted person's name.
    const [note] = await h.db.select().from(notes).where(eq(notes.workspaceId, ws.id));
    expect(note!.body).toBe('Call notes');
    expect(note!.authorId).toBeNull();
  });

  it('changes no roles when another owner remains', async () => {
    const a = await person('Ann');
    const b = await person('Ben');
    const c = await person('Cal');
    const ws = await workspace('Two Owners');
    await join(ws.id, a.id, 'owner');
    await join(ws.id, b.id, 'owner');
    await join(ws.id, c.id, 'member');
    await deleteOwnAccount(h.db, a.id, a.email, noCancel);
    const [cal] = await h.db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, ws.id), eq(workspaceMembers.userId, c.id)));
    expect(cal!.role).toBe('member');
  });
});

describe('safety', () => {
  it('needs the person’s own email typed exactly', async () => {
    const p = await person('Careful');
    const ws = await workspace('Careful Co');
    await join(ws.id, p.id, 'owner');
    await expect(deleteOwnAccount(h.db, p.id, 'someone@else.test', noCancel)).rejects.toThrow(/Type your own email/);
    expect(await h.db.select().from(users).where(eq(users.id, p.id))).toHaveLength(1);
  });

  it('refuses a shared demo account', async () => {
    const demoUser = await person('Demo');
    const ws = await workspace('Demo Labs', true);
    await join(ws.id, demoUser.id, 'owner');
    await expect(deleteOwnAccount(h.db, demoUser.id, demoUser.email, noCancel)).rejects.toThrow(/demo account/);
    expect(await h.db.select().from(workspaces).where(eq(workspaces.id, ws.id))).toHaveLength(1);
  });
});
