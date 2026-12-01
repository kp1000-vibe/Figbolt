import { and, asc, eq, ne } from 'drizzle-orm';
import { billingSubscriptions, users, workspaceMembers, workspaces, type Role } from '@/db/schema';
import type { Database } from '@/db/client';
import { ValidationError } from './context';

/**
 * Deleting your own account.
 *
 * App stores, and privacy law, require that a person can delete their account
 * and its data themselves. What happens to each workspace they belong to:
 *
 *   - they are its only member: the workspace is deleted, and with it every
 *     record in it (every table hangs off the workspace with ON DELETE
 *     CASCADE), and a paid plan is cancelled first so nobody is charged for
 *     a workspace that no longer exists
 *   - teammates remain: the workspace stays with them; if the person was its
 *     only owner, the most senior remaining teammate (by role, then by who
 *     joined first) becomes owner, so it is never left without one
 *
 * Then the person's own row goes, taking their sessions, memberships and
 * personal connections with it (all cascade); records they authored in a
 * shared workspace keep their content and lose the name (SET NULL).
 *
 * Demo workspaces are shared sign-ins for trying the product; their accounts
 * cannot be deleted from inside, or the demo would break for everyone.
 */

const SENIORITY: Role[] = ['owner', 'admin', 'manager', 'member', 'viewer'];

export type DeletionPlan = {
  /** Workspaces deleted entirely, because the person is their only member. */
  deleted: { id: string; name: string }[];
  /** Workspaces that stay with teammates. */
  left: { id: string; name: string; newOwner: string | null }[];
};

export async function planAccountDeletion(db: Database, userId: string): Promise<DeletionPlan> {
  const mine = await db
    .select({ id: workspaces.id, name: workspaces.name, isDemo: workspaces.isDemo, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, userId));

  if (mine.some((w) => w.isDemo)) {
    throw new ValidationError('This is a shared demo account, so it cannot be deleted. Sign up for your own account to try deletion.');
  }

  const plan: DeletionPlan = { deleted: [], left: [] };
  for (const w of mine) {
    const others = await db
      .select({ userId: workspaceMembers.userId, role: workspaceMembers.role, name: users.name, joined: workspaceMembers.createdAt })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, w.id), ne(workspaceMembers.userId, userId), eq(workspaceMembers.status, 'active')))
      .orderBy(asc(workspaceMembers.createdAt));

    if (others.length === 0) {
      plan.deleted.push({ id: w.id, name: w.name });
      continue;
    }
    const ownerRemains = others.some((o) => o.role === 'owner');
    const heir = ownerRemains
      ? null
      : [...others].sort((a, b) => SENIORITY.indexOf(a.role) - SENIORITY.indexOf(b.role))[0]!;
    plan.left.push({ id: w.id, name: w.name, newOwner: heir?.name ?? null });
  }
  return plan;
}

/**
 * Carry it out. `confirmEmail` must match the account's own address: a typed
 * confirmation, so a stray click or a borrowed open session cannot do it.
 */
export async function deleteOwnAccount(
  db: Database,
  userId: string,
  confirmEmail: string,
  cancelSubscription: (stripeSubscriptionId: string) => Promise<void>,
): Promise<DeletionPlan> {
  const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  if (!me) throw new ValidationError('That account no longer exists.');
  if (me.email.trim().toLowerCase() !== confirmEmail.trim().toLowerCase()) {
    throw new ValidationError('Type your own email address exactly to confirm.');
  }

  const plan = await planAccountDeletion(db, userId);

  for (const w of plan.deleted) {
    const [sub] = await db
      .select({ id: billingSubscriptions.stripeSubscriptionId, status: billingSubscriptions.status })
      .from(billingSubscriptions)
      .where(eq(billingSubscriptions.workspaceId, w.id))
      .limit(1);
    // Cancel before deleting: if Stripe cannot be reached, stop here rather
    // than leave a subscription charging for a workspace that is gone.
    if (sub?.id && sub.status !== 'canceled') await cancelSubscription(sub.id);
    await db.delete(workspaces).where(eq(workspaces.id, w.id));
  }

  for (const w of plan.left) {
    const others = await db
      .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, w.id), ne(workspaceMembers.userId, userId), eq(workspaceMembers.status, 'active')))
      .orderBy(asc(workspaceMembers.createdAt));
    if (!others.some((o) => o.role === 'owner')) {
      const heir = [...others].sort((a, b) => SENIORITY.indexOf(a.role) - SENIORITY.indexOf(b.role))[0];
      if (heir) {
        await db
          .update(workspaceMembers)
          .set({ role: 'owner' })
          .where(and(eq(workspaceMembers.workspaceId, w.id), eq(workspaceMembers.userId, heir.userId)));
      }
    }
  }

  // Sessions, memberships, personal connections and the rest cascade.
  await db.delete(users).where(eq(users.id, userId));
  return plan;
}
