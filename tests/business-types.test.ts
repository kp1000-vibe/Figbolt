import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from 'drizzle-orm';
import { opportunities, pipelineStages, pipelines, workspaces } from '@/db/schema';
import { createHarness, type Harness } from './harness';
import { BUSINESS_TYPES, businessAiContext, businessType, termsFor } from '@/lib/business-types';
import { navFor } from '@/components/layout/nav';
import { applyBusinessType } from '@/server/business-setup';

/**
 * What kind of business a workspace is, and what that changes: the words,
 * the sections shown, the pipeline stages and what the AI listens for.
 */

describe('the presets', () => {
  it('each has a working set of stages and words', () => {
    const keys = new Set<string>();
    for (const b of BUSINESS_TYPES) {
      expect(keys.has(b.key), `duplicate ${b.key}`).toBe(false);
      keys.add(b.key);
      expect(b.stages.filter((s) => s.type === 'won'), b.key).toHaveLength(1);
      expect(b.stages.filter((s) => s.type === 'lost'), b.key).toHaveLength(1);
      expect(b.stages[0]!.type, b.key).toBe('open');
      for (const word of Object.values(b.terms)) expect(word.length, b.key).toBeGreaterThan(1);
      expect(b.askExamples.length, b.key).toBeGreaterThanOrEqual(3);
    }
  });

  it('speaks a trade’s language', () => {
    expect(termsFor('hvac')).toMatchObject({ accounts: 'Customers', deals: 'Jobs', meetings: 'Visits' });
    expect(termsFor('consulting')).toMatchObject({ accounts: 'Clients', deals: 'Projects' });
    expect(termsFor('coaching')).toMatchObject({ deals: 'Engagements', meetings: 'Sessions' });
    // Unknown or missing: today’s generic CRM.
    expect(termsFor(undefined)).toMatchObject({ accounts: 'Accounts', deals: 'Deals' });
    expect(termsFor('not-a-type')).toMatchObject({ accounts: 'Accounts' });
  });

  it('tells the AI what to listen for in that work, and nothing for a generic business', () => {
    const hvac = businessAiContext('hvac');
    expect(hvac).toMatch(/^Business type: HVAC\./);
    expect(hvac).toMatch(/no heat/);
    expect(hvac).toMatch(/maintenance plan/);
    expect(hvac).not.toMatch(/\{label\}/);
    expect(businessAiContext('plumbing')).toMatch(/active leak/);
    expect(businessAiContext('other')).toBe('');
    expect(businessAiContext(null)).toBe('');
  });
});

describe('the navigation', () => {
  const labels = (key: string) => navFor(businessType(key)).flatMap((g) => g.items.map((i) => i.label));

  it('renames records and hides what a trade does not use', () => {
    const hvac = labels('hvac');
    expect(hvac).toEqual(expect.arrayContaining(['Customers', 'Jobs', 'Visits', 'Contacts', 'Tasks']));
    expect(hvac).not.toContain('Product signals');
    expect(hvac).not.toContain('Prospecting');
    expect(hvac).not.toContain('Accounts');
  });

  it('leaves a generic or software business as it was', () => {
    for (const key of ['other', 'software']) {
      expect(labels(key)).toEqual(expect.arrayContaining(['Accounts', 'Deals', 'Meetings', 'Product signals', 'Prospecting']));
    }
  });
});

describe('setting the business type', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => h.cleanup());

  async function freshWorkspace(context: Record<string, unknown> = {}) {
    const [ws] = await h.db
      .insert(workspaces)
      .values({ name: 'Cool Air Co', slug: `cool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, companyContext: context })
      .returning({ id: workspaces.id });
    const [p] = await h.db
      .insert(pipelines)
      .values({ workspaceId: ws!.id, name: 'Sales Pipeline', isDefault: true })
      .returning({ id: pipelines.id });
    await h.db.insert(pipelineStages).values({ workspaceId: ws!.id, pipelineId: p!.id, name: 'Discovery', position: 0, probability: 10 });
    return { workspaceId: ws!.id, pipelineId: p!.id };
  }

  const stagesOf = (pipelineId: string) =>
    h.db
      .select({ name: pipelineStages.name })
      .from(pipelineStages)
      .where(eq(pipelineStages.pipelineId, pipelineId))
      .orderBy(asc(pipelineStages.position))
      .then((rows) => rows.map((r) => r.name));

  it('switches an empty pipeline to the trade’s stages and fills in what is empty', async () => {
    const { workspaceId, pipelineId } = await freshWorkspace({ idealCustomer: 'Our own words' });
    const result = await applyBusinessType(h.db, workspaceId, 'hvac', { switchStages: true });

    expect(result).toEqual({ businessType: 'hvac', stagesSwitched: true });
    expect(await stagesOf(pipelineId)).toEqual(['New request', 'Visit booked', 'Quote sent', 'Approved', 'Job done', 'Lost']);
    const [p] = await h.db.select({ name: pipelines.name }).from(pipelines).where(eq(pipelines.id, pipelineId));
    expect(p!.name).toBe('Jobs board');

    const [ws] = await h.db.select({ c: workspaces.companyContext }).from(workspaces).where(eq(workspaces.id, workspaceId));
    expect(ws!.c).toMatchObject({ businessType: 'hvac', idealCustomer: 'Our own words' });
    expect(ws!.c?.whatWeSell).toMatch(/Heating, cooling/);
  });

  it('keeps the stages of a pipeline that already holds work', async () => {
    const { workspaceId, pipelineId } = await freshWorkspace();
    const [stage] = await h.db.select({ id: pipelineStages.id }).from(pipelineStages).where(eq(pipelineStages.pipelineId, pipelineId));
    const { accounts } = await import('@/db/schema');
    const [acc] = await h.db.insert(accounts).values({ workspaceId, name: 'Smith residence' }).returning({ id: accounts.id });
    await h.db.insert(opportunities).values({ workspaceId, accountId: acc!.id, pipelineId, stageId: stage!.id, name: 'AC install', value: 9000 } as never);

    const result = await applyBusinessType(h.db, workspaceId, 'plumbing', { switchStages: true });
    expect(result.stagesSwitched).toBe(false);
    expect(result.stagesKept).toMatch(/already has jobs/);
    expect(await stagesOf(pipelineId)).toEqual(['Discovery']);
    const [ws] = await h.db.select({ c: workspaces.companyContext }).from(workspaces).where(eq(workspaces.id, workspaceId));
    expect(ws!.c?.businessType).toBe('plumbing');
  });

  it('changes only the words and AI focus when stages are not asked for', async () => {
    const { workspaceId, pipelineId } = await freshWorkspace();
    expect(await applyBusinessType(h.db, workspaceId, 'consulting', { switchStages: false })).toEqual({
      businessType: 'consulting',
      stagesSwitched: false,
    });
    expect(await stagesOf(pipelineId)).toEqual(['Discovery']);
  });

  it('refuses a type that is not on the list', async () => {
    const { workspaceId } = await freshWorkspace();
    await expect(applyBusinessType(h.db, workspaceId, 'spaceship', { switchStages: true })).rejects.toThrow(/Pick a business type/);
  });

  it('hands the AI the business focus when it reads a conversation', async () => {
    const { workspaceBusiness } = await import('@/server/memory/ingest');
    const ctx = h.ctxFor('owner');
    await h.db
      .update(workspaces)
      .set({ companyContext: { businessType: 'electrical' } })
      .where(and(eq(workspaces.id, h.workspaceId)));
    expect(await workspaceBusiness(ctx)).toMatch(/^Business type: Electrical\..*panel/);
  });
});
