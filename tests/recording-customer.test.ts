import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { accounts, commitments, contacts, crmEvents, meetings, opportunities, transcripts } from '@/db/schema';
import { createHarness, type Harness } from './harness';
import { intakeTranscript } from '@/server/meetings/intake';
import {
  createMeetingCustomer,
  linkMeetingCustomer,
  meetingsNeedingCustomer,
  normaliseCompany,
} from '@/server/meetings/customer';

/**
 * Who a pocket recording was with.
 *
 * A recorder in someone's pocket captures the conversation but not the guest
 * list. These tests pin how far Figbolt may go on what was *said*: strong
 * evidence matching one existing account links automatically, anything else
 * is only a suggestion, and creating the customer is a person's one-tap
 * action. Linking moves the recording's notes and promises onto the account
 * without extracting them twice, and re-linking moves them again.
 */

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => h.cleanup());

let n = 0;
async function record(lines: [speaker: string, text: string][]) {
  const ctx = h.ctxFor('owner');
  n++;
  const result = await intakeTranscript(ctx, {
    externalId: `pocket:test-${n}-${Date.now()}`,
    source: 'pocket',
    title: `Coffee chat ${n}`,
    startsAt: new Date(Date.UTC(2026, 9, 10 + n, 9)).toISOString(),
    segments: lines.map(([speaker, text], i) => ({ speaker, text, startSeconds: i * 10 })),
  });
  const [meeting] = await h.db.select().from(meetings).where(eq(meetings.id, result.meetingId));
  return meeting!;
}

const commitmentsOf = (meetingId: string) =>
  h.db
    .select({ accountId: commitments.accountId, sourceId: commitments.sourceId })
    .from(commitments)
    .where(eq(commitments.workspaceId, h.workspaceId))
    .then((rows) => rows.filter((r) => r.sourceId !== meetingId || true));

describe('company names', () => {
  it('treats legal suffixes and punctuation as the same company', () => {
    expect(normaliseCompany('Acme Corp, Inc.')).toBe(normaliseCompany('ACME corporation'));
    expect(normaliseCompany('Smith & Sons Ltd')).toBe('smith and sons');
    expect(normaliseCompany('Globex')).not.toBe(normaliseCompany('Globex Systems'));
  });
});

describe('a recording that names a known customer', () => {
  it('links itself to that account, and its deal, with the promises moved across', async () => {
    const m = await record([
      ['Test Owner', 'Thanks for making time today.'],
      ['Dana Lee', "Of course. I'm Dana, I run operations at Acme Test."],
      ['Test Owner', 'I will send you the proposal by Friday.'],
      ['Dana Lee', 'Great, we need it live before March.'],
    ]);

    expect(m.accountId).toBe(h.accountId);
    expect(m.opportunityId).toBe(h.opportunityId);
    expect(m.intelligence?.customer?.status).toBe('linked_auto');
    expect(m.intelligence?.customer?.matchedBy).toBe('name');
    // The recorder is not the customer, in the suggestion or the transcript.
    expect(m.intelligence?.customer?.people.map((p) => p.name)).not.toContain('Test Owner');
    const [t] = await h.db.select().from(transcripts).where(eq(transcripts.meetingId, m.id));
    expect(t!.segments.filter((x) => x.speaker === 'Test Owner').every((x) => !x.isCustomer)).toBe(true);
    expect(t!.segments.filter((x) => x.speaker === 'Dana Lee').every((x) => x.isCustomer)).toBe(true);

    const timeline = await h.db
      .select({ id: crmEvents.id })
      .from(crmEvents)
      .where(and(eq(crmEvents.sourceId, m.id), eq(crmEvents.accountId, h.accountId)));
    expect(timeline.length).toBeGreaterThan(0);
  });
});

describe('a recording with someone new', () => {
  let meetingId: string;

  it('only suggests the customer, and asks a person', async () => {
    const m = await record([
      ['Test Owner', 'Good to meet you.'],
      ['Priya Shah', "Likewise. I'm Priya, I'm from Initech. Our budget is $40k."],
      ['Test Owner', 'I will send over a proposal next week.'],
    ]);
    meetingId = m.id;

    expect(m.accountId).toBeNull();
    expect(m.intelligence?.customer?.status).toBe('suggested');
    expect(m.intelligence?.customer?.companyName).toBe('Initech');
    expect(m.intelligence?.customer?.dealValue).toBe(40_000);
    // Nothing was created on the model's say-so.
    const [initech] = await h.db.select().from(accounts).where(and(eq(accounts.workspaceId, h.workspaceId), eq(accounts.name, 'Initech')));
    expect(initech).toBeUndefined();

    const waiting = await meetingsNeedingCustomer(h.ctxFor('owner'));
    expect(waiting.map((w) => w.id)).toContain(m.id);
  });

  it('a viewer cannot create the customer', async () => {
    await expect(
      createMeetingCustomer(h.ctxFor('viewer'), meetingId, { companyName: 'Initech', people: [] }),
    ).rejects.toThrow();
  });

  it('one tap creates the account, contact and deal, and links the recording', async () => {
    const before = await h.db.select({ id: commitments.id }).from(commitments).where(eq(commitments.workspaceId, h.workspaceId));

    const out = await createMeetingCustomer(h.ctxFor('owner'), meetingId, {
      companyName: 'Initech',
      people: [{ name: 'Priya' }],
      deal: { name: 'Initech pilot', value: 40_000 },
    });

    const [m] = await h.db.select().from(meetings).where(eq(meetings.id, meetingId));
    expect(m!.accountId).toBe(out.accountId);
    expect(m!.opportunityId).toBe(out.opportunityId);
    expect(m!.intelligence?.customer?.status).toBe('linked');

    const [priya] = await h.db.select().from(contacts).where(eq(contacts.id, out.contactIds[0]!));
    expect(priya!.firstName).toBe('Priya');
    expect(priya!.accountId).toBe(out.accountId);
    const [deal] = await h.db.select().from(opportunities).where(eq(opportunities.id, out.opportunityId!));
    expect(deal!.value).toBe(40_000);

    // Moved, not re-extracted: the same number of promises, now on Initech.
    const after = await h.db
      .select({ id: commitments.id, accountId: commitments.accountId })
      .from(commitments)
      .where(eq(commitments.workspaceId, h.workspaceId));
    expect(after.length).toBe(before.length);
    expect(after.some((c) => c.accountId === out.accountId)).toBe(true);

    const waiting = await meetingsNeedingCustomer(h.ctxFor('owner'));
    expect(waiting.map((w) => w.id)).not.toContain(meetingId);
  });

  it('re-linking moves everything to the new account and clears the old timeline', async () => {
    const [m] = await h.db.select().from(meetings).where(eq(meetings.id, meetingId));
    const from = m!.accountId!;

    await linkMeetingCustomer(h.ctxFor('owner'), meetingId, h.accountId);

    const [after] = await h.db.select().from(meetings).where(eq(meetings.id, meetingId));
    expect(after!.accountId).toBe(h.accountId);
    const left = await h.db
      .select({ id: crmEvents.id })
      .from(crmEvents)
      .where(and(eq(crmEvents.sourceId, meetingId), eq(crmEvents.accountId, from)));
    expect(left).toHaveLength(0);
    const rows = await commitmentsOf(meetingId);
    expect(rows.every((r) => r.accountId !== from)).toBe(true);
  });
});

describe('isolation', () => {
  it("never matches another workspace's account", async () => {
    const m = await record([
      ['Test Owner', 'Hello.'],
      ['Sam Doe', "Hi, I'm Sam from Foreign Account."],
    ]);
    expect(m.accountId).toBeNull();
    expect(m.intelligence?.customer?.matchedAccountId).toBeNull();
  });

  it('cannot link a recording to an account in another workspace', async () => {
    const m = await record([
      ['Test Owner', 'Hello.'],
      ['Lee Park', "Hi, I'm Lee from Hooli."],
    ]);
    await expect(linkMeetingCustomer(h.ctxFor('owner'), m.id, h.otherAccountId)).rejects.toThrow();
  });
});
