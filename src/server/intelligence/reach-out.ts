import { sql } from 'drizzle-orm';
import type { SourceRef } from '@/db/schema';
import type { Ctx } from '../context';
import { rawQuery } from '../db-query';

/**
 * Who is worth contacting now, and why.
 *
 * Built only from things this workspace saw itself: messages, meetings and
 * requests. Each reason carries its date and the record it came from, and
 * nothing older than the window counts, because a reason to write goes stale.
 * People we have already answered since are left out.
 */

export const SIGNAL_DAYS = 14;
/** This many separate reasons on one customer is worth acting on today. */
export const STRONG_SIGNALS = 3;

export type ReachOut = {
  accountId: string;
  name: string;
  cameBack: boolean;
  signals: { label: string; at: string; source: SourceRef }[];
};

type Row = {
  account_id: string; name: string; kind: 'came_back' | 'email' | 'meeting' | 'request' | 'objection';
  title: string; at: string; source_type: string; source_id: string;
};

export async function reachOutNow(ctx: Ctx, limit = 8): Promise<ReachOut[]> {
  const ws = ctx.workspaceId;
  const since = sql`now() - make_interval(days => ${SIGNAL_DAYS}::int)`;
  const rows = await rawQuery<Row>(
    ctx,
    sql`
      WITH lost AS (
        -- Lost, with nothing else open or won since.
        SELECT o.account_id, max(o.closed_at) AS lost_at
        FROM opportunities o
        WHERE o.workspace_id = ${ws} AND o.deleted_at IS NULL AND o.status = 'lost' AND o.closed_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM opportunities x
            WHERE x.workspace_id = ${ws} AND x.account_id = o.account_id AND x.deleted_at IS NULL AND x.status IN ('open', 'won')
          )
        GROUP BY 1
      ),
      seen AS (
        SELECT e.account_id, CASE WHEN l.lost_at < e.sent_at THEN 'came_back' ELSE 'email' END AS kind,
               e.subject AS title, e.sent_at AS at, 'email' AS source_type, e.id AS source_id
        FROM emails e LEFT JOIN lost l ON l.account_id = e.account_id
        WHERE e.workspace_id = ${ws} AND e.deleted_at IS NULL AND e.direction = 'inbound' AND e.sent_at > ${since}
        UNION ALL
        SELECT m.account_id, CASE WHEN l.lost_at < m.starts_at THEN 'came_back' ELSE 'meeting' END,
               m.title, m.starts_at, 'meeting', m.id
        FROM meetings m LEFT JOIN lost l ON l.account_id = m.account_id
        WHERE m.workspace_id = ${ws} AND m.deleted_at IS NULL AND m.starts_at > ${since} AND m.starts_at <= now()
        UNION ALL
        SELECT p.account_id, 'request', p.title, p.occurred_at, p.source_type, p.source_id
        FROM product_signals p
        WHERE p.workspace_id = ${ws} AND p.deleted_at IS NULL AND p.occurred_at > ${since} AND p.occurred_at <= now()
        UNION ALL
        SELECT b.account_id, 'objection', b.summary, b.occurred_at, b.source_type, b.source_id
        FROM objections b
        WHERE b.workspace_id = ${ws} AND b.deleted_at IS NULL AND b.status = 'open' AND b.occurred_at > ${since} AND b.occurred_at <= now()
      )
      SELECT s.account_id, a.name, s.kind, s.title, s.at::text AS at, s.source_type, s.source_id
      FROM seen s
      JOIN accounts a ON a.id = s.account_id AND a.workspace_id = ${ws} AND a.deleted_at IS NULL
      WHERE s.at <= now()
        AND NOT EXISTS (
          SELECT 1 FROM emails r
          WHERE r.workspace_id = ${ws} AND r.account_id = s.account_id AND r.deleted_at IS NULL
            AND r.direction = 'outbound' AND r.sent_at > s.at
        )
      ORDER BY s.at DESC
      LIMIT 400
    `,
  );

  const LABEL: Record<Row['kind'], string> = {
    came_back: 'Back in touch after a lost deal',
    email: 'Wrote to you',
    meeting: 'You spoke',
    request: 'Asked for',
    objection: 'Raised a concern',
  };

  const byAccount = new Map<string, ReachOut>();
  for (const r of rows) {
    const entry = byAccount.get(r.account_id) ?? { accountId: r.account_id, name: r.name, cameBack: false, signals: [] };
    byAccount.set(r.account_id, entry);
    if (r.kind === 'came_back') entry.cameBack = true;
    const at = new Date(r.at).toISOString();
    // The same thing said twice in one conversation is one reason.
    if (entry.signals.some((s) => s.source.id === r.source_id && s.label.startsWith(LABEL[r.kind]))) continue;
    entry.signals.push({
      label: `${LABEL[r.kind]}: ${r.title}`,
      at,
      source: { type: r.source_type as SourceRef['type'], id: r.source_id, label: r.title, occurredAt: at },
    });
  }

  return [...byAccount.values()]
    .sort((a, b) => Number(b.cameBack) - Number(a.cameBack) || b.signals.length - a.signals.length || b.signals[0]!.at.localeCompare(a.signals[0]!.at))
    .slice(0, limit);
}

export type CustomerWords = { category: string; customers: number; mentions: number; quote: string; source: SourceRef };

/** What customers push back on, most common first, each with their own words. */
export async function customerWords(ctx: Ctx, days = 90): Promise<CustomerWords[]> {
  const rows = await rawQuery<{ category: string; customers: number; mentions: number; quote: string; source_type: string; source_id: string; at: string }>(
    ctx,
    sql`
      SELECT category, count(DISTINCT account_id)::int AS customers, count(*)::int AS mentions,
             (array_agg(COALESCE(source_quote, summary) ORDER BY occurred_at DESC))[1] AS quote,
             (array_agg(source_type ORDER BY occurred_at DESC))[1] AS source_type,
             (array_agg(source_id ORDER BY occurred_at DESC))[1] AS source_id,
             max(occurred_at)::text AS at
      FROM objections
      WHERE workspace_id = ${ctx.workspaceId} AND deleted_at IS NULL
        AND occurred_at > now() - make_interval(days => ${days}::int)
      GROUP BY category
      ORDER BY customers DESC, mentions DESC
      LIMIT 5
    `,
  );
  return rows.map((r) => ({
    category: r.category,
    customers: r.customers,
    mentions: r.mentions,
    quote: r.quote,
    source: { type: r.source_type as SourceRef['type'], id: r.source_id, label: 'Where they said it', occurredAt: new Date(r.at).toISOString() },
  }));
}
