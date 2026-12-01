'use server';

import { z } from 'zod';
import { requireCtx, ValidationError } from '@/server/context';
import { checkRateLimit } from '@/server/rate-limit';
import { record } from '@/server/audit';
import { destroySession } from '@/lib/auth/session';

export type DeleteAccountState = { ok: boolean; message: string };

const schema = z.object({ confirmEmail: z.string().trim().min(3).max(320) });

/**
 * Delete the signed-in person's own account. Only ever their own: the user is
 * taken from the session, never from the request.
 */
export async function deleteMyAccountAction(input: z.input<typeof schema>): Promise<DeleteAccountState> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, message: 'Type your email address to confirm.' };

  const ctx = await requireCtx();
  if (!ctx.userId) return { ok: false, message: 'Sign in again to delete your account.' };

  const limit = await checkRateLimit(`delete-account:${ctx.userId}`, 5, 3600);
  if (!limit.allowed) return { ok: false, message: 'Too many attempts. Try again in an hour.' };

  const { deleteOwnAccount } = await import('@/server/account');
  const { stripe, billingConfigured } = await import('@/server/billing/stripe');

  try {
    const plan = await deleteOwnAccount(ctx.db, ctx.userId, parsed.data.confirmEmail, async (subscriptionId) => {
      if (!billingConfigured()) return;
      await stripe('DELETE', `/subscriptions/${encodeURIComponent(subscriptionId)}`);
    });
    // Left on the record of each workspace teammates keep, so they can see
    // who left. A deleted workspace has no log left to write to.
    for (const w of plan.left) {
      await record({ ...ctx, workspaceId: w.id, userId: null }, {
        action: 'account.deleted',
        resourceType: 'user',
        resourceId: ctx.userId,
        riskLevel: 'high',
        metadata: { newOwner: w.newOwner },
      }).catch(() => {});
    }
    await destroySession().catch(() => {});
    const gone = plan.deleted.length;
    return {
      ok: true,
      message:
        gone > 0
          ? 'Your account and your workspace have been deleted.'
          : 'Your account has been deleted. Your teammates keep the shared workspace.',
    };
  } catch (err) {
    if (err instanceof ValidationError) return { ok: false, message: err.message };
    console.error('[account] deletion failed:', (err as Error).message);
    return { ok: false, message: 'Your account could not be deleted. Nothing was removed. Try again, or email us.' };
  }
}
