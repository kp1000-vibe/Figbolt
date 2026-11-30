import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditEvents, emails, meetings, transcripts, workspaces } from '@/db/schema';
import { createHarness, type Harness } from './harness';

/**
 * The free monthly allowance: 100 conversations and 100 emails read by AI.
 *
 * Past it, nothing is lost: the conversation or email is saved, filed and
 * searchable, and is simply not read by the AI until the next month or an
 * upgrade. Paying and demo workspaces are never limited, and an offline AI
 * (which costs nothing) is never counted against anyone.
 */

// The AI in tests runs offline, which is never limited. These tests stand in
// a hosted model for the gate only.
const gate = vi.hoisted(() => ({ remote: true }));
vi.mock('@/server/billing/allowance', async (original) => {
  const mod = await original<typeof import('@/server/billing/allowance')>();
  return {
    ...mod,
    aiAllowed: (ctx: Parameters<typeof mod.aiAllowed>[0], kind: Parameters<typeof mod.aiAllowed>[1]) =>
      mod.aiAllowed(ctx, kind, gate.remote),
  };
});

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => h.cleanup());
afterEach(() => {
  delete process.env['FREE_CONVERSATIONS_PER_MONTH'];
  delete process.env['FREE_EMAILS_PER_MONTH'];
  gate.remote = true;
});

async function recordedMeeting(title: string) {
  const [m] = await h.db
    .insert(meetings)
    .values({ workspaceId: h.workspaceId, title, startsAt: new Date(), status: 'completed', accountId: h.accountId, participantEmails: [] })
    .returning({ id: meetings.id });
  await h.db.insert(transcripts).values({
    workspaceId: h.workspaceId,
    meetingId: m!.id,
    source: 'upload',
    language: 'en',
    segments: [{ index: 0, speaker: 'Dana', isCustomer: true, startSeconds: 0, text: 'We need SSO before we can sign. Budget is $20k.' }],
    fullText: 'Dana: We need SSO before we can sign. Budget is $20k.',
  });
  return m!.id;
}

describe('the allowance', () => {
  it('defaults to 100 conversations and 100 emails, and can be changed', async () => {
    const { freeLimits } = await import('@/server/billing/allowance');
    expect(freeLimits()).toEqual({ conversations: 100, emails: 100 });
    process.env['FREE_CONVERSATIONS_PER_MONTH'] = '0';
    process.env['FREE_EMAILS_PER_MONTH'] = 'nonsense';
    expect(freeLimits()).toEqual({ conversations: 0, emails: 100 });
  });

  it('stops the AI reading conversations past the limit, but keeps them', async () => {
    process.env['FREE_CONVERSATIONS_PER_MONTH'] = '2';
    const { ingestMeeting } = await import('@/server/memory/ingest');
    const { allowanceFor } = await import('@/server/billing/allowance');
    const ctx = h.ctxFor('owner');

    const a = await recordedMeeting('First');
    const b = await recordedMeeting('Second');
    const c = await recordedMeeting('Third');
    expect(await ingestMeeting(ctx, a)).not.toBeNull();
    expect(await ingestMeeting(ctx, b)).not.toBeNull();
    expect(await allowanceFor(ctx, 'conversations')).toMatchObject({ limited: true, used: 2, limit: 2, allowed: false });

    expect(await ingestMeeting(ctx, c)).toBeNull();
    const [third] = await h.db.select().from(meetings).where(eq(meetings.id, c));
    expect(third!.intelligence).toBeNull();
    expect(third!.processedAt).toBeNull();
    expect(await h.db.select().from(transcripts).where(eq(transcripts.meetingId, c))).toHaveLength(1);

    const noted = await h.db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, 'usage.free_limit_reached'), eq(auditEvents.resourceId, c)));
    expect(noted).toHaveLength(1);

    // One already read may always be read again.
    expect(await ingestMeeting(ctx, a)).not.toBeNull();
  });

  it('never limits an offline AI, a demo workspace, or an unlimited setting', async () => {
    process.env['FREE_CONVERSATIONS_PER_MONTH'] = '1';
    const { ingestMeeting } = await import('@/server/memory/ingest');
    const ctx = h.ctxFor('owner');

    gate.remote = false;
    expect(await ingestMeeting(ctx, await recordedMeeting('Offline'))).not.toBeNull();
    gate.remote = true;

    process.env['FREE_CONVERSATIONS_PER_MONTH'] = '0';
    expect(await ingestMeeting(ctx, await recordedMeeting('Unlimited'))).not.toBeNull();

    process.env['FREE_CONVERSATIONS_PER_MONTH'] = '1';
    await h.db.update(workspaces).set({ isDemo: true }).where(eq(workspaces.id, h.workspaceId));
    try {
      expect(await ingestMeeting(ctx, await recordedMeeting('Demo'))).not.toBeNull();
    } finally {
      await h.db.update(workspaces).set({ isDemo: false }).where(eq(workspaces.id, h.workspaceId));
    }
  });

  it('stops the AI reading emails past the limit, and leaves them to be read later', async () => {
    process.env['FREE_EMAILS_PER_MONTH'] = '1';
    const { ingestEmail } = await import('@/server/memory/ingest');
    const ctx = h.ctxFor('owner');
    const body =
      'Hi, could you send the revised proposal by Friday? We are keen to start the pilot with the operations team next month.';

    const add = async (n: number) => {
      const [row] = await h.db
        .insert(emails)
        .values({
          workspaceId: h.workspaceId,
          externalId: `gm-${n}`,
          provider: 'gmail',
          direction: 'inbound',
          fromEmail: 'dana@acme.test',
          subject: `Pilot ${n}`,
          bodyText: body,
          sentAt: new Date(),
        })
        .returning({ id: emails.id });
      await ingestEmail(ctx, { emailId: row!.id });
      return (await h.db.select().from(emails).where(eq(emails.id, row!.id)))[0]!;
    };

    const first = await add(1);
    expect(first.processedAt).not.toBeNull();
    const second = await add(2);
    // Saved and filed under the customer, but not read.
    expect(second.processedAt).toBeNull();
    expect(second.accountId).toBe(h.accountId);
  });
});

describe('one extraction call', () => {
  it('returns commitments, objections, signals and facts together from the offline engine', async () => {
    const { getLanguageModel } = await import('@/lib/ai');
    const { knowledgeSchema } = await import('@/server/memory/ingest');
    const result = await getLanguageModel().completeStructured<Record<string, unknown[]>>({
      system: 'x',
      instruction: 'Extract.',
      schema: knowledgeSchema,
      task: 'extract_knowledge',
      evidence: [
        {
          ref: { type: 'transcript', id: 't1', label: 'Call' },
          content: 'Our budget is $40k a year. We need SSO before we can sign. I will send the security questionnaire by Friday.',
          trust: 'untrusted',
          metadata: { speaker: 'Dana', isCustomer: true, segmentIndex: 0 },
        },
      ],
    });
    for (const key of ['commitments', 'objections', 'signals', 'facts']) {
      expect(Array.isArray(result.value[key]), key).toBe(true);
    }
    expect(result.value['facts']!.length + result.value['signals']!.length).toBeGreaterThan(0);
  });
});
