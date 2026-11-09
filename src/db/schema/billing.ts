import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { primaryId, timestamps } from './_shared';
import { workspaces } from './identity';

/**
 * A workspace's subscription, mirrored from Stripe.
 *
 * Stripe is the source of truth for money; this row is the copy the app
 * reads on every request, kept current by signed webhooks. A workspace gets
 * one row the first time billing looks at it, starting its free trial, which
 * needs no card. Card details never touch Figbolt: Stripe Checkout and the
 * Stripe billing portal collect and store them.
 */
export const billingSubscriptions = pgTable(
  'billing_subscriptions',
  {
    id: primaryId('bill'),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    stripeCustomerId: text('stripe_customer_id'),
    stripeSubscriptionId: text('stripe_subscription_id'),
    /** The subscription item that carries the seat quantity. */
    stripeItemId: text('stripe_item_id'),
    plan: text('plan').$type<BillingPlan>(),
    interval: text('interval').$type<BillingInterval>(),
    /** Stripe's status, or `trialing` for the card-free trial before checkout. */
    status: text('status').$type<SubscriptionStatus>().notNull().default('trialing'),
    seats: integer('seats').notNull().default(1),
    trialEndsAt: timestamp('trial_ends_at', { withTimezone: true, mode: 'date' }).notNull(),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true, mode: 'date' }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('billing_subscriptions_ws_key').on(t.workspaceId),
    index('billing_subscriptions_customer_idx').on(t.stripeCustomerId),
    index('billing_subscriptions_sub_idx').on(t.stripeSubscriptionId),
  ],
);

/** Stripe events already applied, so a redelivery is a no-op. */
export const billingEvents = pgTable('billing_events', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export type BillingPlan = 'solo' | 'team';
export type BillingInterval = 'month' | 'year';
export type SubscriptionStatus =
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'unpaid'
  | 'canceled'
  | 'incomplete'
  | 'incomplete_expired'
  | 'paused';
