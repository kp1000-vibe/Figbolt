'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, CardBody } from '@/components/ui/primitives';
import { Spinner, useToast } from '@/components/ui/feedback';
import { PLAN_ORDER, PLANS } from '@/lib/billing/plans';
import type { BillingInterval, BillingPlan } from '@/db/schema';
import type { DisplayPrices } from '@/server/billing';
import { cn } from '@/lib/utils';
import { checkoutAction, portalAction, syncSeatsAction } from './actions';

const usd = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`);

export function PlanPicker({
  prices,
  members,
  trialDaysLeft,
}: {
  prices: DisplayPrices;
  members: number;
  trialDaysLeft: number;
}) {
  const { toast } = useToast();
  const yearlyAvailable = PLAN_ORDER.some((p) => prices[p].year !== null);
  const [interval, setInterval] = React.useState<BillingInterval>('month');
  const [pending, setPending] = React.useState<BillingPlan | null>(null);

  const choose = async (plan: BillingPlan) => {
    setPending(plan);
    const result = await checkoutAction({ plan, interval });
    if (result.ok && result.data?.url) {
      // Stripe's own page takes the card details. Keep the button busy while
      // the browser leaves.
      window.location.href = result.data.url;
      return;
    }
    setPending(null);
    toast({ title: 'Could not start checkout', description: result.ok ? 'Try again.' : result.error, tone: 'error' });
  };

  return (
    <section aria-labelledby="choose-plan">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="choose-plan" className="text-sm font-semibold text-text">
            Choose a plan
          </h2>
          {trialDaysLeft > 2 && (
            <p className="mt-0.5 text-2xs text-text-muted">
              You keep the rest of your trial: the first charge is when it ends, in {trialDaysLeft} days.
            </p>
          )}
        </div>
        {yearlyAvailable && (
          <div role="radiogroup" aria-label="Billing period" className="flex rounded-[var(--radius-md)] bg-bg-muted p-0.5 text-xs">
            {(['month', 'year'] as const).map((i) => (
              <button
                key={i}
                type="button"
                role="radio"
                aria-checked={interval === i}
                onClick={() => setInterval(i)}
                className={cn(
                  'rounded-[var(--radius-sm)] px-3 py-1.5 transition-colors',
                  interval === i ? 'bg-surface font-medium text-text shadow-[var(--shadow-sm)]' : 'text-text-muted hover:text-text',
                )}
              >
                {i === 'month' ? 'Monthly' : 'Yearly · 2 months free'}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {PLAN_ORDER.map((id) => {
          const plan = PLANS[id];
          const price = interval === 'year' ? prices[id].year : prices[id].month;
          const tooMany = id === 'solo' && members > 1;
          const recommended = id === (members > 1 ? 'team' : 'solo');
          return (
            <Card key={id} className={cn('flex flex-col', recommended && 'border-accent-border')}>
              <CardBody className="flex flex-1 flex-col pt-4">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-text">{plan.name}</h3>
                  {recommended && <Badge tone="accent">Best fit</Badge>}
                </div>
                <p className="mt-0.5 text-2xs text-text-muted">{plan.tagline}</p>
                <p className="mt-3">
                  {price === null ? (
                    <span className="text-xs text-text-subtle">Not available {interval === 'year' ? 'yearly' : 'monthly'}</span>
                  ) : (
                    <>
                      <span className="text-2xl font-semibold tabular text-text">{usd(price)}</span>
                      <span className="text-xs text-text-muted">
                        {plan.perSeat ? ' per user' : ''} / {interval === 'year' ? 'year' : 'month'}
                      </span>
                    </>
                  )}
                </p>
                {plan.perSeat && price !== null && members > 1 && (
                  <p className="mt-0.5 text-2xs text-text-subtle">
                    {members} people = {usd(price * members)} / {interval === 'year' ? 'year' : 'month'}
                  </p>
                )}
                <ul className="mt-3 flex-1 space-y-1.5">
                  {plan.features.map((f) => (
                    <li key={f} className="flex gap-2 text-xs text-text-muted">
                      <span className="mt-1.5 size-1 shrink-0 rounded-full bg-accent" />
                      {f}
                    </li>
                  ))}
                </ul>
                <Button
                  className="mt-4 w-full"
                  variant={recommended ? 'primary' : 'secondary'}
                  onClick={() => void choose(id)}
                  disabled={pending !== null || price === null || tooMany}
                  title={tooMany ? `Solo is for one person; this workspace has ${members}.` : undefined}
                >
                  {pending === id && <Spinner className="size-3" />}
                  {tooMany ? 'For one person only' : `Choose ${plan.name}`}
                </Button>
              </CardBody>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

export function ManageBilling() {
  const { toast } = useToast();
  const [pending, setPending] = React.useState(false);
  return (
    <Button
      onClick={async () => {
        setPending(true);
        const result = await portalAction();
        if (result.ok && result.data?.url) {
          window.location.href = result.data.url;
          return;
        }
        setPending(false);
        toast({ title: 'Could not open billing', description: result.ok ? 'Try again.' : result.error, tone: 'error' });
      }}
      disabled={pending}
    >
      {pending && <Spinner className="size-3" />}
      Manage billing
    </Button>
  );
}

export function SeatSync({ seats, members }: { seats: number; members: number }) {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, setPending] = React.useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] bg-bg-subtle px-3 py-2 text-xs text-text-muted">
      <span className="min-w-0 flex-1">
        You pay for {seats} seat{seats === 1 ? '' : 's'} and have {members} people in this workspace.
      </span>
      <Button
        size="sm"
        onClick={async () => {
          setPending(true);
          const result = await syncSeatsAction();
          setPending(false);
          toast(
            result.ok
              ? { title: 'Seats updated', description: result.message, tone: 'success' }
              : { title: 'Could not update seats', description: result.error, tone: 'error' },
          );
          if (result.ok) router.refresh();
        }}
        disabled={pending}
      >
        {pending && <Spinner className="size-3" />}
        Match seats to team
      </Button>
    </div>
  );
}
