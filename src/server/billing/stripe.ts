import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '@/lib/env';
import type { BillingInterval, BillingPlan } from '@/db/schema';

/**
 * The few Stripe calls Figbolt makes, over Stripe's REST API.
 *
 * No SDK: the surface is four endpoints and a webhook signature, and every
 * request is form-encoded with the secret key as a bearer token. The key
 * lives only in the server environment.
 */

const API = 'https://api.stripe.com/v1';
const TIMEOUT_MS = 20_000;

export class StripeError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'StripeError';
  }
}

/** Flatten nested params into Stripe's `a[b][0][c]=v` form encoding. */
export function encodeForm(params: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        if (item !== null && typeof item === 'object') out.push(...encodeForm(item as Record<string, unknown>, `${name}[${i}]`));
        else out.push(`${encodeURIComponent(`${name}[${i}]`)}=${encodeURIComponent(String(item))}`);
      });
    } else if (typeof value === 'object') {
      out.push(...encodeForm(value as Record<string, unknown>, name));
    } else {
      out.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`);
    }
  }
  return out;
}

export async function stripe<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  params: Record<string, unknown> = {},
  options: { idempotencyKey?: string } = {},
): Promise<T> {
  const key = env.STRIPE_SECRET_KEY;
  if (!key) throw new StripeError('Billing is not configured.');

  const body = encodeForm(params).join('&');
  const url = method !== 'POST' && body ? `${API}${path}?${body}` : `${API}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...(options.idempotencyKey ? { 'idempotency-key': options.idempotencyKey } : {}),
      },
      ...(method === 'POST' ? { body } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    throw new StripeError('Stripe could not be reached. Try again in a minute.');
  }

  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } } & T;
  if (!res.ok) {
    // Stripe's messages are written for developers; log them, show a plain one.
    console.error(`[stripe] ${method} ${path} failed (${res.status}):`, json.error?.message);
    throw new StripeError(
      res.status === 401 ? 'Billing is misconfigured. Please contact support.' : 'Stripe could not complete that. Try again.',
      res.status,
    );
  }
  return json;
}

/* ── Prices ───────────────────────────────────────────────────────────────── */

export function priceId(plan: BillingPlan, interval: BillingInterval): string | null {
  const id =
    plan === 'solo'
      ? interval === 'year'
        ? env.STRIPE_PRICE_SOLO_YEARLY
        : env.STRIPE_PRICE_SOLO_MONTHLY
      : interval === 'year'
        ? env.STRIPE_PRICE_TEAM_YEARLY
        : env.STRIPE_PRICE_TEAM_MONTHLY;
  return id || null;
}

/** Which plan and interval a Stripe price is, or null for a price we did not set up. */
export function planForPrice(id: string | null | undefined): { plan: BillingPlan; interval: BillingInterval } | null {
  if (!id) return null;
  const table: [string | undefined, BillingPlan, BillingInterval][] = [
    [env.STRIPE_PRICE_SOLO_MONTHLY, 'solo', 'month'],
    [env.STRIPE_PRICE_SOLO_YEARLY, 'solo', 'year'],
    [env.STRIPE_PRICE_TEAM_MONTHLY, 'team', 'month'],
    [env.STRIPE_PRICE_TEAM_YEARLY, 'team', 'year'],
  ];
  const hit = table.find(([p]) => p && p === id);
  return hit ? { plan: hit[1], interval: hit[2] } : null;
}

/** Billing is on only when it can actually take a payment. */
export function billingConfigured(): boolean {
  return Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_PRICE_SOLO_MONTHLY && env.STRIPE_PRICE_TEAM_MONTHLY);
}

/* ── Webhook signatures ───────────────────────────────────────────────────── */

const TOLERANCE_S = 300;

/**
 * Check a `Stripe-Signature` header: `t=<unix>,v1=<hex hmac of "t.body">`,
 * possibly with several v1 values while a secret is being rolled.
 */
export function verifyStripeSignature(
  secret: string,
  rawBody: string,
  header: string | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!header) return false;
  const parts = header.split(',').map((p) => p.trim().split('=') as [string, string]);
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '');
  if (!Number.isFinite(t) || sigs.length === 0 || Math.abs(nowSeconds - t) > TOLERANCE_S) return false;

  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return sigs.some(
    (sig) => sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)),
  );
}

/* ── The objects we read ──────────────────────────────────────────────────── */

export type StripeSubscription = {
  id: string;
  customer: string;
  status: string;
  cancel_at_period_end?: boolean;
  current_period_end?: number;
  trial_end?: number | null;
  metadata?: Record<string, string>;
  items: {
    data: { id: string; quantity?: number; current_period_end?: number; price: { id: string } }[];
  };
};

export type StripeCheckoutSession = {
  id: string;
  url: string | null;
  customer: string | null;
  subscription: string | null;
  client_reference_id: string | null;
  metadata?: Record<string, string>;
};

export type StripeEvent = {
  id: string;
  type: string;
  data: { object: unknown };
};
