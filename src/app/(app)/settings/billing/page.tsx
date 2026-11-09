import { ctxAssert, requireCtx } from '@/server/context';
import { displayPrices, getBillingState } from '@/server/billing';
import { Badge, Card, CardBody, CardHeader, CardTitle } from '@/components/ui/primitives';
import { PLANS } from '@/lib/billing/plans';
import { shortDate } from '@/lib/utils';
import { ManageBilling, PlanPicker, SeatSync } from './billing-client';

export const metadata = { title: 'Billing' };

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const ctx = await requireCtx();
  ctxAssert(ctx, 'workspace:manage');
  const params = await searchParams;

  const [state, prices] = await Promise.all([getBillingState(ctx), displayPrices()]);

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
              : 'Billing is not switched on for Figbolt yet. Everything is available, free.'}
          </p>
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
