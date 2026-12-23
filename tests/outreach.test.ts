import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { accounts, approvals, contacts, emails, meetings, objections, opportunities, workspaces } from '@/db/schema';
import { createApproval, decideApproval } from '@/server/approvals';
import { asksNotToBeEmailed, flagWaitingEmails, optedOut, FIRST_CONTACTS_PER_DAY } from '@/server/email/safety';
import { sendEmail } from '@/server/email/send';
import { __setEnrichmentProvider, type ProspectCandidate } from '@/server/intelligence/enrichment';
import { deriveIcp, findLookalikes } from '@/server/intelligence/prospecting';
import { customerWords, reachOutNow } from '@/server/intelligence/reach-out';
import { createHarness, type Harness } from './harness';

/** Outreach: who may be written to, who to write to now, and honest drafts. */

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

async function inbound(h: Harness, from: string, body: string, when: Date, accountId: string | null = null, subject = 'Hello') {
  const [row] = await h.db
    .insert(emails)
    .values({ workspaceId: h.workspaceId, direction: 'inbound', fromEmail: from, toEmails: ['us@test.dev'], subject, bodyText: body, sentAt: when, accountId })
    .returning();
  return row!;
}

describe('recognising "leave me alone"', () => {
  it.each(['Unsubscribe', 'Please unsubscribe me.', 'Hi,\nPlease stop emailing me.', 'Take me off your list', "Don't contact us again", 'Please remove me from this list.', 'STOP'])('%s', (t) =>
    expect(asksNotToBeEmailed(t)).toBe(true));
  it.each([
    'Sounds good. Click here to unsubscribe from our newsletter.',
    'If you no longer want these, unsubscribe me at https://x.test/u',
    'Please stop by the office on Friday.',
    'Can you remove the old furnace from the garage?',
    'Yes please, send the quote.\nOn Monday, Alex wrote:\n> reply unsubscribe me to stop',
    'We can stop the project at phase two.',
  ])('is not fooled by: %s', (t) => expect(asksNotToBeEmailed(t)).toBe(false));
});

describe('sending', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => h.cleanup());
  const send = (to: string, extra = {}) => sendEmail(h.ctxFor('owner'), { to: [to], subject: 'Hi', body: 'A message for you.', ...extra });

  it('refuses someone who opted out, in any case and in cc, until they write again', async () => {
    await inbound(h, 'Nora@Quiet.test', 'Please unsubscribe me.', daysAgo(3));
    await expect(send('nora@quiet.TEST')).rejects.toThrow(/asked not to be emailed/);
    await expect(sendEmail(h.ctxFor('owner'), { to: ['ok@fine.test'], cc: ['nora@quiet.test'], subject: 'x', body: 'A message.' })).rejects.toThrow(/asked not/);
    expect(await optedOut(h.otherCtx, ['nora@quiet.test'])).toEqual([]);
    await inbound(h, 'nora@quiet.test', 'Actually, could you send me a quote?', daysAgo(1));
    await expect(send('nora@quiet.test')).resolves.toBeTruthy();
  });

  it('leaves a refused approval open rather than using it up', async () => {
    await inbound(h, 'gone@quiet.test', 'Stop emailing me', daysAgo(1));
    const a = await createApproval(h.ctxFor('owner'), {
      tool: 'send_email', riskLevel: 'high', title: 'Email', payload: { to: ['gone@quiet.test'], subject: 'Hi', body: 'Hello there again.' },
      preview: { kind: 'text', body: 'x' },
    });
    await expect(decideApproval(h.ctxFor('owner'), { approvalId: a.id, decision: 'approve' })).rejects.toThrow(/asked not/);
    const [row] = await h.db.select().from(approvals).where(eq(approvals.id, a.id));
    expect(row!.status).toBe('pending');
  });

  it('limits first emails to strangers, but never customers or people who wrote to us', async () => {
    for (let i = 0; i < FIRST_CONTACTS_PER_DAY - 1; i++) await send(`new${i}@stranger.test`);
    // ok@fine.test was refused above, so this is the last one allowed today.
    await send('last@stranger.test');
    await expect(send('toomany@stranger.test')).rejects.toThrow(/25 new people/);
    await expect(send('new1@stranger.test')).resolves.toBeTruthy();
    await inbound(h, 'warm@lead.test', 'Can you help?', daysAgo(2));
    await expect(send('warm@lead.test')).resolves.toBeTruthy();
    await h.db.update(accounts).set({ lifecycleStage: 'customer' }).where(eq(accounts.id, h.accountId));
    await expect(send('billing@acme.test', { accountId: h.accountId })).resolves.toBeTruthy();
  }, 60_000);

  it('marks a waiting email when the person writes first', async () => {
    const make = (to: string) => createApproval(h.ctxFor('owner'), {
      tool: 'send_email', riskLevel: 'high', title: 'Follow up', rationale: 'Promised', payload: { to: [to], subject: 'S', body: 'Body of it.' }, preview: { kind: 'text', body: 'x' },
    });
    const mine = await make('Pat@Reply.test');
    const other = await make('else@reply.test');
    const old = await inbound(h, 'pat@reply.test', 'Earlier note', daysAgo(5));
    expect(await flagWaitingEmails(h.ctxFor('owner'), old.id)).toBe(0);
    const reply = await inbound(h, 'pat@reply.test', 'Changed my mind on the date', new Date(Date.now() + 1000), null, 'New date');
    expect(await flagWaitingEmails(h.ctxFor('owner'), reply.id)).toBe(1);
    expect(await flagWaitingEmails(h.ctxFor('owner'), reply.id)).toBe(0);
    const [a] = await h.db.select().from(approvals).where(eq(approvals.id, mine.id));
    const [b] = await h.db.select().from(approvals).where(eq(approvals.id, other.id));
    expect(a).toMatchObject({ status: 'pending', payload: mine.payload });
    expect(a!.rationale).toMatch(/has written since.*New date/);
    expect(b!.rationale).toBe('Promised');
  });
});

describe('who to contact now', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => h.cleanup());

  it('dates every reason, drops stale and answered ones, and puts returning lost deals first', async () => {
    const ctx = h.ctxFor('owner');
    const add = async (name: string) => (await h.db.insert(accounts).values({ workspaceId: h.workspaceId, name }).returning())[0]!.id;
    const [busy, back, stale, answered] = [await add('Busy Co'), await add('Back Co'), await add('Stale Co'), await add('Answered Co')];
    const [o] = await h.db.select().from(opportunities).where(eq(opportunities.id, h.opportunityId));
    await h.db.insert(opportunities).values({ workspaceId: h.workspaceId, accountId: back, pipelineId: o!.pipelineId, stageId: o!.stageId, name: 'Old', value: 1, status: 'lost', closedAt: daysAgo(60) });

    await inbound(h, 'a@busy.test', 'One', daysAgo(2), busy, 'First');
    await inbound(h, 'a@busy.test', 'Two', daysAgo(1), busy, 'Second');
    await h.db.insert(meetings).values({ workspaceId: h.workspaceId, accountId: busy, title: 'Call', startsAt: daysAgo(3), endsAt: daysAgo(3) });
    await h.db.insert(objections).values({ workspaceId: h.workspaceId, accountId: stale, category: 'price', summary: 'Too dear', sourceQuote: 'It costs more than we planned', sourceType: 'email', sourceId: 'eml_x', occurredAt: daysAgo(30) });
    await inbound(h, 'b@back.test', 'Are you still available?', daysAgo(4), back, 'Still there?');
    await inbound(h, 'c@ans.test', 'Question', daysAgo(5), answered);
    await h.db.insert(emails).values({ workspaceId: h.workspaceId, direction: 'outbound', fromEmail: 'us@test.dev', toEmails: ['c@ans.test'], subject: 'Re', sentAt: daysAgo(4), accountId: answered });

    const list = await reachOutNow(ctx);
    expect(list.map((r) => r.name)).toEqual(['Back Co', 'Busy Co']);
    expect(list[0]).toMatchObject({ cameBack: true });
    expect(list[1]!.signals).toHaveLength(3);
    for (const s of list.flatMap((r) => r.signals)) {
      expect(s.source.id).toBeTruthy();
      expect(Number.isNaN(Date.parse(s.at))).toBe(false);
    }
    expect(await reachOutNow(h.otherCtx)).toEqual([]);

    expect(await customerWords(ctx)).toMatchObject([{ category: 'price', customers: 1, quote: 'It costs more than we planned' }]);
    expect(await customerWords(h.otherCtx)).toEqual([]);
  });
});

describe('finding new companies', () => {
  let h: Harness;
  const candidate = (over: Partial<ProspectCandidate>): ProspectCandidate => ({
    name: 'New Co', domain: 'new.test', industry: 'Retail', employeeCount: 50, country: null, location: null, description: '', technologies: [],
    growthSignal: null, intentSignal: null, warmPath: null, contacts: [], source: 'test', ...over,
  });
  beforeAll(async () => {
    h = await createHarness();
    const [o] = await h.db.select().from(opportunities).where(eq(opportunities.id, h.opportunityId));
    for (const n of ['Won One', 'Won Two', 'Won Three']) {
      const [a] = await h.db.insert(accounts).values({ workspaceId: h.workspaceId, name: n, industry: 'Retail', employeeCount: 40 }).returning();
      await h.db.insert(contacts).values({ workspaceId: h.workspaceId, accountId: a!.id, firstName: 'A', lastName: n, title: 'Owner', buyingRole: 'decision_maker' });
      await h.db.insert(opportunities).values({ workspaceId: h.workspaceId, accountId: a!.id, pipelineId: o!.pipelineId, stageId: o!.stageId, name: n, value: 100, status: 'won', closedAt: new Date() });
    }
    await h.db.update(workspaces).set({ companyContext: { whatWeSell: 'Shop fitting and repairs. We cover the Bay Area.', competitors: ['Rival Ltd'] } }).where(eq(workspaces.id, h.workspaceId));
  });
  afterEach(() => {
    __setEnrichmentProvider(undefined);
    vi.restoreAllMocks();
  });
  afterAll(async () => h.cleanup());

  it('never offers the invented sample companies to a real business, only in the demo', async () => {
    const ctx = h.ctxFor('owner');
    const icp = (await deriveIcp(ctx))!;
    expect(icp.signers).toEqual([{ value: 'Owner', count: 3 }]);
    expect(await findLookalikes(ctx, icp)).toEqual({ connected: false, prospects: [], leftOut: [] });
    await h.db.update(workspaces).set({ isDemo: true }).where(eq(workspaces.id, h.workspaceId));
    expect((await findLookalikes(ctx, icp)).prospects.length).toBeGreaterThan(0);
    await h.db.update(workspaces).set({ isDemo: false }).where(eq(workspaces.id, h.workspaceId));
  });

  it('cuts competitors and known accounts, saying why, and drafts only what is true', async () => {
    __setEnrichmentProvider({
      name: 'test', live: true,
      findSimilar: async () => [candidate({}), candidate({ name: 'rival ltd', domain: null }), candidate({ name: 'Acme Test', domain: 'acme.test' }), candidate({ name: 'Farm Co', domain: 'farm.test', industry: 'Farming' })],
    });
    const ctx = h.ctxFor('owner');
    const r = await findLookalikes(ctx, (await deriveIcp(ctx))!);
    expect(r.prospects.map((p) => p.name).sort()).toEqual(['Farm Co', 'New Co']);
    expect(r.leftOut).toEqual([
      { name: 'rival ltd', reason: expect.stringMatching(/competitor/) },
      { name: 'Acme Test', reason: 'Already in your CRM' },
    ]);
    const body = (n: string) => r.prospects.find((p) => p.name === n)!.emailDraft.body;
    expect(body('New Co')).toMatch(/Shop fitting and repairs\./);
    expect(body('New Co')).toMatch(/I will not write again/);
    expect(body('New Co')).toMatch(/retail businesses like New Co/);
    expect(body('Farm Co')).not.toMatch(/we work with/);
    for (const p of r.prospects) expect(p.emailDraft.body + p.linkedinDraft).not.toMatch(/Won (One|Two|Three)|exception|audit trail|undefined/);
  });
});
