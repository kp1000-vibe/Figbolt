'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { ctxAssert, NotFoundError, requireCtx, ValidationError } from '@/server/context';
import { AuthorizationError } from '@/lib/security/permissions';
import { checkRateLimit } from '@/server/rate-limit';
import { scheduleMeeting, videoAvailability } from '@/server/calendar/schedule';
import { importPlatformTranscript } from '@/server/meetings/platforms';
import { importTranscript, transcribeMeeting } from '@/server/meetings/transcribe';
import { proposeMeetingActions } from '@/server/meetings/propose';

/**
 * Meeting actions taken directly by a person.
 *
 * A human clicking "Schedule" in the UI is the authority for that action, so
 * these run without an approval step — unlike the `schedule_meeting` agent
 * tool, which is HIGH risk and queues for review. The permission check is the
 * same `can()` table in both paths; only the consent model differs.
 */

export type ActionState = { ok: boolean; message: string; meetingId?: string };

const scheduleSchema = z.object({
  title: z.string().min(3, 'Give the meeting a title.').max(200),
  date: z.string().min(1, 'Pick a date.'),
  time: z.string().min(1, 'Pick a time.'),
  durationMinutes: z.coerce.number().int().min(5).max(480),
  attendees: z.string().min(3, 'Invite at least one person.'),
  description: z.string().max(4000).optional(),
  location: z.string().max(300).optional(),
  meetingUrl: z
    .string()
    .max(500)
    .refine((v) => !v || /^https:\/\/\S+$/.test(v.trim()), 'The video link must start with https://')
    .optional(),
  video: z.enum(['auto', 'zoom', 'google_meet', 'ms_teams', 'none', 'link']).default('auto'),
  accountId: z.string().optional(),
  opportunityId: z.string().optional(),
  /** Minutes to add to get UTC, from the browser. */
  tzOffsetMinutes: z.coerce.number().int().min(-900).max(900).default(0),
});

export async function scheduleMeetingAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const ctx = await requireCtx();
  ctxAssert(ctx, 'meeting:manage');

  const limit = await checkRateLimit(`schedule:${ctx.workspaceId}`, 40, 3600);
  if (!limit.allowed) {
    return { ok: false, message: 'Too many meetings scheduled in the last hour.' };
  }

  const parsed = scheduleSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the form.' };
  }
  const input = parsed.data;

  // The form collects wall-clock time in the user's timezone. Converting here,
  // with the offset the browser reported, avoids scheduling a 2pm call for 2pm
  // UTC — which is the single most common bug in this kind of form.
  const local = new Date(`${input.date}T${input.time}:00Z`);
  if (!Number.isFinite(local.getTime())) {
    return { ok: false, message: 'That date and time could not be read.' };
  }
  const startsAt = new Date(local.getTime() + input.tzOffsetMinutes * 60_000);

  if (input.video === 'link' && !input.meetingUrl?.trim()) {
    return { ok: false, message: 'Paste the video link, or pick another option.' };
  }

  const attendeeEmails = input.attendees
    .split(/[,;\s]+/)
    .map((a) => a.trim())
    .filter(Boolean);

  try {
    const result = await scheduleMeeting(ctx, {
      title: input.title,
      description: input.description || undefined,
      startsAt,
      durationMinutes: input.durationMinutes,
      attendeeEmails,
      location: input.location || undefined,
      meetingUrl: input.video === 'link' ? input.meetingUrl?.trim() || undefined : undefined,
      video: input.video === 'link' ? 'auto' : input.video,
      accountId: input.accountId || undefined,
      opportunityId: input.opportunityId || undefined,
    });

    revalidatePath('/meetings');

    const who = result.attendees.join(', ');

    // Only claim an invitation went out when a provider that actually delivers
    // accepted it. In console mode the meeting is recorded and nothing is sent,
    // and saying otherwise would have a rep waiting on a reply that cannot come.
    let message: string;
    if (result.inviteStatus === 'failed') {
      message = `Saved the meeting, but the invitation failed: ${result.error ?? 'unknown error'}`;
    } else if (result.delivered && result.emailDelivered) {
      message = `Scheduled in your ${result.provider} calendar and emailed to ${who}.`;
    } else if (result.delivered) {
      message = `Added to your ${result.provider} calendar. ${who} invited.`;
    } else if (result.emailDelivered) {
      message = `Scheduled. An invitation was emailed to ${who}.`;
    } else {
      message =
        `Meeting recorded, but nothing was sent — the calendar and email providers are ` +
        `in console mode. Set CALENDAR_PROVIDER and EMAIL_PROVIDER to invite ${who} for real.`;
    }

    if (result.error?.startsWith('No Zoom link')) message += ` ${result.error}`;

    return { ok: true, meetingId: result.meetingId, message };
  } catch (err) {
    if (err instanceof ValidationError) return { ok: false, message: err.message };
    console.error('[meetings] schedule failed:', err);
    return { ok: false, message: 'Could not schedule that meeting.' };
  }
}

export async function transcribeMeetingAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const ctx = await requireCtx();
  ctxAssert(ctx, 'record:update');

  const meetingId = String(formData.get('meetingId') ?? '');
  if (!meetingId) return { ok: false, message: 'Missing meeting.' };

  const limit = await checkRateLimit(`transcribe:${ctx.workspaceId}`, 20, 3600);
  if (!limit.allowed) return { ok: false, message: 'Too many transcription jobs this hour.' };

  try {
    const pasted = String(formData.get('transcript') ?? '').trim();
    const result = pasted
      ? await importTranscript(ctx, meetingId, pasted)
      : await transcribeMeeting(ctx, meetingId);

    revalidatePath(`/meetings/${meetingId}`);
    return {
      ok: true,
      meetingId,
      message: `Transcribed ${result.segmentCount} segments via ${result.provider}. Summary extracted.`,
    };
  } catch (err) {
    if (err instanceof ValidationError) return { ok: false, message: err.message };
    console.error('[meetings] transcription failed:', err);
    return { ok: false, message: 'Transcription failed.' };
  }
}

export async function proposeActionsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const ctx = await requireCtx();
  ctxAssert(ctx, 'record:create');

  const meetingId = String(formData.get('meetingId') ?? '');
  if (!meetingId) return { ok: false, message: 'Missing meeting.' };

  try {
    const result = await proposeMeetingActions(ctx, meetingId, {
      force: formData.get('force') === 'true',
    });

    revalidatePath(`/meetings/${meetingId}`);

    if (result.alreadyProposed) {
      return { ok: true, meetingId, message: 'Actions were already proposed for this meeting.' };
    }
    if (result.proposed.length === 0) {
      const why = result.rejected.length
        ? ` (${result.rejected.length} suggestion(s) failed validation and were discarded)`
        : '';
      return { ok: true, meetingId, message: `Nothing to propose from this meeting${why}.` };
    }

    return {
      ok: true,
      meetingId,
      message: `${result.proposed.length} action(s) queued for your approval.`,
    };
  } catch (err) {
    if (err instanceof ValidationError) return { ok: false, message: err.message };
    console.error('[meetings] proposing actions failed:', err);
    return { ok: false, message: 'Could not propose actions.' };
  }
}

/** Which video platforms the scheduling form can offer right now. */
export async function videoOptionsAction(): Promise<Record<'zoom' | 'google_meet' | 'ms_teams', boolean>> {
  const ctx = await requireCtx();
  ctxAssert(ctx, 'meeting:manage');
  return videoAvailability(ctx);
}

/** Fetch this meeting's transcript from Zoom, Google Meet or Teams. */
export async function importPlatformTranscriptAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const ctx = await requireCtx();
  ctxAssert(ctx, 'record:update');

  const meetingId = String(formData.get('meetingId') ?? '');
  if (!meetingId) return { ok: false, message: 'Missing meeting.' };

  const limit = await checkRateLimit(`platform-transcript:${ctx.workspaceId}`, 30, 3600);
  if (!limit.allowed) return { ok: false, message: 'Too many transcript fetches this hour.' };

  try {
    const result = await importPlatformTranscript(ctx, meetingId);
    revalidatePath(`/meetings/${meetingId}`);
    if (result.status === 'imported') {
      return { ok: true, meetingId, message: `Imported ${result.segments} turns. Summary extracted.` };
    }
    if (result.status === 'already') return { ok: true, meetingId, message: 'This meeting already has a transcript.' };
    return { ok: false, meetingId, message: result.message };
  } catch (err) {
    if (err instanceof ValidationError) return { ok: false, message: err.message };
    console.error('[meetings] platform transcript failed:', err);
    return { ok: false, message: 'Could not fetch the transcript.' };
  }
}

/* ── Who a recording was with ────────────────────────────────────────────── */

const customerSchema = z.object({
  meetingId: z.string().min(1),
  companyName: z.string().trim().min(2, 'Give the company a name.').max(200),
  companyDomain: z.string().trim().max(200).optional(),
  people: z
    .array(z.object({ name: z.string().trim().min(1).max(120), title: z.string().trim().max(140).optional(), email: z.string().trim().max(200).optional() }))
    .max(5)
    .default([]),
  deal: z.object({ name: z.string().trim().min(2).max(200), value: z.number().min(0).max(1_000_000_000) }).nullable().default(null),
});

async function customerAction(meetingId: string, fn: () => Promise<string>): Promise<ActionState> {
  try {
    const message = await fn();
    revalidatePath(`/meetings/${meetingId}`);
    revalidatePath('/home');
    return { ok: true, meetingId, message };
  } catch (err) {
    if (err instanceof ValidationError) return { ok: false, message: err.message };
    if (err instanceof AuthorizationError) return { ok: false, message: err.message };
    if (err instanceof NotFoundError) return { ok: false, message: 'That record no longer exists.' };
    console.error('[meetings] customer action failed:', err);
    return { ok: false, message: 'Something went wrong. The error has been logged.' };
  }
}

/** Create the customer a recording was with (account, people, deal) and link it. */
export async function createMeetingCustomerAction(input: z.input<typeof customerSchema>): Promise<ActionState> {
  const parsed = customerSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the details.' };
  const ctx = await requireCtx();
  // Each call can create an account, five contacts and a deal.
  const limit = await checkRateLimit(`meeting-customer:${ctx.workspaceId}`, 60, 3600);
  if (!limit.allowed) return { ok: false, message: 'Too many new customers this hour. Try again later.' };
  const { createMeetingCustomer } = await import('@/server/meetings/customer');
  const { meetingId, ...rest } = parsed.data;
  return customerAction(meetingId, async () => {
    const out = await createMeetingCustomer(ctx, meetingId, {
      companyName: rest.companyName,
      ...(rest.companyDomain ? { companyDomain: rest.companyDomain } : {}),
      people: rest.people,
      deal: rest.deal,
    });
    const extras = [
      out.contactIds.length ? `${out.contactIds.length} contact${out.contactIds.length === 1 ? '' : 's'}` : null,
      out.opportunityId ? 'a deal' : null,
    ].filter(Boolean);
    return `Created ${rest.companyName}${extras.length ? ` with ${extras.join(' and ')}` : ''}, and filed this conversation under it.`;
  });
}

/** Link a recording to an existing account. */
export async function linkMeetingCustomerAction(meetingId: string, accountId: string): Promise<ActionState> {
  if (!meetingId || !accountId) return { ok: false, message: 'Pick a customer.' };
  const ctx = await requireCtx();
  const { linkMeetingCustomer } = await import('@/server/meetings/customer');
  return customerAction(meetingId, async () => {
    await linkMeetingCustomer(ctx, meetingId, accountId);
    return 'Filed this conversation under that customer.';
  });
}

export async function dismissMeetingCustomerAction(meetingId: string): Promise<ActionState> {
  if (!meetingId) return { ok: false, message: 'Missing meeting.' };
  const ctx = await requireCtx();
  const { dismissMeetingCustomer } = await import('@/server/meetings/customer');
  return customerAction(meetingId, async () => {
    await dismissMeetingCustomer(ctx, meetingId);
    return 'Marked as not a customer conversation.';
  });
}

/* ── Voice memos ─────────────────────────────────────────────────────────── */

const memoSchema = z.object({
  text: z.string().trim().min(20, 'Say a little more: that is too short to use.').max(60_000, 'That memo is too long.'),
  accountId: z.string().max(64).optional(),
  meetingId: z.string().max(64).optional(),
});

export type MemoState = ActionState & { accountId?: string | null; proposed?: number };

/**
 * Save what someone dictated: as a new memo (filed under an account, or left
 * for Figbolt to work out who it was about) or as the transcript of a meeting.
 */
export async function saveVoiceMemoAction(input: z.input<typeof memoSchema>): Promise<MemoState> {
  const parsed = memoSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'Check the memo.' };

  const ctx = await requireCtx();
  const limit = await checkRateLimit(`voice-memo-save:${ctx.workspaceId}`, 60, 3600);
  if (!limit.allowed) return { ok: false, message: 'Too many memos this hour. Try again later.' };

  try {
    const { saveVoiceMemo } = await import('@/server/meetings/voice-memo');
    const result = await saveVoiceMemo(ctx, parsed.data);

    revalidatePath('/meetings');
    revalidatePath(`/meetings/${result.meetingId}`);
    revalidatePath('/home');
    revalidatePath('/inbox');
    if (result.accountId) revalidatePath(`/accounts/${result.accountId}`);

    const waiting =
      result.proposed > 0
        ? ` ${result.proposed} change${result.proposed === 1 ? ' is' : 's are'} waiting for your approval.`
        : '';
    const message = result.needsCustomer
      ? 'Saved. Tell Figbolt which customer this was about to file it.'
      : `Saved and read.${waiting}`;

    return { ok: true, meetingId: result.meetingId, accountId: result.accountId, proposed: result.proposed, message };
  } catch (err) {
    if (err instanceof ValidationError) return { ok: false, message: err.message };
    if (err instanceof AuthorizationError) return { ok: false, message: err.message };
    console.error('[meetings] voice memo failed:', err);
    return { ok: false, message: 'Could not save that memo.' };
  }
}
