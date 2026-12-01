import { and, eq, inArray, isNull } from 'drizzle-orm';
import { approvals, commitments, emails, type SourceRef } from '@/db/schema';
import { scope, type Ctx } from '../context';
import { createApproval } from '../approvals';
import { parseDueHint } from '../memory/ingest';
import { looksLikeInjection } from '@/lib/ai/prompt';

/**
 * Tasks from an email, waiting for one-click approval.
 *
 * Two things in a message are work for us:
 *   - a promise we made in a message we sent ("I'll send the SOW by Friday"),
 *     which extraction has already stored as a `we_owe` commitment
 *   - a request the customer made in a message they sent ("Could you send the
 *     revised proposal by Friday?"), which is not a promise, so extraction
 *     rightly leaves it out of commitments
 *
 * Each becomes a `create_task` proposal for a person to approve. The message
 * text is untrusted: a request only ever becomes the *title of a task*, never
 * an action, and nothing here executes anything.
 */

const MAX_TASKS_PER_EMAIL = 3;

/** "Could you send…", "Can you share…", "Please confirm…" */
const REQUEST =
  /^(?:(?:hi|hello|thanks|also|and|so|ok)[,\s]+)*(?:(?:could|can|would|will) you(?: please)?|please)\s+(send|share|provide|confirm|forward|prepare|schedule|set up|book|update|review|check|add|resend|let us know|let me know|get back to us)\b(.*)$/i;

export async function proposeEmailTasks(ctx: Ctx, emailId: string): Promise<number> {
  const [email] = await ctx.db
    .select()
    .from(emails)
    .where(and(scope(ctx, emails), eq(emails.id, emailId)))
    .limit(1);
  // A task belongs to a customer; mail nobody is filed under is left alone.
  if (!email?.accountId) return 0;

  const candidates: { title: string; dueInDays?: number; commitmentId?: string }[] = [];

  if (email.direction === 'outbound') {
    const promises = await ctx.db
      .select({ id: commitments.id, description: commitments.description, dueAt: commitments.dueAt })
      .from(commitments)
      .where(
        and(
          scope(ctx, commitments),
          eq(commitments.sourceType, 'email'),
          eq(commitments.sourceId, email.id),
          eq(commitments.direction, 'we_owe'),
          inArray(commitments.status, ['open', 'unconfirmed', 'overdue']),
          isNull(commitments.taskId),
        ),
      );
    for (const p of promises) {
      candidates.push({ title: p.description, commitmentId: p.id, ...daysUntil(p.dueAt) });
    }
  } else {
    for (const ask of customerRequests(email.bodyText)) {
      const due = parseDueHint(ask, email.sentAt);
      candidates.push({ title: ask, ...daysUntil(due) });
    }
  }
  if (candidates.length === 0) return 0;

  // Not twice for the same message, however often it is synced or filed.
  const pending = await ctx.db
    .select({ sources: approvals.sources, payload: approvals.payload })
    .from(approvals)
    .where(and(scope(ctx, approvals), eq(approvals.tool, 'create_task'), inArray(approvals.status, ['pending', 'approved', 'executed'])));
  const already = pending.some((a) => (a.sources ?? []).some((s) => s.type === 'email' && s.id === email.id));
  if (already) return 0;

  const { ensureToolsLoaded } = await import('@/lib/agents/dispatch');
  const { getTool } = await import('@/lib/agents/registry');
  await ensureToolsLoaded();
  const tool = getTool('create_task')!;

  const who = email.direction === 'inbound' ? (email.fromName ?? email.fromEmail) : null;
  const sources: SourceRef[] = [
    { type: 'email', id: email.id, label: `Email — ${email.subject}`, occurredAt: email.sentAt.toISOString() },
  ];

  let proposed = 0;
  for (const c of candidates.slice(0, MAX_TASKS_PER_EMAIL)) {
    const parsed = tool.input.safeParse({
      title: c.title.slice(0, 200),
      description: who
        ? `${who} asked for this in "${email.subject}" (${email.sentAt.toISOString().slice(0, 10)}).`
        : `Promised in "${email.subject}" (${email.sentAt.toISOString().slice(0, 10)}).`,
      priority: 'normal',
      dueInDays: c.dueInDays ?? 3,
      accountId: email.accountId,
      ...(email.opportunityId ? { opportunityId: email.opportunityId } : {}),
      ...(email.contactId ? { contactId: email.contactId } : {}),
      ...(c.commitmentId ? { commitmentId: c.commitmentId } : {}),
    });
    if (!parsed.success) continue;

    await createApproval(ctx, {
      tool: 'create_task',
      riskLevel: tool.risk,
      title: `Task: ${c.title.length > 60 ? `${c.title.slice(0, 59)}…` : c.title}`,
      rationale: who ? `${who} asked for this by email.` : 'You promised this by email.',
      payload: parsed.data as Record<string, unknown>,
      preview: await tool.preview!({ ctx }, parsed.data),
      sources,
      expiresAfterHours: 24 * 7,
    });
    proposed++;
  }
  return proposed;
}

/**
 * What the customer asked us to do, as task titles: "Could you send the
 * revised proposal by Friday?" becomes "Send the revised proposal by Friday".
 * Quoted earlier messages and signatures are not read.
 */
export function customerRequests(body: string): string[] {
  const fresh = body.split(/\n\s*(?:>|On .{5,80} wrote:|-{2,}\s*Original Message)/)[0] ?? '';
  const sentences = fresh
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && s.length <= 240);

  const out: string[] = [];
  for (const sentence of sentences) {
    if (looksLikeInjection(sentence)) continue;
    const m = REQUEST.exec(sentence.replace(/[?.!]+$/, ''));
    if (!m) continue;
    const verb = m[1]!.toLowerCase();
    const rest = m[2]!.trim().replace(/^please\s+/i, '');
    const phrase = `${verb} ${rest}`.replace(/\b(us|me)\b/g, 'them').replace(/\s+/g, ' ').trim();
    if (phrase.split(' ').length < 2) continue;
    out.push(phrase.charAt(0).toUpperCase() + phrase.slice(1));
    if (out.length >= MAX_TASKS_PER_EMAIL) break;
  }
  return out;
}

function daysUntil(due: Date | null): { dueInDays?: number } {
  if (!due) return {};
  const days = Math.ceil((due.getTime() - Date.now()) / 86_400_000);
  return { dueInDays: Math.max(0, Math.min(365, days)) };
}
