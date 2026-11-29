'use server';

import { revalidatePath } from 'next/cache';
import { requireCtx, ValidationError } from '@/server/context';
import { AuthorizationError } from '@/lib/security/permissions';
import { checkRateLimit } from '@/server/rate-limit';

export type FindEmailsState = {
  ok: boolean;
  message: string;
  found?: number;
  proposed?: number;
};

/**
 * Search the signed-in person's own mailbox for one customer and queue what
 * it finds for approval. Nothing reaches the account until someone approves.
 */
export async function findAccountEmailsAction(accountId: string, keywords: string): Promise<FindEmailsState> {
  if (!accountId) return { ok: false, message: 'Missing account.' };
  const ctx = await requireCtx();

  const limit = await checkRateLimit(`mail-search:${ctx.workspaceId}:${ctx.userId}`, 30, 3600);
  if (!limit.allowed) return { ok: false, message: 'Too many mailbox searches this hour. Try again later.' };

  try {
    const { findAccountEmails } = await import('@/server/integrations/mail-search');
    const result = await findAccountEmails(ctx, accountId, { keywords: String(keywords ?? '').slice(0, 120) });

    revalidatePath(`/accounts/${accountId}`);
    revalidatePath('/inbox');
    revalidatePath('/agents');
    revalidatePath('/home');

    const n = result.proposed.length;
    let message: string;
    if (result.found === 0) {
      message = 'No emails with this customer were found in your mailbox.';
    } else if (n === 0) {
      message = `Found ${result.found}, all already in Figbolt or waiting for approval.`;
    } else {
      message = `Found ${result.found} email${result.found === 1 ? '' : 's'}. ${n} change${n === 1 ? ' is' : 's are'} waiting for your approval below.`;
    }
    return { ok: true, message, found: result.found, proposed: n };
  } catch (err) {
    if (err instanceof ValidationError || err instanceof AuthorizationError) return { ok: false, message: err.message };
    console.error('[accounts] mailbox search failed:', (err as Error).message);
    return { ok: false, message: 'The mailbox search failed. Try again, or reconnect the mailbox in Integrations.' };
  }
}
