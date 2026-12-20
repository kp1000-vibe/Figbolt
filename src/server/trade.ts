import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { accounts, memoryFacts, opportunities, pipelineStages } from '@/db/schema';
import type { BusinessType } from '@/lib/business-types';
import { AGEING_YEARS, HANDLED, TRADE_FACTS, URGENT_DAYS, isTrade, isTradeFact, type TradeFactKey } from '@/lib/trade';
import { ctxAssert, scope, scoped, ValidationError, type Ctx } from './context';
import { currentFacts, recordFact } from './memory/facts';

/**
 * The trade side of a workspace: one customer's property and equipment, and
 * the day's work board (who is urgent, which quotes are waiting, whose
 * equipment is due). All of it is read from customer facts and the pipeline,
 * so nothing here has to be kept up by hand.
 */

export type PropertyFact = { value: string; quote: string | null; source: 'derived' | 'manual' | 'import' | 'integration'; since: Date };
export type Property = Partial<Record<TradeFactKey, PropertyFact>>;

export async function propertyOf(ctx: Ctx, accountId: string): Promise<Property> {
  const out: Property = {};
  for (const f of await currentFacts(ctx, 'account', accountId)) {
    if (isTradeFact(f.key) && f.valueText) {
      out[f.key] = { value: f.valueText, quote: f.sourceQuote, source: f.source, since: f.validFrom };
    }
  }
  return out;
}

/** What a person typed on the customer page. An emptied field is cleared. */
export async function saveProperty(ctx: Ctx, accountId: string, values: Partial<Record<TradeFactKey, string>>): Promise<void> {
  ctxAssert(ctx, 'record:update');
  const [account] = await ctx.db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(scope(ctx, accounts), eq(accounts.id, accountId)))
    .limit(1);
  if (!account) throw new ValidationError('That customer no longer exists.');

  const current = await propertyOf(ctx, accountId);
  const now = new Date();
  for (const key of Object.keys(TRADE_FACTS) as TradeFactKey[]) {
    const value = values[key]?.trim();
    if (value === undefined || value === (current[key]?.value ?? '')) continue;
    if (value === '') {
      await ctx.db
        .update(memoryFacts)
        .set({ status: 'superseded', validUntil: now })
        .where(
          scoped(ctx, memoryFacts, eq(memoryFacts.subjectType, 'account'), eq(memoryFacts.subjectId, accountId), eq(memoryFacts.key, key), eq(memoryFacts.status, 'active')),
        );
      continue;
    }
    await recordFact(ctx, {
      subjectType: 'account',
      subjectId: accountId,
      accountId,
      key,
      label: TRADE_FACTS[key],
      valueText: value.slice(0, 300),
      confidence: 1,
      source: 'manual',
      validFrom: now,
    });
  }
}

export type WorkBoard = {
  urgent: { accountId: string; name: string; issue: string; since: Date }[];
  quotes: { id: string; name: string; accountName: string | null; value: number; days: number }[];
  serviceDue: { accountId: string; name: string; why: string }[];
};

const LIMIT = 5;

export async function workBoard(ctx: Ctx, business: BusinessType, now = new Date()): Promise<WorkBoard> {
  const trade = isTrade(business.key);

  const waiting = ctx.db
    .select({
      id: opportunities.id,
      name: opportunities.name,
      accountName: accounts.name,
      value: opportunities.value,
      enteredAt: opportunities.stageEnteredAt,
    })
    .from(opportunities)
    .innerJoin(pipelineStages, eq(pipelineStages.id, opportunities.stageId))
    .leftJoin(accounts, eq(accounts.id, opportunities.accountId))
    .where(scoped(ctx, opportunities, eq(opportunities.status, 'open'), sql`${pipelineStages.name} ~* '(quote|proposal|estimate|bid)'`))
    .orderBy(asc(opportunities.stageEnteredAt))
    .limit(LIMIT);

  const facts = trade
    ? ctx.db
        .select({ accountId: accounts.id, name: accounts.name, key: memoryFacts.key, value: memoryFacts.valueText, since: memoryFacts.validFrom })
        .from(memoryFacts)
        .innerJoin(accounts, eq(accounts.id, memoryFacts.subjectId))
        .where(
          scoped(
            ctx,
            memoryFacts,
            eq(memoryFacts.subjectType, 'account'),
            eq(memoryFacts.status, 'active'),
            inArray(memoryFacts.key, ['urgent_issue', 'equipment', 'equipment_year', 'maintenance_plan']),
            isNull(accounts.deletedAt),
          ),
        )
        .orderBy(desc(memoryFacts.validFrom))
    : Promise.resolve([]);

  const [quoteRows, factRows] = await Promise.all([waiting, facts]);

  const urgentSince = new Date(now.getTime() - URGENT_DAYS * 86_400_000);
  const urgent = factRows
    .filter((f) => f.key === 'urgent_issue' && f.value && f.value !== HANDLED && f.since >= urgentSince)
    .slice(0, LIMIT)
    .map((f) => ({ accountId: f.accountId, name: f.name, issue: f.value!, since: f.since }));

  const byAccount = new Map<string, { name: string; facts: Record<string, string> }>();
  for (const f of factRows) {
    const row = byAccount.get(f.accountId) ?? { name: f.name, facts: {} };
    if (f.value) row.facts[f.key] ??= f.value;
    byAccount.set(f.accountId, row);
  }
  const serviceDue = [...byAccount.entries()]
    .flatMap(([accountId, row]) => {
      const age = now.getFullYear() - Number(row.facts['equipment_year']);
      const what = row.facts['equipment'] ?? 'Equipment';
      if (row.facts['maintenance_plan'] === 'Wants one') return [{ accountId, name: row.name, why: 'Asked about a maintenance plan', rank: 100 }];
      if (Number.isFinite(age) && age >= AGEING_YEARS) return [{ accountId, name: row.name, why: `${what}, about ${age} years old`, rank: age }];
      return [];
    })
    .sort((a, b) => b.rank - a.rank)
    .slice(0, LIMIT)
    .map(({ accountId, name, why }) => ({ accountId, name, why }));

  return {
    urgent,
    quotes: quoteRows.map((q) => ({
      id: q.id,
      name: q.name,
      accountName: q.accountName,
      value: q.value,
      days: Math.max(0, Math.floor((now.getTime() - (q.enteredAt?.getTime() ?? now.getTime())) / 86_400_000)),
    })),
    serviceDue,
  };
}
