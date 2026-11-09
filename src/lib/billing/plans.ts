import type { BillingInterval, BillingPlan } from '@/db/schema';

/**
 * Figbolt's plans, as shown to customers. Safe for the browser: no price IDs
 * or keys. The amounts here are what the page shows when Stripe cannot be
 * asked; the real amounts are read from the Stripe prices, so changing a
 * price in Stripe changes what customers see and pay.
 */

export const TRIAL_DAYS = 14;

export type PlanInfo = {
  id: BillingPlan;
  name: string;
  tagline: string;
  perSeat: boolean;
  /** Fallback display price in USD per month (per seat for Team). */
  monthly: number;
  /** Fallback display price in USD per year: two months free. */
  yearly: number;
  maxSeats: number | null;
  features: string[];
};

export const PLANS: Record<BillingPlan, PlanInfo> = {
  solo: {
    id: 'solo',
    name: 'Solo',
    tagline: 'For one person running their own business.',
    perSeat: false,
    monthly: 29,
    yearly: 290,
    maxSeats: 1,
    features: [
      'Pocket, Plaud and Omi recordings filed for you',
      'Gmail, Calendar, Zoom, Meet and Teams',
      'Follow-ups, deals and a morning brief',
      'Ask Bolt and AI voice agents with your approval',
    ],
  },
  team: {
    id: 'team',
    name: 'Team',
    tagline: 'For a small team sharing one customer memory.',
    perSeat: true,
    monthly: 49,
    yearly: 490,
    maxSeats: null,
    features: [
      'Everything in Solo',
      'Shared customers, deals and meeting notes',
      'Roles and permissions for each teammate',
      'Each person connects their own logins privately',
    ],
  },
};

export const PLAN_ORDER: BillingPlan[] = ['solo', 'team'];

export function intervalLabel(interval: BillingInterval): string {
  return interval === 'year' ? 'yearly' : 'monthly';
}

/** What the app shows and allows, derived from the stored subscription. */
export type BillingState = {
  /** False when Stripe is not configured: billing is off and nothing is locked. */
  enabled: boolean;
  status: 'off' | 'trial' | 'active' | 'past_due' | 'canceling' | 'expired';
  plan: BillingPlan | null;
  interval: BillingInterval | null;
  seats: number;
  members: number;
  trialEndsAt: string | null;
  trialDaysLeft: number;
  currentPeriodEnd: string | null;
  hasCustomer: boolean;
  /** The app is locked to the billing page until someone subscribes. */
  locked: boolean;
};
