'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireCtx, ValidationError } from '@/server/context';
import { AuthorizationError } from '@/lib/security/permissions';
import { openPortal, startCheckout, syncSeats } from '@/server/billing';
import { StripeError } from '@/server/billing/stripe';
import type { ActionResult } from '@/app/actions';

async function guard<T>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ValidationError || err instanceof AuthorizationError || err instanceof StripeError) {
      return { ok: false, error: err.message };
    }
    console.error('[billing-action] unhandled error:', err);
    return { ok: false, error: 'Something went wrong. The error has been logged.' };
  }
}

const choice = z.object({ plan: z.enum(['solo', 'team']), interval: z.enum(['month', 'year']) });

/** Send the admin to Stripe Checkout. Card details are entered on Stripe, never here. */
export async function checkoutAction(input: unknown): Promise<ActionResult<{ url: string }>> {
  return guard(async () => {
    const parsed = choice.safeParse(input);
    if (!parsed.success) return { ok: false, error: 'Pick a plan.' };
    const ctx = await requireCtx();
    const url = await startCheckout(ctx, parsed.data);
    return { ok: true, data: { url } };
  });
}

export async function portalAction(): Promise<ActionResult<{ url: string }>> {
  return guard(async () => {
    const ctx = await requireCtx();
    return { ok: true, data: { url: await openPortal(ctx) } };
  });
}

export async function syncSeatsAction(): Promise<ActionResult<{ seats: number }>> {
  return guard(async () => {
    const ctx = await requireCtx();
    const r = await syncSeats(ctx);
    revalidatePath('/settings/billing');
    return {
      ok: true,
      data: { seats: r.seats },
      message: r.changed ? `Now paying for ${r.seats} seat${r.seats === 1 ? '' : 's'}, prorated.` : 'Seats already match your team.',
    };
  });
}
