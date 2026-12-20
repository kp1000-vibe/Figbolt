import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { accounts, meetings, memoryFacts, opportunities, pipelines, pipelineStages, workspaces } from '@/db/schema';
import { businessType } from '@/lib/business-types';
import { extractTradeFacts, isTrade, mergeEquipment } from '@/lib/trade';
import { AuthorizationError } from '@/lib/security/permissions';
import { applyBusinessType } from '@/server/business-setup';
import { saveVoiceMemo } from '@/server/meetings/voice-memo';
import { propertyOf, saveProperty, workBoard } from '@/server/trade';
import { createHarness, type Harness } from './harness';

/**
 * The trade features: what is pulled out of a conversation about a property,
 * where it is kept, and the work board built from it.
 */

const NOW = new Date('2026-12-19T12:00:00Z');
const read = (...s: string[]) => Object.fromEntries(extractTradeFacts(s, NOW).map((f) => [f.key, f.valueText]));

describe('reading a trade conversation', () => {
  it('finds the property, equipment, age, urgency and plan', () => {
    expect(
      read(
        'There is no heat since last night.',
        'The address is 18 Maple Street.',
        'It is a Trane furnace, about fifteen years old.',
        'She asked about a maintenance plan.',
        'There is a dog in the back yard.',
      ),
    ).toEqual({
      urgent_issue: 'No heat',
      property_address: '18 Maple Street',
      equipment: 'Trane furnace',
      equipment_year: '2011',
      maintenance_plan: 'Wants one',
      access_notes: 'There is a dog in the back yard.',
    });
  });

  it('knows each trade’s emergencies', () => {
    expect(read('The water heater is leaking all over the garage.')['urgent_issue']).toBe('Active leak');
    expect(read('We lost power in half the house.')['urgent_issue']).toBe('No power');
    expect(read('I can smell gas near the boiler.')['urgent_issue']).toBe('Gas smell');
    expect(read('The AC is not cooling.')['urgent_issue']).toBe('No cooling');
  });

  it('is not fooled by problems already dealt with, or ordinary talk', () => {
    expect(read('There is no leak any more.')).not.toHaveProperty('urgent_issue');
    expect(read('You fixed the leak last year.')).not.toHaveProperty('urgent_issue');
    expect(read('My daughter is fifteen years old.')).toEqual({});
    expect(read('We have been customers from 2019.')).not.toHaveProperty('equipment_year');
  });

  it('never stores a gate code or where a key is hidden', () => {
    expect(read('Use the side gate, the code is 4417.')).not.toHaveProperty('access_notes');
    expect(read('The key is under the mat by the side door.')).not.toHaveProperty('access_notes');
  });

  it('adds equipment rather than replacing it', () => {
    expect(mergeEquipment('Trane furnace', 'AC')).toBe('Trane furnace, AC');
    expect(mergeEquipment('Furnace', 'Trane furnace')).toBe('Trane furnace');
    expect(mergeEquipment('Trane furnace', 'Furnace')).toBe('Trane furnace');
  });

  it('applies to trades only', () => {
    expect(['hvac', 'plumbing', 'electrical', 'contractor'].every(isTrade)).toBe(true);
    expect([null, 'other', 'software', 'consulting'].some(isTrade)).toBe(false);
  });
});

describe('an HVAC company', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => h.cleanup());

  const MEMO =
    'Saw Maria Lopez at 18 Maple Street this morning. There is no heat in the house. It is a Trane furnace, about fifteen years old. ' +
    'She asked about a maintenance plan. I will send her the quote by Friday.';

  it('stores none of it for a business that is not a trade', async () => {
    await saveVoiceMemo(h.ctxFor('owner'), { text: MEMO, accountId: h.accountId });
    expect(await propertyOf(h.ctxFor('owner'), h.accountId)).toEqual({});
  });

  it('fills in the customer’s property from a voice memo, and puts them on the board', async () => {
    await applyBusinessType(h.db, h.workspaceId, 'hvac', { switchStages: false });
    const ctx = h.ctxFor('owner');
    await saveVoiceMemo(ctx, { text: MEMO, accountId: h.accountId });

    const p = await propertyOf(ctx, h.accountId);
    expect(p.urgent_issue).toMatchObject({ value: 'No heat', source: 'derived' });
    expect(p.urgent_issue!.quote).toMatch(/no heat in the house/);
    expect(p.property_address!.value).toBe('18 Maple Street');
    expect(p.equipment!.value).toBe('Trane furnace');

    const board = await workBoard(ctx, businessType('hvac'));
    expect(board.urgent).toMatchObject([{ accountId: h.accountId, issue: 'No heat' }]);
    expect(board.serviceDue).toMatchObject([{ accountId: h.accountId, why: 'Asked about a maintenance plan' }]);
  });

  it('names a homeowner as the customer, with no company', async () => {
    const r = await saveVoiceMemo(h.ctxFor('owner'), { text: MEMO.replace('Maria Lopez', 'Peter Grant') });
    const [m] = await h.db.select().from(meetings).where(eq(meetings.id, r.meetingId));
    expect(m!.intelligence?.customer?.companyName).toBe('Peter Grant');
    expect(r.needsCustomer).toBe(true);
  });

  it('takes a handled call off the board, and lets a person correct the details', async () => {
    const ctx = h.ctxFor('owner');
    await saveProperty(ctx, h.accountId, { urgent_issue: 'Handled', equipment: 'Trane furnace, Carrier AC', maintenance_plan: 'On a plan', access_notes: '' });
    const p = await propertyOf(ctx, h.accountId);
    expect(p.equipment).toMatchObject({ value: 'Trane furnace, Carrier AC', source: 'manual' });
    const board = await workBoard(ctx, businessType('hvac'));
    expect(board.urgent).toEqual([]);
    expect(board.serviceDue[0]!.why).toMatch(/about 15 years old/);

    // History is kept: the old value is closed, not erased.
    const rows = await h.db.select().from(memoryFacts).where(eq(memoryFacts.key, 'urgent_issue'));
    expect(rows.map((r) => r.status).sort()).toEqual(['active', 'superseded']);
  });

  it('lists quotes waiting, longest first, and only open ones', async () => {
    const [pl] = await h.db.insert(pipelines).values({ workspaceId: h.workspaceId, name: 'Jobs board' }).returning();
    const [stage] = await h.db.insert(pipelineStages).values({ workspaceId: h.workspaceId, pipelineId: pl!.id, name: 'Quote sent', position: 2, probability: 50 }).returning();
    const add = (name: string, days: number, status = 'open') =>
      h.db.insert(opportunities).values({
        workspaceId: h.workspaceId, accountId: h.accountId, pipelineId: pl!.id, stageId: stage!.id, name, value: 9000, status,
        stageEnteredAt: new Date(Date.now() - days * 86_400_000),
      } as never);
    await add('New AC', 2);
    await add('Furnace swap', 9);
    await add('Old job', 30, 'lost');
    const { quotes } = await workBoard(h.ctxFor('owner'), businessType('hvac'));
    expect(quotes.map((q) => [q.name, q.days])).toEqual([['Furnace swap', 9], ['New AC', 2]]);
  });

  it('is closed to read-only roles and to other workspaces', async () => {
    await expect(saveProperty(h.ctxFor('viewer'), h.accountId, { equipment: 'x' })).rejects.toBeInstanceOf(AuthorizationError);
    await expect(saveProperty(h.ctxFor('owner'), h.otherAccountId, { equipment: 'x' })).rejects.toThrow(/no longer exists/);
    const [foreign] = await h.db.select({ id: accounts.id }).from(accounts).innerJoin(workspaces, eq(workspaces.id, accounts.workspaceId)).where(eq(accounts.id, h.otherAccountId));
    expect((await workBoard(h.ctxFor('owner'), businessType('hvac'))).urgent.some((u) => u.accountId === foreign!.id)).toBe(false);
  });
});

describe('a photographer', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await applyBusinessType(h.db, h.workspaceId, 'photography', { switchStages: false });
  });
  afterAll(async () => h.cleanup());

  const customerOf = async (text: string) => {
    const r = await saveVoiceMemo(h.ctxFor('owner'), { text });
    const [m] = await h.db.select().from(meetings).where(eq(meetings.id, r.meetingId));
    return m!.intelligence?.customer?.companyName;
  };

  it('files a person as the client, and still prefers a company when there is one', async () => {
    expect(await customerOf('Met Priya Shah about her wedding in June. She wants eight hours and an album. I will send the quote tomorrow.')).toBe('Priya Shah');
    expect(await customerOf('Met Dana Reed from Brightwater Hotels about a product shoot. I will send the quote tomorrow.')).toMatch(/Brightwater/);
  });

  it('speaks of shoots and quotes, with no property card', () => {
    const b = businessType('photography');
    expect(b.terms).toMatchObject({ accounts: 'Clients', deals: 'Shoots' });
    expect(b.stages.map((s) => s.name)).toContain('Quote sent');
    expect(b.aiFocus).toMatch(/deposit/);
    expect(isTrade('photography')).toBe(false);
  });
});

describe('signing up', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => h.cleanup());

  it('creates the business already set up for its trade', async () => {
    const { createWorkspace } = await import('@/server/workspace-setup');
    const ctx = h.ctxFor('owner');
    const make = (businessType?: string) => createWorkspace(h.db, { id: ctx.userId!, name: 'Sam' }, { name: 'Bright Spark Electric', businessType });

    const id = await make('electrical');
    const [ws] = await h.db.select().from(workspaces).where(eq(workspaces.id, id));
    expect(ws).toMatchObject({ name: 'Bright Spark Electric', onboardingStep: 'company', companyContext: { businessType: 'electrical' } });
    const stages = await h.db.select({ name: pipelineStages.name }).from(pipelineStages).where(eq(pipelineStages.workspaceId, id));
    expect(stages.map((s) => s.name)).toEqual(expect.arrayContaining(['New request', 'Quote sent', 'Job done']));
    expect(stages).toHaveLength(6);

    // A second business with the same name still gets its own address.
    const [again] = await h.db.select().from(workspaces).where(eq(workspaces.id, await make()));
    expect(again!.slug).not.toBe(ws!.slug);
  });
});
