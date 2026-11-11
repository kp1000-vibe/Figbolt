import { createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { billingSubscriptions, users, workspaceMembers, workspaces } from '@/db/schema';
import { createHarness, type Harness } from './harness';
import { AuthorizationError } from '@/lib/security/permissions';

// Billing switched on for this file only (env is read lazily, per test file).
vi.hoisted(() => {
  process.env['STRIPE_SECRET_KEY'] = 'sk_test_figbolt';
  process.env['STRIPE_WEBHOOK_SECRET'] = 'whsec_test';
  process.env['STRIPE_PRICE_SOLO_MONTHLY'] = 'price_solo_m';
  process.env['STRIPE_PRICE_SOLO_YEARLY'] = 'price_solo_y';
  process.env['STRIPE_PRICE_TEAM_MONTHLY'] = 'price_team_m';
  process.env['STRIPE_PRICE_TEAM_YEARLY'] = 'price_team_y';
});

import { deriveState, getBillingState, handleStripeEvent, startCheckout, subscriptionRow } from '@/server/billing';
import { encodeForm, verifyStripeSignature, type StripeSubscription } from '@/server/billing/stripe';

/**
 * Billing. The money rules: only an admin starts a checkout, Stripe's signed
 * webhook is the only thing that marks a workspace paid (matched by the
 * customer Figbolt created, never by what a browser says), a redelivered
 * event changes nothing, and a lapsed trial locks the app but not the data.
 */

type Call = { url: string; body: string; headers: Headers };

function stubStripe(responder: (url: string, body: string) => unknown) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = String(init?.body ?? '');
    calls.push({ url, body, headers: new Headers(init?.headers) });
    return new Response(JSON.stringify(responder(url, body)), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

const DAY = 86_400_000;

describe('Stripe plumbing', () => {
  it('form-encodes nested parameters the way Stripe expects', () => {
    const body = decodeURIComponent(
      encodeForm({ mode: 'subscription', line_items: [{ price: 'p_1', quantity: 3 }], metadata: { workspace_id: 'ws_1' }, skip: undefined }).join('&'),
    );
    expect(body).toBe('mode=subscription&line_items[0][price]=p_1&line_items[0][quantity]=3&metadata[workspace_id]=ws_1');
  });

  it('accepts only a fresh, correctly signed webhook', () => {
    const body = '{"id":"evt_1"}';
    const now = 1_800_000_000;
    const sign = (secret: string, t: number) => createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
    expect(verifyStripeSignature('whsec_test', body, `t=${now},v1=${sign('whsec_test', now)}`, now)).toBe(true);
    // Rolling secrets: any matching v1 is enough.
    expect(verifyStripeSignature('whsec_test', body, `t=${now},v1=deadbeef,v1=${sign('whsec_test', now)}`, now)).toBe(true);
    expect(verifyStripeSignature('whsec_test', body, `t=${now},v1=${sign('other', now)}`, now)).toBe(false);
    expect(verifyStripeSignature('whsec_test', body.replace('1', '2'), `t=${now},v1=${sign('whsec_test', now)}`, now)).toBe(false);
    expect(verifyStripeSignature('whsec_test', body, `t=${now},v1=${sign('whsec_test', now)}`, now + 600)).toBe(false);
    expect(verifyStripeSignature('whsec_test', body, null, now)).toBe(false);
  });
});

describe('what the app allows', () => {
  const base = {
    id: 'bill_1', workspaceId: 'ws', stripeCustomerId: null, stripeSubscriptionId: null, stripeItemId: null,
    plan: null, interval: null, status: 'trialing' as const, seats: 1, currentPeriodEnd: null,
    cancelAtPeriodEnd: false, createdAt: new Date(), updatedAt: new Date(),
  };
  const now = new Date('2026-11-10T00:00:00Z');

  it('is open during the trial and locked after it, unless paid', () => {
    expect(deriveState({ ...base, trialEndsAt: new Date(now.getTime() + 3 * DAY) }, 1, true, now)).toMatchObject({ status: 'trial', trialDaysLeft: 3, locked: false });
    expect(deriveState({ ...base, trialEndsAt: new Date(now.getTime() - DAY) }, 1, true, now)).toMatchObject({ status: 'expired', locked: true });
    const paid = { ...base, trialEndsAt: new Date(now.getTime() - DAY), stripeSubscriptionId: 'sub_1', status: 'active' as const };
    expect(deriveState(paid, 1, true, now)).toMatchObject({ status: 'active', locked: false });
    expect(deriveState({ ...paid, cancelAtPeriodEnd: true }, 1, true, now).status).toBe('canceling');
    // A failed payment warns; it does not lock.
    expect(deriveState({ ...paid, status: 'past_due' }, 1, true, now)).toMatchObject({ status: 'past_due', locked: false });
    expect(deriveState({ ...paid, status: 'canceled' }, 1, true, now)).toMatchObject({ status: 'expired', locked: true });
  });

  it('never locks anyone when billing is off', () => {
    expect(deriveState({ ...base, trialEndsAt: new Date(0) }, 1, false, now)).toMatchObject({ status: 'off', locked: false });
  });
});

describe('subscribing', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => h.cleanup());

  it('starts a 14-day trial the first time billing sees a workspace, with no card', async () => {
    const now = new Date('2026-11-10T00:00:00Z');
    const state = await getBillingState(h.ctxFor('owner'), now);
    expect(state).toMatchObject({ enabled: true, status: 'trial', trialDaysLeft: 14, locked: false, hasCustomer: false });
  });

  it('only an admin can start a checkout', async () => {
    const calls = stubStripe(() => ({ id: 'cs_x', url: 'https://checkout.stripe.com/c/cs_x' }));
    await expect(startCheckout(h.ctxFor('member'), { plan: 'solo', interval: 'month' })).rejects.toThrow(AuthorizationError);
    expect(calls).toHaveLength(0);
  });

  it('opens Checkout for the right price, keeping the rest of the trial', async () => {
    const now = new Date('2026-11-10T00:00:00Z');
    const calls = stubStripe((url) =>
      url.endsWith('/customers') ? { id: 'cus_A' } : { id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' },
    );
    const url = await startCheckout(h.ctxFor('owner'), { plan: 'solo', interval: 'year' }, now);
    expect(url).toBe('https://checkout.stripe.com/c/cs_1');

    const session = decodeURIComponent(calls.find((c) => c.url.endsWith('/checkout/sessions'))!.body);
    expect(session).toContain('customer=cus_A');
    expect(session).toContain('line_items[0][price]=price_solo_y');
    expect(session).toContain('line_items[0][quantity]=1');
    expect(session).toContain(`client_reference_id=${h.workspaceId}`);
    expect(session).toMatch(/subscription_data\[trial_end\]=\d+/);
    // The secret key goes in the header, never the body or URL.
    expect(calls.every((c) => !c.body.includes('sk_test') && !c.url.includes('sk_test'))).toBe(true);
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer sk_test_figbolt');
    // One Stripe customer per workspace, even if two admins click at once.
    expect(calls.find((c) => c.url.endsWith('/customers'))!.headers.get('idempotency-key')).toBe(`figbolt-customer-${h.workspaceId}`);
  });

  it('charges Team per person, and keeps Solo to one person', async () => {
    const [extra] = await h.db.insert(users).values({ email: `second-${Date.now()}@example.test`, name: 'Second Person' }).returning();
    await h.db.insert(workspaceMembers).values({ workspaceId: h.workspaceId, userId: extra!.id, role: 'member', status: 'active' });

    stubStripe(() => ({ id: 'cs_2', url: 'https://checkout.stripe.com/c/cs_2' }));
    await expect(startCheckout(h.ctxFor('owner'), { plan: 'solo', interval: 'month' })).rejects.toThrow(/Choose Team/);

    const calls = stubStripe(() => ({ id: 'cs_3', url: 'https://checkout.stripe.com/c/cs_3' }));
    await startCheckout(h.ctxFor('owner'), { plan: 'team', interval: 'month' });
    const session = decodeURIComponent(calls.find((c) => c.url.endsWith('/checkout/sessions'))!.body);
    expect(session).toContain('line_items[0][price]=price_team_m');
    expect(session).toContain('line_items[0][quantity]=2');
    // The customer already exists; no second one is made.
    expect(calls.some((c) => c.url.endsWith('/customers'))).toBe(false);
  });
});

describe('Stripe webhooks', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await subscriptionRow(h.db, h.workspaceId);
    await h.db.update(billingSubscriptions).set({ stripeCustomerId: 'cus_W' }).where(eq(billingSubscriptions.workspaceId, h.workspaceId));
  });
  afterAll(async () => h.cleanup());

  const sub = (over: Partial<StripeSubscription> = {}): StripeSubscription => ({
    id: 'sub_W',
    customer: 'cus_W',
    status: 'active',
    cancel_at_period_end: false,
    metadata: { workspace_id: h.workspaceId },
    items: { data: [{ id: 'si_W', quantity: 3, current_period_end: 1_900_000_000, price: { id: 'price_team_m' } }] },
    ...over,
  });
  const row = async () => (await h.db.select().from(billingSubscriptions).where(eq(billingSubscriptions.workspaceId, h.workspaceId)))[0]!;

  it('marks the workspace paid from a signed subscription event', async () => {
    const out = await handleStripeEvent(h.db, { id: 'evt_1', type: 'customer.subscription.created', data: { object: sub() } });
    expect(out).toBe('subscription active');
    expect(await row()).toMatchObject({ plan: 'team', interval: 'month', seats: 3, status: 'active', stripeSubscriptionId: 'sub_W', stripeItemId: 'si_W' });
    expect((await getBillingState(h.ctxFor('owner'))).status).toBe('active');
  });

  it('ignores a redelivered event', async () => {
    await h.db.update(billingSubscriptions).set({ seats: 9 }).where(eq(billingSubscriptions.workspaceId, h.workspaceId));
    expect(await handleStripeEvent(h.db, { id: 'evt_1', type: 'customer.subscription.created', data: { object: sub() } })).toBe('duplicate');
    expect((await row()).seats).toBe(9);
  });

  it('changes nothing for a customer it did not create, or another workspace', async () => {
    const before = await row();
    expect(await handleStripeEvent(h.db, { id: 'evt_2', type: 'customer.subscription.updated', data: { object: sub({ customer: 'cus_stranger', status: 'canceled' }) } })).toBe('unknown customer');
    expect(await handleStripeEvent(h.db, { id: 'evt_3', type: 'customer.subscription.updated', data: { object: sub({ status: 'canceled', metadata: { workspace_id: h.otherWorkspaceId } }) } })).toBe('workspace mismatch');
    expect((await row()).status).toBe(before.status);
  });

  it('locks the app after the subscription ends and the trial is long over', async () => {
    await handleStripeEvent(h.db, { id: 'evt_4', type: 'customer.subscription.deleted', data: { object: sub({ status: 'canceled' }) } });
    const later = new Date(Date.now() + 60 * DAY);
    expect(await getBillingState(h.ctxFor('owner'), later)).toMatchObject({ status: 'expired', locked: true });
  });

  it('never bills a demo workspace', async () => {
    await h.db.update(workspaces).set({ isDemo: true }).where(eq(workspaces.id, h.workspaceId));
    expect(await getBillingState(h.ctxFor('owner'), new Date(Date.now() + 60 * DAY))).toMatchObject({ enabled: false, locked: false });
  });
});

describe('the lock reaches beyond the screens', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => h.cleanup());

  it('stops API keys and device webhooks once the trial is over with no plan', async () => {
    const { createApiKey, authenticateRequest } = await import('@/server/api/auth');
    const { workspaceLocked } = await import('@/server/billing');
    const key = await createApiKey(h.ctxFor('owner'), { name: 'Pocket webhook', role: 'member' });
    const call = () => authenticateRequest(new Request('http://x/api/v1/accounts', { headers: { authorization: `Bearer ${key.plaintext}` } }));

    // In trial: works.
    expect('ctx' in (await call())).toBe(true);
    expect(await workspaceLocked(h.db, h.workspaceId)).toBe(false);

    // Trial over, no plan: refused with "payment required".
    await h.db.update(billingSubscriptions).set({ trialEndsAt: new Date(Date.now() - DAY) }).where(eq(billingSubscriptions.workspaceId, h.workspaceId));
    expect(await workspaceLocked(h.db, h.workspaceId)).toBe(true);
    const refused = await call();
    expect('failure' in refused && refused.failure.status).toBe(402);

    // Paid: works again.
    await h.db.update(billingSubscriptions).set({ stripeSubscriptionId: 'sub_ok', status: 'active' }).where(eq(billingSubscriptions.workspaceId, h.workspaceId));
    expect('ctx' in (await call())).toBe(true);
  });
});
