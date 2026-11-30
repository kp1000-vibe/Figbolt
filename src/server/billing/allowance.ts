import { and, count, eq, gte, isNotNull, sql } from 'drizzle-orm';
import { emails, meetings, workspaces } from '@/db/schema';
import { getLanguageModel } from '@/lib/ai';
import { scope, type Ctx } from '../context';

/**
 * What a free workspace may have read by AI each month.
 *
 * The AI is the only cost that grows with use, so a workspace that is not
 * paying (on its trial, or with billing not switched on) has a monthly
 * allowance: conversations (calls, recordings, Zoom, DMs, voice memos) and
 * emails read by the model. Past it, everything is still stored, searchable
 * and on the timeline; only the AI reading waits until next month or an
 * upgrade, and the person is told so.
 *
 * Paying workspaces and demo workspaces have no limit, and nothing is counted
 * when the AI runs offline, because then it costs nothing.
 *
 * Set FREE_CONVERSATIONS_PER_MONTH / FREE_EMAILS_PER_MONTH to change the
 * limits; 0 means unlimited.
 */

export type AllowanceKind = 'conversations' | 'emails';

export function freeLimits(): Record<AllowanceKind, number> {
  const read = (name: string, fallback: number) => {
    const raw = process.env[name];
    const n = raw === undefined || raw === '' ? fallback : Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  };
  return {
    conversations: read('FREE_CONVERSATIONS_PER_MONTH', 100),
    emails: read('FREE_EMAILS_PER_MONTH', 100),
  };
}

function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Whether this workspace is on the free allowance rather than a paid plan. */
export async function onFreeAllowance(ctx: Ctx): Promise<boolean> {
  const [ws] = await ctx.db.select({ isDemo: workspaces.isDemo }).from(workspaces).where(eq(workspaces.id, ctx.workspaceId)).limit(1);
  if (!ws || ws.isDemo) return false;
  const { getBillingState } = await import('./index');
  const state = await getBillingState(ctx);
  return !(state.status === 'active' || state.status === 'canceling' || state.status === 'past_due');
}

/** What the AI has read for this workspace since the 1st of the month (UTC). */
export async function aiUsageThisMonth(ctx: Ctx, now = new Date()): Promise<Record<AllowanceKind, number>> {
  const since = monthStart(now);
  const [m] = await ctx.db
    .select({ n: count() })
    .from(meetings)
    .where(and(scope(ctx, meetings), gte(meetings.processedAt, since), isNotNull(meetings.intelligence)));
  // Only mail that came from a mailbox and was long enough to be read; the
  // copies Figbolt keeps of mail it sent are not read by the AI.
  const [e] = await ctx.db
    .select({ n: count() })
    .from(emails)
    .where(
      and(
        scope(ctx, emails),
        gte(emails.processedAt, since),
        isNotNull(emails.externalId),
        sql`length(${emails.bodyText}) > 80`,
      ),
    );
  return { conversations: Number(m?.n ?? 0), emails: Number(e?.n ?? 0) };
}

export type Allowance = { limited: boolean; used: number; limit: number; allowed: boolean };

export async function allowanceFor(ctx: Ctx, kind: AllowanceKind, now = new Date()): Promise<Allowance> {
  const limit = freeLimits()[kind];
  if (limit === 0 || !(await onFreeAllowance(ctx))) return { limited: false, used: 0, limit, allowed: true };
  const used = (await aiUsageThisMonth(ctx, now))[kind];
  return { limited: true, used, limit, allowed: used < limit };
}

/**
 * Whether the AI may read one more of these now. `remote` is false when the
 * model runs offline, which costs nothing and is never limited.
 */
export async function aiAllowed(ctx: Ctx, kind: AllowanceKind, remote = getLanguageModel().isRemote): Promise<boolean> {
  if (!remote) return true;
  return (await allowanceFor(ctx, kind)).allowed;
}
