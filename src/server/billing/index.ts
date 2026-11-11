import { and, count, eq } from 'drizzle-orm';
import type { Database } from '@/db/client';
import {
  billingEvents,
  billingSubscriptions,
  users,
  workspaceMembers,
  workspaces,
  type BillingInterval,
  type BillingPlan,
  type SubscriptionStatus,
} from '@/db/schema';
import { env } from '@/lib/env';
import { PLANS, TRIAL_DAYS, type BillingState } from '@/lib/billing/plans';
import { ctxAssert, ValidationError, type Ctx } from '../context';
import { record } from '../audit';
import {
  billingConfigured,
  planForPrice,
  priceId,
  stripe,
  type StripeCheckoutSession,
  type StripeEvent,
  type StripeSubscription,
} from './stripe';

/**
 * Billing: a card-free trial, then a Solo or Team subscription through Stripe.
 *
 * Rules kept here rather than in pages:
 *   - Only workspace admins change billing (`workspace:manage`).
 *   - Billing is off entirely until Stripe is configured, and demo workspaces
 *     are never billed, so turning it on cannot lock anyone out by accident.
 *   - A workspace that existed before billing starts its trial the first time
 *     billing sees it, not from its creation date.
 *   - Stripe webhooks are the only thing that marks a workspace as paid, and
 *     they are matched to a workspace by the Stripe customer Figbolt created
 *     for it, never by anything the browser sends.
 */

const DAY = 86_400_000;

type Row = typeof billingSubscriptions.$inferSelect;

/** The workspace's billing row, created (starting the trial) on first sight. */
export async function subscriptionRow(db: Database, workspaceId: string, now = new Date()): Promise<Row> {
  const [existing] = await db
    .select()
    .from(billingSubscriptions)
    .where(eq(billingSubscriptions.workspaceId, workspaceId))
    .limit(1);
  if (existing) return existing;

  await db
    .insert(billingSubscriptions)
    .values({ workspaceId, trialEndsAt: new Date(now.getTime() + TRIAL_DAYS * DAY) })
    .onConflictDoNothing();
  const [row] = await db
    .select()
    .from(billingSubscriptions)
    .where(eq(billingSubscriptions.workspaceId, workspaceId))
    .limit(1);
  return row!;
}

async function memberCount(db: Database, workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.status, 'active')));
  return Math.max(1, Number(row?.n ?? 1));
}

const PAID: SubscriptionStatus[] = ['active', 'trialing'];

export function deriveState(row: Row, members: number, enabled: boolean, now = new Date()): BillingState {
  const trialDaysLeft = Math.max(0, Math.ceil((row.trialEndsAt.getTime() - now.getTime()) / DAY));
  const subscribed = Boolean(row.stripeSubscriptionId);

  let status: BillingState['status'];
  if (!enabled) status = 'off';
  else if (subscribed && PAID.includes(row.status)) status = row.cancelAtPeriodEnd ? 'canceling' : 'active';
  else if (subscribed && row.status === 'past_due') status = 'past_due';
  else if (row.trialEndsAt.getTime() > now.getTime()) status = 'trial';
  else status = 'expired';

  return {
    enabled,
    status,
    plan: row.plan ?? null,
    interval: row.interval ?? null,
    seats: row.seats,
    members,
    trialEndsAt: row.trialEndsAt.toISOString(),
    trialDaysLeft,
    currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
    hasCustomer: Boolean(row.stripeCustomerId),
    locked: status === 'expired',
  };
}

export async function getBillingState(ctx: Ctx, now = new Date()): Promise<BillingState> {
  const [ws] = await ctx.db
    .select({ isDemo: workspaces.isDemo })
    .from(workspaces)
    .where(eq(workspaces.id, ctx.workspaceId))
    .limit(1);
  const enabled = billingConfigured() && !ws?.isDemo;
  const members = await memberCount(ctx.db, ctx.workspaceId);
  if (!enabled) {
    return {
      enabled: false, status: 'off', plan: null, interval: null, seats: members, members,
      trialEndsAt: null, trialDaysLeft: 0, currentPeriodEnd: null, hasCustomer: false, locked: false,
    };
  }
  return deriveState(await subscriptionRow(ctx.db, ctx.workspaceId, now), members, true, now);
}

/**
 * Whether a workspace is past its trial with no plan. For callers with no
 * signed-in person: API keys, device webhooks and scheduled jobs.
 */
export async function workspaceLocked(db: Database, workspaceId: string, now = new Date()): Promise<boolean> {
  if (!billingConfigured()) return false;
  const [ws] = await db.select({ isDemo: workspaces.isDemo }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!ws || ws.isDemo) return false;
  const row = await subscriptionRow(db, workspaceId, now);
  return deriveState(row, 1, true, now).locked;
}

/* ── Checkout and portal ──────────────────────────────────────────────────── */

function appUrl(path: string): string {
  return `${env.APP_URL.replace(/\/$/, '')}${path}`;
}

async function ensureCustomer(ctx: Ctx, row: Row): Promise<string> {
  if (row.stripeCustomerId) return row.stripeCustomerId;

  const [ws] = await ctx.db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, ctx.workspaceId)).limit(1);
  const [me] = ctx.userId
    ? await ctx.db.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, ctx.userId)).limit(1)
    : [];

  const customer = await stripe<{ id: string }>(
    'POST',
    '/customers',
    {
      name: ws?.name ?? 'Figbolt workspace',
      ...(me?.email ? { email: me.email } : {}),
      metadata: { workspace_id: ctx.workspaceId },
    },
    // One customer per workspace even if two admins click at once.
    { idempotencyKey: `figbolt-customer-${ctx.workspaceId}` },
  );

  await ctx.db
    .update(billingSubscriptions)
    .set({ stripeCustomerId: customer.id, updatedAt: new Date() })
    .where(eq(billingSubscriptions.workspaceId, ctx.workspaceId));
  return customer.id;
}

/** Start Stripe Checkout for a plan. Returns the Stripe-hosted page to send the browser to. */
export async function startCheckout(
  ctx: Ctx,
  choice: { plan: BillingPlan; interval: BillingInterval },
  now = new Date(),
): Promise<string> {
  ctxAssert(ctx, 'workspace:manage');
  if (!billingConfigured()) throw new ValidationError('Billing is not set up yet.');

  const price = priceId(choice.plan, choice.interval);
  if (!price) throw new ValidationError(`The ${PLANS[choice.plan].name} plan is not available ${choice.interval === 'year' ? 'yearly' : 'monthly'} yet.`);

  const row = await subscriptionRow(ctx.db, ctx.workspaceId, now);
  if (row.stripeSubscriptionId && PAID.includes(row.status) ) {
    throw new ValidationError('This workspace already has a subscription. Use Manage billing to change it.');
  }

  const members = await memberCount(ctx.db, ctx.workspaceId);
  if (choice.plan === 'solo' && members > 1) {
    throw new ValidationError(`Solo is for one person, and this workspace has ${members}. Choose Team.`);
  }
  const seats = choice.plan === 'team' ? members : 1;
  const customer = await ensureCustomer(ctx, row);

  // Keep whatever is left of the free trial: no charge until it ends. Stripe
  // needs a trial end at least two days out.
  const keepTrial = row.trialEndsAt.getTime() - now.getTime() > 2 * DAY;

  const session = await stripe<StripeCheckoutSession>('POST', '/checkout/sessions', {
    mode: 'subscription',
    customer,
    client_reference_id: ctx.workspaceId,
    line_items: [{ price, quantity: seats }],
    allow_promotion_codes: true,
    success_url: appUrl('/settings/billing?checkout=success'),
    cancel_url: appUrl('/settings/billing?checkout=cancelled'),
    metadata: { workspace_id: ctx.workspaceId },
    subscription_data: {
      metadata: { workspace_id: ctx.workspaceId },
      ...(keepTrial ? { trial_end: Math.floor(row.trialEndsAt.getTime() / 1000) } : {}),
    },
  });
  if (!session.url) throw new ValidationError('Stripe did not return a checkout page.');

  await record(ctx, {
    action: 'billing.checkout_started',
    resourceType: 'workspace',
    resourceId: ctx.workspaceId,
    riskLevel: 'medium',
    metadata: { plan: choice.plan, interval: choice.interval, seats },
  });
  return session.url;
}

/** Stripe's billing portal: change plan, card, seats; see invoices; cancel. */
export async function openPortal(ctx: Ctx): Promise<string> {
  ctxAssert(ctx, 'workspace:manage');
  if (!billingConfigured()) throw new ValidationError('Billing is not set up yet.');
  const row = await subscriptionRow(ctx.db, ctx.workspaceId);
  if (!row.stripeCustomerId) throw new ValidationError('Choose a plan first.');

  const portal = await stripe<{ url: string }>('POST', '/billing_portal/sessions', {
    customer: row.stripeCustomerId,
    return_url: appUrl('/settings/billing'),
  });
  return portal.url;
}

/** Bring a Team subscription's seat count in line with the people in the workspace. */
export async function syncSeats(ctx: Ctx): Promise<{ seats: number; changed: boolean }> {
  ctxAssert(ctx, 'workspace:manage');
  const row = await subscriptionRow(ctx.db, ctx.workspaceId);
  const members = await memberCount(ctx.db, ctx.workspaceId);
  if (!billingConfigured() || row.plan !== 'team' || !row.stripeSubscriptionId || !row.stripeItemId) {
    return { seats: row.seats, changed: false };
  }
  if (row.seats === members) return { seats: members, changed: false };

  await stripe('POST', `/subscriptions/${encodeURIComponent(row.stripeSubscriptionId)}`, {
    items: [{ id: row.stripeItemId, quantity: members }],
    proration_behavior: 'create_prorations',
  });
  // The webhook confirms it; store it now so the page is right immediately.
  await ctx.db
    .update(billingSubscriptions)
    .set({ seats: members, updatedAt: new Date() })
    .where(eq(billingSubscriptions.workspaceId, ctx.workspaceId));
  await record(ctx, {
    action: 'billing.seats_changed',
    resourceType: 'workspace',
    resourceId: ctx.workspaceId,
    riskLevel: 'medium',
    metadata: { from: row.seats, to: members },
  });
  return { seats: members, changed: true };
}

/* ── Webhooks ─────────────────────────────────────────────────────────────── */

const STATUSES: SubscriptionStatus[] = [
  'trialing', 'active', 'past_due', 'unpaid', 'canceled', 'incomplete', 'incomplete_expired', 'paused',
];

/**
 * Apply a verified Stripe event. Returns what happened, for the log.
 * Redeliveries of an event already applied are ignored.
 */
export async function handleStripeEvent(db: Database, event: StripeEvent): Promise<string> {
  const [seen] = await db.select({ id: billingEvents.id }).from(billingEvents).where(eq(billingEvents.id, event.id)).limit(1);
  if (seen) return 'duplicate';

  let outcome = 'ignored';
  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as StripeCheckoutSession;
      if (session.subscription) {
        const sub = await stripe<StripeSubscription>('GET', `/subscriptions/${encodeURIComponent(session.subscription)}`);
        outcome = await applySubscription(db, sub);
      }
      break;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      outcome = await applySubscription(db, event.data.object as StripeSubscription);
      break;
  }

  await db.insert(billingEvents).values({ id: event.id, type: event.type }).onConflictDoNothing();
  return outcome;
}

async function applySubscription(db: Database, sub: StripeSubscription): Promise<string> {
  // Matched by the customer Figbolt created for the workspace. Metadata is
  // only a cross-check: a subscription for a customer we do not know changes
  // nothing.
  const [row] = await db
    .select()
    .from(billingSubscriptions)
    .where(eq(billingSubscriptions.stripeCustomerId, sub.customer))
    .limit(1);
  if (!row) return 'unknown customer';
  if (sub.metadata?.['workspace_id'] && sub.metadata['workspace_id'] !== row.workspaceId) return 'workspace mismatch';

  // A stale event about an older subscription must not overwrite the current one.
  if (row.stripeSubscriptionId && row.stripeSubscriptionId !== sub.id && sub.status === 'canceled') return 'old subscription';

  const item = sub.items?.data?.[0];
  const mapped = planForPrice(item?.price?.id);
  const status = (STATUSES as string[]).includes(sub.status) ? (sub.status as SubscriptionStatus) : 'incomplete';
  const periodEnd = sub.current_period_end ?? item?.current_period_end;

  await db
    .update(billingSubscriptions)
    .set({
      stripeSubscriptionId: sub.id,
      stripeItemId: item?.id ?? row.stripeItemId,
      ...(mapped ? { plan: mapped.plan, interval: mapped.interval } : {}),
      status,
      seats: Math.max(1, item?.quantity ?? row.seats),
      currentPeriodEnd: periodEnd ? new Date(periodEnd * 1000) : null,
      cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
      updatedAt: new Date(),
    })
    .where(eq(billingSubscriptions.id, row.id));
  return `subscription ${status}`;
}

/* ── Prices for display ───────────────────────────────────────────────────── */

export type DisplayPrices = Record<BillingPlan, { month: number; year: number | null }>;

let priceCache: { at: number; value: DisplayPrices } | null = null;

/**
 * What each plan costs, read from the Stripe prices themselves so the page
 * always shows what Checkout will charge. Cached for an hour; falls back to
 * the plan list if Stripe cannot be asked.
 */
export async function displayPrices(): Promise<DisplayPrices> {
  const fallback: DisplayPrices = {
    solo: { month: PLANS.solo.monthly, year: PLANS.solo.yearly },
    team: { month: PLANS.team.monthly, year: PLANS.team.yearly },
  };
  if (!billingConfigured()) return fallback;
  if (priceCache && Date.now() - priceCache.at < 3_600_000) return priceCache.value;

  const read = async (id: string | null): Promise<number | null> => {
    if (!id) return null;
    const p = await stripe<{ unit_amount: number | null }>('GET', `/prices/${encodeURIComponent(id)}`).catch(() => null);
    return p?.unit_amount != null ? p.unit_amount / 100 : null;
  };
  const [sm, sy, tm, ty] = await Promise.all([
    read(priceId('solo', 'month')),
    read(priceId('solo', 'year')),
    read(priceId('team', 'month')),
    read(priceId('team', 'year')),
  ]);
  const value: DisplayPrices = {
    solo: { month: sm ?? fallback.solo.month, year: priceId('solo', 'year') ? (sy ?? fallback.solo.year) : null },
    team: { month: tm ?? fallback.team.month, year: priceId('team', 'year') ? (ty ?? fallback.team.year) : null },
  };
  // A failed lookup is retried after five minutes rather than on every page.
  const failed = [sm, tm].some((v) => v === null);
  priceCache = { at: failed ? Date.now() - 3_300_000 : Date.now(), value };
  return value;
}
