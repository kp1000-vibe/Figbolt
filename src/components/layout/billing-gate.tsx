'use client';

import Link from 'next/link';
import type { BillingState } from '@/lib/billing/plans';

/**
 * Billing reminders inside the app.
 *
 * A quiet banner in the last days of the trial or when a payment failed, and
 * a full stop once the trial is over with no plan. Settings stays reachable
 * so an admin can subscribe (and anyone can sign out); data is never touched.
 */
export function BillingBanner({ billing, canManage }: { billing: BillingState; canManage: boolean }) {
  let text: string | null = null;
  if (billing.status === 'trial' && billing.trialDaysLeft <= 5) {
    text =
      billing.trialDaysLeft <= 1
        ? 'Your free trial ends today.'
        : `Your free trial ends in ${billing.trialDaysLeft} days.`;
  } else if (billing.status === 'past_due') {
    text = 'Your last payment did not go through.';
  }
  if (!text) return null;

  return (
    <div className="border-b border-warning/30 bg-warning-subtle px-4 py-2 text-center text-xs text-warning-text">
      {text}{' '}
      {canManage ? (
        <Link href="/settings/billing" className="font-medium underline underline-offset-2">
          {billing.status === 'past_due' ? 'Update your card' : 'Choose a plan'}
        </Link>
      ) : (
        'Ask a workspace admin to choose a plan.'
      )}
    </div>
  );
}

export function Paywall({ canManage }: { canManage: boolean }) {
  return (
    <div className="mx-auto flex min-h-[70dvh] max-w-md flex-col items-center justify-center px-6 text-center">
      <h1 className="text-xl font-semibold tracking-tight text-text">Your free trial has ended</h1>
      <p className="mt-2 text-sm text-text-muted text-pretty">
        Everything you recorded and filed is safe. Choose a plan to pick up where you left off.
      </p>
      {canManage ? (
        <Link
          href="/settings/billing"
          className="mt-6 rounded-[var(--radius-md)] bg-accent px-5 py-2.5 text-sm font-medium text-white shadow-[var(--shadow-md)] transition-colors hover:bg-accent-hover"
        >
          Choose a plan
        </Link>
      ) : (
        <p className="mt-6 text-xs text-text-subtle">Ask a workspace admin to choose a plan.</p>
      )}
    </div>
  );
}
