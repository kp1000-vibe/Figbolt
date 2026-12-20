import Link from 'next/link';
import type { BusinessType } from '@/lib/business-types';
import { isTrade } from '@/lib/trade';
import type { WorkBoard } from '@/server/trade';
import { Badge, Card, CardBody } from '@/components/ui/primitives';
import { moneyShort, relativeTime } from '@/lib/utils';

/**
 * The day, for this kind of business. A trade sees who is urgent, which
 * quotes are waiting on an answer and whose equipment is due; a studio or a
 * consultant sees the proposals waiting. Hidden for a generic CRM.
 */
export function WorkBoardCard({ business, board }: { business: BusinessType; board: WorkBoard }) {
  const trade = isTrade(business.key);
  // The word this business uses for its own stage.
  const quoteWord = business.stages.some((s) => /quote/i.test(s.name)) ? 'Quotes' : 'Proposals';

  return (
    <Card className="mt-6">
      <CardBody className="pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-text">{business.label}: what needs you</h2>
          <Link
            href="/share?memo=1"
            className="inline-flex min-h-9 items-center rounded-[var(--radius-sm)] border border-border px-3 text-xs font-medium text-text hover:bg-bg-muted"
          >
            Log a {business.terms.meeting.toLowerCase()} by voice
          </Link>
        </div>
        <div className={trade ? 'mt-4 grid gap-6 md:grid-cols-3' : 'mt-4'}>
          {trade && (
            <Column title="Urgent now" count={board.urgent.length} tone="danger" empty="No urgent calls.">
              {board.urgent.map((u) => (
                <Row key={u.accountId} href={`/accounts/${u.accountId}`} title={u.name} note={`${u.issue}, ${relativeTime(u.since)}`} />
              ))}
            </Column>
          )}
          <Column title={`${quoteWord} waiting`} count={board.quotes.length} tone="warning" empty={`No ${quoteWord.toLowerCase()} waiting on an answer.`}>
            {board.quotes.map((q) => (
              <Row
                key={q.id}
                href={`/opportunities/${q.id}`}
                title={q.accountName ?? q.name}
                note={`${moneyShort(q.value)}, ${q.days === 0 ? 'sent today' : `waiting ${q.days} day${q.days === 1 ? '' : 's'}`}`}
              />
            ))}
          </Column>
          {trade && (
            <Column title="Service opportunities" count={board.serviceDue.length} tone="info" empty="Nothing due. Equipment age and plans appear here as customers mention them.">
              {board.serviceDue.map((s) => (
                <Row key={s.accountId} href={`/accounts/${s.accountId}`} title={s.name} note={s.why} />
              ))}
            </Column>
          )}
        </div>
      </CardBody>
    </Card>
  );
}

function Column({
  title,
  count,
  tone,
  empty,
  children,
}: {
  title: string;
  count: number;
  tone: 'danger' | 'warning' | 'info';
  empty: string;
  children: React.ReactNode;
}) {
  return (
    <section className="min-w-0">
      <h3 className="flex items-center gap-2 text-xs font-medium text-text-muted">
        {title}
        {count > 0 && <Badge tone={tone}>{count}</Badge>}
      </h3>
      {count === 0 ? <p className="mt-2 text-xs text-text-subtle text-pretty">{empty}</p> : <ul className="mt-2 space-y-1">{children}</ul>}
    </section>
  );
}

function Row({ href, title, note }: { href: string; title: string; note: string }) {
  return (
    <li>
      <Link href={href} className="group block py-1">
        <span className="block truncate text-sm text-text group-hover:text-accent-text">{title}</span>
        <span suppressHydrationWarning className="block text-2xs text-text-muted">{note}</span>
      </Link>
    </li>
  );
}
