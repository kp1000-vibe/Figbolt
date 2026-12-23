import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { accounts, approvals, emails, meetings } from '@/db/schema';
import { scope, ValidationError, type Ctx } from '../context';
import { rawQuery } from '../db-query';

/**
 * Who must not be written to, and how fast strangers may be.
 *
 * Checked at the moment of sending, in code, so it holds whoever asked: a
 * person, an approval or an agent. Nothing here reads the model's opinion.
 */

/** First emails to strangers in a day. More than this is what gets a sending address marked as spam. */
export const FIRST_CONTACTS_PER_DAY = 25;

const REFUSALS = [
  /^(?:please\s+|pls\s+)?unsubscribe(?:\s+me)?(?:\s+(?:please|thanks|thank you))?$/i,
  /^(?:please\s+)?stop$/i,
  /\bunsubscribe (?:me|us)\b/i,
  /\b(?:remove|take) (?:me|us|my (?:name|email|address))\b[^.?!]{0,30}\b(?:list|lists|database|emails?|off)\b/i,
  /\b(?:please|kindly|just) remove (?:me|us)\b/i,
  /\bstop (?:emailing|contacting|messaging|writing to)(?: (?:me|us))?\b/i,
  /\b(?:don'?t|do not|never) (?:email|contact|write to|message) (?:me|us)\b/i,
  /\bno more (?:emails|messages)\b/i,
];
/** A newsletter's own footer is not the sender asking to be left alone. */
const FOOTER = /https?:|\bclick\b|\bpreferences\b|\bif you (?:no longer|would like|wish|want)\b|\byou (?:are|were) receiv/i;

/** Whether someone asks not to be emailed, in their own words (not in text they quoted). */
export function asksNotToBeEmailed(body: string): boolean {
  const fresh = body.split(/\n\s*(?:>|On .{5,80} wrote:|-{2,}\s*Original Message)/)[0] ?? '';
  return fresh
    .split(/[.!?\n]+/)
    .map((s) => s.trim())
    .some((s) => s.length > 0 && !FOOTER.test(s) && REFUSALS.some((r) => r.test(s)));
}

/** Of these addresses, the ones whose owner asked to be left alone and has not written since. */
export async function optedOut(ctx: Ctx, addresses: string[]): Promise<string[]> {
  const wanted = [...new Set(addresses.map((a) => a.trim().toLowerCase()))];
  const out: string[] = [];
  for (const address of wanted) {
    // Their latest message decides: writing again reopens the conversation.
    const [last] = await ctx.db
      .select({ body: emails.bodyText })
      .from(emails)
      .where(and(scope(ctx, emails), eq(emails.direction, 'inbound'), sql`lower(${emails.fromEmail}) = ${address}`))
      .orderBy(desc(emails.sentAt))
      .limit(1);
    if (last && asksNotToBeEmailed(last.body)) out.push(address);
  }
  return out;
}

/**
 * Whether this is a first approach: they never wrote to us, we never wrote to
 * them, and the account is neither a customer nor someone we have met.
 */
async function isFirstContact(ctx: Ctx, address: string, accountId?: string | null): Promise<boolean> {
  const [known] = await ctx.db
    .select({ id: emails.id })
    .from(emails)
    .where(
      and(
        scope(ctx, emails),
        sql`(lower(${emails.fromEmail}) = ${address} OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(${emails.toEmails}) t WHERE lower(t) = ${address}))`,
      ),
    )
    .limit(1);
  if (known) return false;
  if (!accountId) return true;

  const [account] = await ctx.db
    .select({ stage: accounts.lifecycleStage })
    .from(accounts)
    .where(and(scope(ctx, accounts), eq(accounts.id, accountId)))
    .limit(1);
  if (account && account.stage !== 'prospect') return false;
  const [met] = await ctx.db
    .select({ id: meetings.id })
    .from(meetings)
    .where(and(scope(ctx, meetings), eq(meetings.accountId, accountId)))
    .limit(1);
  return !met;
}

/** Throws, with a sentence a person can act on, when a message must not go. */
export async function assertSendable(
  ctx: Ctx,
  message: { to: string[]; cc?: string[]; accountId?: string | null },
): Promise<{ firstContact: boolean }> {
  const refused = await optedOut(ctx, [...message.to, ...(message.cc ?? [])]);
  if (refused.length > 0) {
    throw new ValidationError(
      `${refused.join(', ')} asked not to be emailed, so this was not sent. You can write again once they contact you.`,
    );
  }

  let firstContact = false;
  for (const address of message.to) {
    if (await isFirstContact(ctx, address.trim().toLowerCase(), message.accountId)) firstContact = true;
  }
  if (!firstContact) return { firstContact };

  // Today's messages to addresses with no earlier mail either way.
  const [today] = await rawQuery<{ n: number }>(
    ctx,
    sql`
      SELECT count(DISTINCT lower(t))::int AS n
      FROM email_outbox o, jsonb_array_elements_text(o.to_emails) t
      WHERE o.workspace_id = ${ctx.workspaceId}
        AND o.status = 'sent'
        AND o.sent_at > now() - interval '24 hours'
        AND NOT EXISTS (
          SELECT 1 FROM emails e
          WHERE e.workspace_id = o.workspace_id AND e.deleted_at IS NULL
            AND e.sent_at < o.sent_at - interval '1 minute'
            AND (lower(e.from_email) = lower(t)
              OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(e.to_emails) x WHERE lower(x) = lower(t)))
        )
        AND NOT EXISTS (
          SELECT 1 FROM accounts a
          WHERE a.id = o.account_id AND a.workspace_id = o.workspace_id AND a.lifecycle_stage <> 'prospect'
        )
        AND NOT EXISTS (
          SELECT 1 FROM meetings m
          WHERE m.account_id = o.account_id AND m.workspace_id = o.workspace_id AND m.deleted_at IS NULL
        )
    `,
  );
  if ((today?.n ?? 0) >= FIRST_CONTACTS_PER_DAY) {
    throw new ValidationError(
      `You have emailed ${FIRST_CONTACTS_PER_DAY} new people in the last 24 hours. Sending more risks your emails going to spam, so this one can go tomorrow.`,
    );
  }
  return { firstContact };
}

/**
 * Someone replied: anything still waiting to go to them was written before
 * they answered. It stays, since it may still be right, but says so, and the
 * person approving reads the reply first.
 */
export async function flagWaitingEmails(ctx: Ctx, emailId: string): Promise<number> {
  const [reply] = await ctx.db
    .select({ from: emails.fromEmail, name: emails.fromName, direction: emails.direction, sentAt: emails.sentAt, subject: emails.subject })
    .from(emails)
    .where(and(scope(ctx, emails), eq(emails.id, emailId)))
    .limit(1);
  if (!reply || reply.direction !== 'inbound') return 0;

  const waiting = await ctx.db
    .select()
    .from(approvals)
    .where(and(scope(ctx, approvals), eq(approvals.status, 'pending'), inArray(approvals.tool, ['send_email', 'draft_email'])));

  const from = reply.from.toLowerCase();
  let flagged = 0;
  for (const a of waiting) {
    const to = (a.payload as { to?: string[] }).to ?? [];
    if (a.createdAt >= reply.sentAt || !to.some((t) => t.toLowerCase() === from)) continue;
    if ((a.sources ?? []).some((s) => s.type === 'email' && s.id === emailId)) continue;
    await ctx.db
      .update(approvals)
      .set({
        rationale: `${reply.name ?? reply.from} has written since this was drafted ("${reply.subject.slice(0, 80)}"). Read that first; this may be out of date.`,
        sources: [
          { type: 'email' as const, id: emailId, label: `Reply: ${reply.subject}`, occurredAt: reply.sentAt.toISOString() },
          ...(a.sources ?? []),
        ],
      })
      .where(and(scope(ctx, approvals), eq(approvals.id, a.id)));
    flagged++;
  }
  return flagged;
}
