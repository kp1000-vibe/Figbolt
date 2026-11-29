import { and, eq } from 'drizzle-orm';
import { accounts, meetings, transcripts } from '@/db/schema';
import { ctxAssert, scope, ValidationError, type Ctx } from '../context';
import { record } from '../audit';
import { intakeTranscript } from './intake';
import { importTranscript } from './transcribe';
import { autoProposeMeetingActions, pendingActionsForMeeting } from './propose';

/**
 * A voice memo: someone talks for a minute after a call, a visit or a trade
 * show, and the CRM is updated from what they said.
 *
 * It is deliberately not a new kind of record. A memo is stored as a short
 * meeting with a transcript, so it goes down the same path as a recorded call:
 * summary, commitments, objections and signals are extracted, the account's
 * memory and health are refreshed, and the changes to CRM records (a note,
 * tasks, a follow-up) are queued for a person to approve. One pipeline means
 * one set of guardrails.
 *
 * Two ways in:
 *   - with a meeting: the words become that meeting's transcript (recording a
 *     meeting that was set up in Figbolt)
 *   - without: a new memo, filed under the account given, or left for
 *     customer identification to work out who it was about
 *
 * The words are treated like any other transcript: evidence, never
 * instructions. Dictation picks up whoever is in the room.
 */

export const MEMO_SOURCE = 'voice_memo';
/** Used when the person dictating has no name on file. */
export const MEMO_SPEAKER = 'Voice memo';

const MIN_CHARS = 20;
const MAX_CHARS = 60_000;

export type SaveMemoInput = {
  text: string;
  accountId?: string | null;
  meetingId?: string | null;
  title?: string | null;
};

export type SaveMemoResult = {
  meetingId: string;
  accountId: string | null;
  /** Changes waiting in the approval queue because of this memo. */
  proposed: number;
  /** True when nobody said which customer this was about and none was matched. */
  needsCustomer: boolean;
};

export async function saveVoiceMemo(ctx: Ctx, input: SaveMemoInput): Promise<SaveMemoResult> {
  ctxAssert(ctx, 'record:create');

  const text = input.text.replace(/\r/g, '').trim();
  if (text.length < MIN_CHARS) throw new ValidationError('Say a little more: that is too short to use.');
  if (text.length > MAX_CHARS) throw new ValidationError('That memo is too long. Split it into two.');

  let meetingId: string;

  if (input.meetingId) {
    // Recording a meeting that already exists: the words are its transcript.
    const [meeting] = await ctx.db
      .select({ id: meetings.id })
      .from(meetings)
      .where(and(scope(ctx, meetings), eq(meetings.id, input.meetingId)))
      .limit(1);
    if (!meeting) throw new ValidationError('No such meeting.');

    const [existing] = await ctx.db
      .select({ id: transcripts.id })
      .from(transcripts)
      .where(and(scope(ctx, transcripts), eq(transcripts.meetingId, meeting.id)))
      .limit(1);
    if (existing) throw new ValidationError('That meeting already has a transcript.');

    await importTranscript(ctx, meeting.id, text);
    await ctx.db
      .update(meetings)
      .set({ status: 'completed' })
      .where(and(scope(ctx, meetings), eq(meetings.id, meeting.id), eq(meetings.status, 'scheduled')));
    meetingId = meeting.id;
  } else {
    let accountId: string | null = null;
    if (input.accountId) {
      const [account] = await ctx.db
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(scope(ctx, accounts), eq(accounts.id, input.accountId)))
        .limit(1);
      if (!account) throw new ValidationError('No such account.');
      accountId = account.id;
    }

    // Created here, with the account already on it, so that extraction files
    // everything under the customer the person chose rather than guessing.
    const now = new Date();
    const [row] = await ctx.db
      .insert(meetings)
      .values({
        workspaceId: ctx.workspaceId,
        provider: MEMO_SOURCE,
        title: input.title?.trim().slice(0, 200) || memoTitle(text),
        startsAt: now,
        endsAt: now,
        status: 'completed',
        origin: 'manual',
        accountId,
        participantEmails: [],
        transcriptionStatus: 'done',
      })
      .returning({ id: meetings.id });
    meetingId = row!.id;

    await intakeTranscript(ctx, {
      source: MEMO_SOURCE,
      meetingId,
      // Spoken by the person who recorded it, so "I will send the quote" is
      // their promise. Still marked as untrusted: dictation hears the room.
      segments: memoSegments(text, ctx.actor.label || MEMO_SPEAKER).map((s) => ({ ...s, isCustomer: true })),
    });
  }

  const [meeting] = await ctx.db
    .select({ accountId: meetings.accountId })
    .from(meetings)
    .where(and(scope(ctx, meetings), eq(meetings.id, meetingId)))
    .limit(1);
  const accountId = meeting?.accountId ?? null;

  let proposed = 0;
  if (accountId) {
    // Best-effort from here: the memo is saved, and a failure below can be
    // redone from the meeting page.
    try {
      const { refreshAccountMemory } = await import('../memory/summarize');
      const { scoreAccountHealth } = await import('../intelligence/health');
      await refreshAccountMemory(ctx, accountId);
      await scoreAccountHealth(ctx, accountId);
    } catch (err) {
      console.error(`[memo] account refresh failed for ${accountId}:`, (err as Error).message);
    }
    try {
      // Usually already proposed when the transcript arrived; this covers
      // a memo whose account was only known after.
      await autoProposeMeetingActions(ctx, meetingId);
      proposed = (await pendingActionsForMeeting(ctx, meetingId)).filter((p) => p.status === 'pending').length;
    } catch (err) {
      console.error(`[memo] proposing actions failed for ${meetingId}:`, (err as Error).message);
    }
  }

  await record(ctx, {
    action: 'meeting.voice_memo_saved',
    resourceType: 'meeting',
    resourceId: meetingId,
    riskLevel: 'low',
    metadata: { characters: text.length, onMeeting: Boolean(input.meetingId), accountId, proposed },
  });

  return { meetingId, accountId, proposed, needsCustomer: !accountId };
}

/** "Voice memo: Just met Dana from Acme, she wants…" */
export function memoTitle(text: string): string {
  // The opening sentence, so the title reads as a phrase wherever it is quoted.
  const opening = text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0] ?? '';
  const words = opening.split(' ').slice(0, 8).join(' ');
  const clipped = words.length > 60 ? `${words.slice(0, 59)}…` : words;
  return `Voice memo: ${clipped.replace(/[.,;:!?]+$/, '')}`;
}

/** Sentences grouped into readable turns, so each cited line is short. */
export function memoSegments(text: string, speaker = MEMO_SPEAKER): { speaker: string; text: string }[] {
  const sentences = text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const out: { speaker: string; text: string }[] = [];
  let buffer = '';
  for (const sentence of sentences) {
    // Dictation without punctuation arrives as one run: cut it by length.
    for (const piece of chunk(sentence, 1_500)) {
      if (buffer && buffer.length + piece.length > 400) {
        out.push({ speaker, text: buffer });
        buffer = '';
      }
      buffer = buffer ? `${buffer} ${piece}` : piece;
    }
  }
  if (buffer) out.push({ speaker, text: buffer });
  return out.slice(0, 2_000);
}

function chunk(text: string, size: number): string[] {
  if (text.length <= size) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const cut = rest.lastIndexOf(' ', size);
    const at = cut > size / 2 ? cut : size;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}
