import Link from 'next/link';
import { requireCtx } from '@/server/context';
import { deriveIcp, findLookalikes } from '@/server/intelligence/prospecting';
import { getEnrichmentProvider } from '@/server/intelligence/enrichment';
import { customerWords, reachOutNow, SIGNAL_DAYS, STRONG_SIGNALS } from '@/server/intelligence/reach-out';
import { PageShell } from '@/components/layout/app-shell';
import {
  Badge,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  EmptyState,
  PageHeader,
  ProgressBar,
  SectionLabel,
  Stat,
} from '@/components/ui/primitives';
import { CitationChip, CitationList } from '@/components/ai/citation';
import { ProspectCard } from './prospect-card';
import { NavIcon, Sparkle } from '@/components/layout/icons';
import { money, moneyShort, number } from '@/lib/utils';

export const metadata = { title: 'Prospecting' };

/**
 * Outbound prospecting.
 *
 * The ICP is derived from the deals that actually closed fastest, so the whole
 * page rests on evidence the workspace already owns rather than on a profile
 * someone typed in. When there is not enough closed history to derive one, it
 * says so instead of guessing.
 */
export default async function ProspectingPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const params = await searchParams;
  const ctx = await requireCtx();

  const provider = getEnrichmentProvider();
  const [icp, now, words] = await Promise.all([deriveIcp(ctx), reachOutNow(ctx), customerWords(ctx)]);
  const found = icp ? await findLookalikes(ctx, icp, { limit: 12, query: params.q }) : null;
  const prospects = found?.prospects ?? [];

  return (
    <PageShell wide>
      <PageHeader
        title="Prospecting"
        description="Who to contact now, what your customers say, and companies like the ones you already win."
        eyebrow={
          provider.live ? (
            <Badge tone="success">{provider.name} connected</Badge>
          ) : found?.connected ? (
            <Badge tone="accent">Sample companies</Badge>
          ) : undefined
        }
      />

      {/* ── Who to contact now ──────────────────────────────────────────── */}
      <Card className="mt-5">
        <CardHeader>
          <div>
            <CardTitle>Contact now</CardTitle>
            <p className="mt-0.5 text-2xs text-text-subtle">
              From the last {SIGNAL_DAYS} days, and not answered yet. Lost deals that came back are first.
            </p>
          </div>
        </CardHeader>
        <CardBody className="pt-0">
          {now.length === 0 ? (
            <p className="text-xs text-text-muted">Nobody is waiting. New messages, meetings and requests appear here.</p>
          ) : (
            <ul className="divide-y divide-border">
              {now.map((r) => (
                <li key={r.accountId} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/accounts/${r.accountId}`} className="inline-flex min-h-6 items-center text-sm font-medium text-text hover:text-accent-text">
                      {r.name}
                    </Link>
                    {r.cameBack && <Badge tone="success">Came back</Badge>}
                    {r.signals.length >= STRONG_SIGNALS && <Badge tone="warning">{r.signals.length} signals</Badge>}
                  </div>
                  <ul className="mt-1 space-y-1">
                    {r.signals.slice(0, 3).map((s) => (
                      <li key={`${s.source.id}-${s.label}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted">
                        <span className="min-w-0 break-words">{s.label}</span>
                        <CitationChip source={{ ...s.source, label: 'Source' }} />
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>

      {words.length > 0 && (
        <Card className="mt-5">
          <CardHeader>
            <div>
              <CardTitle>In your customers’ words</CardTitle>
              <p className="mt-0.5 text-2xs text-text-subtle">
                What they push back on most, over 90 days. Use these words in your emails and posts.
              </p>
            </div>
          </CardHeader>
          <CardBody className="pt-0">
            <ul className="space-y-3">
              {words.map((w) => (
                <li key={w.category} className="min-w-0">
                  <p className="text-xs font-medium text-text">
                    <span className="capitalize">{w.category.replace(/_/g, ' ')}</span>{' '}
                    <span className="font-normal text-text-subtle">
                      {w.customers} {w.customers === 1 ? 'customer' : 'customers'}
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs break-words text-text-muted text-pretty">“{w.quote}”</p>
                  <div className="mt-1"><CitationChip source={w.source} /></div>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}

      {!icp ? (
        <EmptyState
          className="mt-6"
          icon={<NavIcon name="signal" />}
          title="Not enough closed history to derive an ICP"
          description="Prospecting works backwards from the deals you have actually won. Once at least three opportunities are closed-won, Bolt derives the profile and scores lookalikes against it."
        />
      ) : (
        <>
          {/* ── Derived ICP ─────────────────────────────────────────────── */}
          <Card className="mt-5">
            <CardHeader>
              <div>
                <CardTitle>Your ideal customer, derived from outcomes</CardTitle>
                <p className="mt-0.5 text-2xs text-text-subtle">
                  Built from your {icp.sampleSize} won deals, not from a form
                </p>
              </div>
              <Badge tone="accent">
                <Sparkle className="size-3" />
                {icp.sampleSize} deals
              </Badge>
            </CardHeader>
            <CardBody className="pt-0">
              <p className="text-sm leading-relaxed text-text text-pretty">{icp.narrative}</p>

              <div className="mt-4 grid grid-cols-2 gap-5 sm:grid-cols-4">
                <Stat label="Avg deal value" value={moneyShort(icp.averageDealValue)} />
                <Stat label="Avg cycle" value={`${icp.averageCycleDays}d`} />
                <Stat
                  label="Headcount band"
                  value={
                    icp.employeeRange
                      ? `${number(icp.employeeRange.min)}–${number(icp.employeeRange.max)}`
                      : '—'
                  }
                  hint={icp.employeeRange ? `median ${number(icp.employeeRange.median)}` : undefined}
                />
                <Stat label="Top industry" value={icp.industries[0]?.value ?? '—'} />
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <SectionLabel>Industries that closed</SectionLabel>
                  <ul className="mt-1.5 space-y-1.5">
                    {icp.industries.map((industry) => (
                      <li key={industry.value} className="min-w-0">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="min-w-0 truncate text-xs text-text-muted">
                            {industry.value}
                          </span>
                          <span className="shrink-0 text-2xs tabular text-text-subtle">
                            {industry.count}
                          </span>
                        </div>
                        <ProgressBar
                          className="mt-1"
                          value={industry.count}
                          max={icp.sampleSize}
                          label={`${industry.count} of ${icp.sampleSize}`}
                        />
                      </li>
                    ))}
                  </ul>
                </div>

                <div>
                  {icp.signers.length > 0 && (
                    <div className="mb-4">
                      <SectionLabel>Who decides</SectionLabel>
                      <p className="mt-1 text-xs text-text-muted">
                        {icp.signers.map((s) => `${s.value} (${s.count})`).join(', ')}
                      </p>
                    </div>
                  )}
                  <SectionLabel>What they were buying for</SectionLabel>
                  {icp.commonThemes.length === 0 ? (
                    <p className="mt-1.5 text-xs text-text-subtle">
                      No product themes recorded on those accounts yet.
                    </p>
                  ) : (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {icp.commonThemes.map((theme) => (
                        <Badge key={theme} tone="info" size="md">
                          {theme}
                        </Badge>
                      ))}
                    </div>
                  )}

                  <SectionLabel className="mt-4">Fastest closes</SectionLabel>
                  <ul className="mt-1">
                    {icp.basedOn.slice(0, 5).map((deal) => (
                      <li key={deal.accountId} className="flex items-baseline justify-between gap-2">
                        <Link
                          href={`/accounts/${deal.accountId}`}
                          className="min-w-0 truncate py-1 text-xs text-text-muted hover:text-accent-text"
                        >
                          {deal.name}
                        </Link>
                        <span className="shrink-0 text-2xs tabular text-text-subtle">
                          {money(deal.value)} · {deal.cycleDays}d
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {icp.evidence.length > 0 && (
                <div className="mt-4 border-t border-border pt-3">
                  <CitationList sources={icp.evidence} numbered={false} label="Evidence" />
                </div>
              )}
            </CardBody>
          </Card>

          {/* ── Candidates ──────────────────────────────────────────────── */}
          <div className="mt-6">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
              <SectionLabel>Lookalike accounts · {prospects.length}</SectionLabel>
              <span className="text-2xs text-text-subtle">
                Scored against the profile above. Accounts already in your CRM are excluded.
              </span>
            </div>

            {prospects.length === 0 ? (
              <EmptyState
                icon={<NavIcon name="building" />}
                title={found?.connected ? 'No companies found' : 'No company data source connected'}
                description={
                  found?.connected
                    ? 'Nothing matched this profile. Try a wider search.'
                    : 'Figbolt only suggests real companies, so this stays empty until a data source such as Apollo is connected. Your customer profile above is ready to search with.'
                }
              />
            ) : (
              // grid-cols-1 is minmax(0, 1fr). Without it the implicit column
              // is `auto`, which grows to the widest nowrap line in any card
              // and pushed the whole list past a phone's edge.
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {prospects.map((prospect) => (
                  <ProspectCard key={prospect.name} prospect={prospect} />
                ))}
              </div>
            )}
          </div>

          {found && found.leftOut.length > 0 && (
            <Card className="mt-6">
              <CardBody className="pt-4">
                <SectionLabel>Left out</SectionLabel>
                <p className="mt-1 text-2xs text-text-subtle">Check a few. If a good company was cut, change the rule that cut it.</p>
                <ul className="mt-2 space-y-1">
                  {found.leftOut.map((c) => (
                    <li key={c.name} className="text-xs text-text-muted">
                      <span className="font-medium text-text">{c.name}</span>: {c.reason}
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          )}

          {!provider.live && found?.connected && (
            <Card className="mt-6 border-accent-border bg-accent-subtle">
              <CardBody className="pt-4">
                <p className="text-xs font-semibold text-accent-text">
                  These companies are samples
                </p>
                <p className="mt-1.5 text-2xs leading-relaxed text-accent-text/85 text-pretty">
                  They are invented, to show how this works in the demo. A real workspace never sees
                  them: it shows companies only from a connected data source.
                </p>
              </CardBody>
            </Card>
          )}
        </>
      )}
    </PageShell>
  );
}
