import { and, eq, inArray } from 'drizzle-orm';
import {
  accounts,
  contacts,
  meetings,
  transcripts,
  users,
  workspaceMembers,
  type MeetingIntelligence,
} from '@/db/schema';
import { getLanguageModel } from '@/lib/ai';
import { s } from '@/lib/ai/providers/structured';
import { scope, type Ctx } from '../context';

/**
 * The follow-up email after a conversation.
 *
 * Written from what the meeting's summary already says (the agreed next steps,
 * the questions they asked, what we promised) and addressed only to people who
 * were actually in the conversation. It is never sent from here: it becomes a
 * `send_email` proposal, and a person reads the exact message, may edit it,
 * and sends it with one click.
 *
 * Who it goes to, most reliable first:
 *   1. the customer addresses on the invite (Zoom, Meet, Teams, a phone call
 *      placed to a contact)
 *   2. contacts on the account whose name matches a customer speaker in the
 *      transcript (a Pocket recording has names but no addresses)
 * Nobody is guessed. With no recipient there is no follow-up proposal, and the
 * person can still draft one from the account.
 */

export type MeetingFollowUp = {
  to: string[];
  contactId: string | null;
  firstName: string;
  subject: string;
  body: string;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_RECIPIENTS = 5;

export async function draftMeetingFollowUp(
  ctx: Ctx,
  meeting: typeof meetings.$inferSelect,
  intelligence: MeetingIntelligence,
): Promise<MeetingFollowUp | null> {
  // Nothing agreed and nothing asked: there is nothing to follow up on.
  if (intelligence.nextSteps.length === 0 && intelligence.questions.length === 0 && intelligence.keyDecisions.length === 0) {
    return null;
  }

  const recipients = await meetingRecipients(ctx, meeting);
  if (recipients.length === 0) return null;
  const lead = recipients[0]!;

  const [account] = meeting.accountId
    ? await ctx.db
        .select({ name: accounts.name, ownerId: accounts.ownerId })
        .from(accounts)
        .where(and(scope(ctx, accounts), eq(accounts.id, meeting.accountId)))
        .limit(1)
    : [];

  const sender = await senderName(ctx, account?.ownerId ?? null);

  const instruction = [
    `recipientFirstName: ${lead.firstName}`,
    `senderName: ${sender}`,
    `accountName: ${account?.name ?? 'your team'}`,
    'purpose: follow up on the conversation and confirm the next steps',
    `lastMeetingTitle: ${followUpTitle(meeting.title)}`,
    `lastMeetingDate: ${meeting.startsAt.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`,
    intelligence.keyDecisions.length ? `keyDecisions:\n${intelligence.keyDecisions.slice(0, 4).map((d) => `- ${d}`).join('\n')}` : '',
    intelligence.questions.length ? `openQuestions:\n${intelligence.questions.slice(0, 3).map((q) => `- ${q}`).join('\n')}` : '',
    intelligence.nextSteps.length ? `nextSteps:\n${intelligence.nextSteps.slice(0, 5).map((n) => `- ${n}`).join('\n')}` : '',
    '',
    `Draft a short follow-up email to ${lead.firstName} recapping the conversation and the agreed next steps.`,
  ]
    .filter(Boolean)
    .join('\n');

  const result = await getLanguageModel().completeStructured<{ subject: string; body: string }>({
    system: [
      'You draft short, direct follow-up emails after a customer conversation.',
      '',
      'Rules:',
      '- Use only what is listed in the instruction. Never invent a commitment, price or date.',
      '- No marketing language, no filler, no exclamation marks.',
      '- Six short paragraphs at most. Bullets for lists of next steps.',
      '- Close by inviting a correction if anything is wrong.',
    ].join('\n'),
    instruction,
    schema: s.object(
      {
        subject: s.string('Email subject line.'),
        body: s.string('Plain-text email body with real line breaks.'),
        confidence: s.number('0-1.'),
      },
      ['subject', 'body', 'confidence'],
    ),
    task: 'draft_email',
    evidence: [],
  });

  const subject = String(result.value.subject ?? '').trim().slice(0, 300);
  const body = String(result.value.body ?? '').trim().slice(0, 20_000);
  if (!subject || body.length < 10) return null;

  return { to: recipients.map((r) => r.email), contactId: lead.contactId, firstName: lead.firstName, subject, body };
}

/** "AI call with Rosa Diaz: Following up" reads badly in a subject line. */
function followUpTitle(title: string): string {
  return title.replace(/^AI call with [^:]+:\s*/i, '').replace(/^Voice memo:\s*/i, '').trim() || title;
}

type Recipient = { email: string; firstName: string; contactId: string | null };

async function meetingRecipients(ctx: Ctx, meeting: typeof meetings.$inferSelect): Promise<Recipient[]> {
  const team = await ctx.db
    .select({ email: users.email })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, ctx.workspaceId));
  const ours = new Set(team.map((t) => t.email.toLowerCase()));

  const out: Recipient[] = [];
  const seen = new Set<string>();
  const add = (r: Recipient) => {
    const email = r.email.toLowerCase().trim();
    if (!EMAIL.test(email) || ours.has(email) || seen.has(email) || out.length >= MAX_RECIPIENTS) return;
    seen.add(email);
    out.push({ ...r, email });
  };

  // 1. Addresses on the invite.
  const invited = meeting.participantEmails.map((e) => e.toLowerCase().trim()).filter((e) => EMAIL.test(e) && !ours.has(e));
  if (invited.length > 0) {
    const known = await ctx.db
      .select({ id: contacts.id, email: contacts.email, firstName: contacts.firstName })
      .from(contacts)
      .where(and(scope(ctx, contacts), inArray(contacts.email, invited)));
    for (const email of invited) {
      const contact = known.find((c) => c.email?.toLowerCase() === email);
      add({ email, firstName: contact?.firstName || firstNameFromAddress(email), contactId: contact?.id ?? null });
    }
  }
  if (out.length > 0 || !meeting.accountId) return out;

  // 2. Account contacts who spoke in the recording.
  const [transcript] = await ctx.db
    .select({ segments: transcripts.segments })
    .from(transcripts)
    .where(and(scope(ctx, transcripts), eq(transcripts.meetingId, meeting.id)))
    .limit(1);
  const speakers = new Set(
    (transcript?.segments ?? []).filter((s) => s.isCustomer).map((s) => s.speaker.toLowerCase().trim()),
  );
  if (speakers.size === 0) return out;

  const people = await ctx.db
    .select({ id: contacts.id, email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName })
    .from(contacts)
    .where(and(scope(ctx, contacts), eq(contacts.accountId, meeting.accountId)));
  for (const p of people) {
    if (!p.email) continue;
    const full = `${p.firstName} ${p.lastName}`.toLowerCase().trim();
    // A full name, or a first name used alone as a speaker label ("Dana").
    if (speakers.has(full) || speakers.has(p.firstName.toLowerCase().trim())) {
      add({ email: p.email, firstName: p.firstName, contactId: p.id });
    }
  }
  return out;
}

async function senderName(ctx: Ctx, accountOwnerId: string | null): Promise<string> {
  for (const id of [ctx.userId, accountOwnerId]) {
    if (!id) continue;
    const [u] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, id)).limit(1);
    if (u?.name) return u.name;
  }
  return 'The team';
}

function firstNameFromAddress(email: string): string {
  const local = (email.split('@')[0] ?? '').split(/[._-]/)[0] ?? '';
  const clean = local.replace(/\d+/g, '');
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'there';
}
