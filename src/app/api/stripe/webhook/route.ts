import { NextResponse } from 'next/server';
import { getDb } from '@/db/client';
import { env } from '@/lib/env';
import { handleStripeEvent } from '@/server/billing';
import { verifyStripeSignature, type StripeEvent } from '@/server/billing/stripe';

/**
 * Stripe webhook. The only way a workspace becomes paid: each delivery must
 * carry a valid Stripe-Signature for STRIPE_WEBHOOK_SECRET, no more than five
 * minutes old, checked against the exact raw body before anything is parsed.
 */
export async function POST(request: Request) {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: 'Billing webhooks are not configured.' }, { status: 503 });

  const raw = await request.text();
  if (!verifyStripeSignature(secret, raw, request.headers.get('stripe-signature'))) {
    return NextResponse.json({ error: 'Invalid signature.' }, { status: 400 });
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(raw) as StripeEvent;
  } catch {
    return NextResponse.json({ error: 'Body must be JSON.' }, { status: 400 });
  }
  if (typeof event?.id !== 'string' || typeof event?.type !== 'string') {
    return NextResponse.json({ error: 'Not a Stripe event.' }, { status: 400 });
  }

  try {
    const outcome = await handleStripeEvent(await getDb(), event);
    return NextResponse.json({ received: true, outcome });
  } catch (err) {
    // A 500 makes Stripe retry, which is what we want for a transient failure.
    console.error(`[stripe] ${event.type} ${event.id} failed:`, (err as Error).message);
    return NextResponse.json({ error: 'Could not process the event.' }, { status: 500 });
  }
}
