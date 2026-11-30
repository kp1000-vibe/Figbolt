import { ctxAssert, requireCtx } from '@/server/context';
import { displayPrices, getBillingState } from '@/server/billing';
import { Badge, Card, CardBody, CardHeader, CardTitle } from '@/components/ui/primitives';
import { PLANS } from '@/lib/billing/plans';
import { shortDate } from '@/lib/utils';
import { ManageBilling, PlanPicker, SeatSync } from './billing-client';
import { aiUsageThisMonth, freeLimits, onFreeAllowance } from '@/server/billing/allowance';

export const metadata = { title: 'Billing' };

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const ctx = await requireCtx();
  ctxAssert(ctx, 'workspace:manage');
  const params = await searchParams;

  const [state, prices, free, usage] = await Promise.all([getBillingState(ctx), displayPrices(), onFreeAllowance(ctx), aiUsageThisMonth(ctx)]);
  const limits = freeLimits();
  const meter = free ? <UsageMeter usage={usage} limits={limits} /> : null;

  if (!state.enabled) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Billing</CardTitle>
        </CardHeader>
        <CardBody className="pt-0">
          <p className="text-sm text-text-muted text-pretty">
            {ctx.session.workspace.isDemo
              ? 'This is a demo workspace, so it is never billed.'
              : 'Billing is not switched on for Figbolt yet. Everything is available, free, within the monthly allowance below.'}
          </p>
          {meter}
        </CardBody>
      </Card>
    );
  }

  const subscribed = state.status === 'active' || state.status === 'past_due' || state.status === 'canceling';

  return (
    <div className="space-y-5">
      {params['checkout'] === 'success' && (
        <p role="status" className="rounded-[var(--radius-md)] border border-success/25 bg-success-subtle px-3 py-2 text-xs text-success-text">
          Thanks! Stripe is confirming your subscription. This page updates within a minute.
        </p>
      )}
      {params['checkout'] === 'cancelled' && (
        <p role="status" className="rounded-[var(--radius-md)] border border-border bg-bg-subtle px-3 py-2 text-xs text-text-muted">
          Checkout was cancelled. Nothing was charged.
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Your plan</CardTitle>
          <StatusBadge status={state.status} />
        </CardHeader>
        <CardBody className="space-y-3 pt-0">
          <p className="text-sm text-text text-pretty">{summary(state)}</p>
          {meter}
          {state.status === 'past_due' && (
            <p className="text-xs text-warning-text text-pretty">
              Your last payment did not go through. Update your card in Manage billing to keep Figbolt running.
            </p>
          )}
          {state.plan === 'team' && subscribed && state.seats !== state.members && (
            <SeatSync seats={state.seats} members={state.members} />
          )}
          {state.hasCustomer && <ManageBilling />}
        </CardBody>
      </Card>

      {!subscribed && (
        <PlanPicker
          prices={prices}
          members={state.members}
          trialDaysLeft={state.status === 'trial' ? state.trialDaysLeft : 0}
        />
      )}

      <p className="text-2xs leading-relaxed text-text-subtle text-pretty">
        Payments are handled by Stripe. Figbolt never sees or stores your card. Change plan, update your card, download
        invoices or cancel any time from Manage billing.
      </p>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { tone: 'accent' | 'success' | 'warning' | 'danger' | 'neutral'; label: string }> = {
    trial: { tone: 'accent', label: 'Free trial' },
    active: { tone: 'success', label: 'Active' },
    canceling: { tone: 'warning', label: 'Cancels at period end' },
    past_due: { tone: 'warning', label: 'Payment due' },
    expired: { tone: 'danger', label: 'Trial ended' },
  };
  const s = map[status] ?? { tone: 'neutral' as const, label: status };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

function summary(state: Awaited<ReturnType<typeof getBillingState>>): string {
  const plan = state.plan ? PLANS[state.plan].name : null;
  const seats = state.plan === 'team' ? `, ${state.seats} seat${state.seats === 1 ? '' : 's'}` : '';
  const billed = state.interval === 'year' ? 'yearly' : 'monthly';
  switch (state.status) {
    case 'trial':
      return `You're on the free trial: ${state.trialDaysLeft} day${state.trialDaysLeft === 1 ? '' : 's'} left, until ${shortDate(new Date(state.trialEndsAt!))}. No card needed until you choose a plan.`;
    case 'expired':
      return 'Your free trial has ended. Choose a plan to keep using Figbolt. Your data is safe and waiting.';
    case 'active':
      return `${plan} plan${seats}, billed ${billed}.${state.currentPeriodEnd ? ` Renews ${shortDate(new Date(state.currentPeriodEnd))}.` : ''}`;
    case 'canceling':
      return `${plan} plan${seats}. Cancelled: access continues until ${state.currentPeriodEnd ? shortDate(new Date(state.currentPeriodEnd)) : 'the end of the period'}.`;
    case 'past_due':
      return `${plan} plan${seats}, billed ${billed}.`;
    default:
      return '';
  }
}

/** How much of the free monthly AI allowance is used. */
function UsageMeter({
  usage,
  limits,
}: {
  usage: { conversations: number; emails: number };
  limits: { conversations: number; emails: number };
}) {
  const rows = (
    [
      ['Conversations read by AI', usage.conversations, limits.conversations],
      ['Emails read by AI', usage.emails, limits.emails],
    ] as const
  ).filter(([, , limit]) => limit > 0);
  if (rows.length === 0) return null;
  return (
    <div className="space-y-2.5 rounded-[var(--radius-md)] border border-border px-3 py-2.5">
      <p className="text-2xs font-medium tracking-wide text-text-subtle uppercase">Free allowance this month</p>
      {rows.map(([label, used, limit]) => {
        const pct = Math.min(100, Math.round((used / limit) * 100));
        return (
          <div key={label}>
            <div className="flex items-baseline justify-between text-xs">
              <span className="text-text">{label}</span>
              <span className={used >= limit ? 'font-medium text-danger-text' : 'text-text-muted'}>
                {Math.min(used, limit)} of {limit}
              </span>
            </div>
            <div
              className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-muted"
              role="progressbar"
              aria-label={label}
              aria-valuenow={Math.min(used, limit)}
              aria-valuemin={0}
              aria-valuemax={limit}
            >
              <div className={`h-full rounded-full ${used >= limit ? 'bg-danger' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
      <p className="text-2xs text-text-subtle text-pretty">
        Past the allowance, conversations and emails are still saved and searchable; the AI reads them once you upgrade or
        when the allowance resets on the 1st.
      </p>
    </div>
  );
}
