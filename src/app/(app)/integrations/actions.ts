'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { ctxAssert, requireCtx, ValidationError } from '@/server/context';
import { AuthorizationError } from '@/lib/security/permissions';
import { connectIntegration, disconnectIntegration, runSync } from '@/server/integrations/manage';
import { INTEGRATION_PROVIDERS } from '@/db/schema';
import type { ActionResult } from '@/app/actions';

async function guard<T>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ValidationError || err instanceof AuthorizationError) {
      return { ok: false, error: err.message };
    }
    console.error('[integration-action] unhandled error:', err);
    return { ok: false, error: 'Something went wrong. The error has been logged.' };
  }
}

const providerSchema = z.enum(INTEGRATION_PROVIDERS);

export async function connectIntegrationAction(
  provider: string,
): Promise<ActionResult<{ redirectTo?: string }>> {
  return guard(async () => {
    const parsed = providerSchema.safeParse(provider);
    if (!parsed.success) return { ok: false, error: 'Unknown provider.' };

    // When the connector is genuinely configured, connecting means sending the
    // person to the provider's consent screen rather than writing a demo row.
    // The browser follows this; the token exchange happens in the callback.
    const { oauthReady } = await import('@/server/integrations/oauth');
    if (oauthReady(parsed.data)) {
      return {
        ok: true,
        message: `Redirecting to ${parsed.data} to authorise...`,
        data: { redirectTo: `/api/integrations/${parsed.data}/authorize` },
      };
    }

    const ctx = await requireCtx();
    await connectIntegration(ctx, parsed.data);
    revalidatePath('/integrations');
    return { ok: true, message: 'Connected in demo mode. Fixture data flows through the real pipeline.' };
  });
}

export async function disconnectIntegrationAction(provider: string): Promise<ActionResult> {
  return guard(async () => {
    const parsed = providerSchema.safeParse(provider);
    if (!parsed.success) return { ok: false, error: 'Unknown provider.' };

    const ctx = await requireCtx();
    await disconnectIntegration(ctx, parsed.data);
    revalidatePath('/integrations');
    return { ok: true, message: 'Disconnected and stored credentials cleared.' };
  });
}

export async function syncIntegrationAction(provider: string): Promise<ActionResult<{ detail: string }>> {
  return guard<{ detail: string }>(async () => {
    const parsed = providerSchema.safeParse(provider);
    if (!parsed.success) return { ok: false, error: 'Unknown provider.' };

    const ctx = await requireCtx();
    const result = await runSync(ctx, parsed.data, 'incremental');
    revalidatePath('/integrations');
    return { ok: true, data: { detail: result.detail }, message: result.detail };
  });
}

/* ── Pocket ───────────────────────────────────────────────────────────────── */

const pocketSchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(10, 'Paste your Pocket API key.')
    .max(300)
    .regex(/^pk_[A-Za-z0-9_\-.]+$/, 'A Pocket API key starts with pk_.'),
  webhookSecret: z.string().trim().max(300).optional(),
});

/**
 * Connect Pocket with the person's own Pocket API key. The key is checked
 * against Pocket before it is stored (encrypted, never sent to the browser
 * again), then the last 30 days of recordings start importing in the
 * background so the page answers straight away.
 */
export async function connectPocketAction(input: {
  apiKey: string;
  webhookSecret?: string;
}): Promise<ActionResult<{ ownerEmail: string | null }>> {
  return guard(async () => {
    const parsed = pocketSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Check the key.' };

    const ctx = await requireCtx();
    const { checkRateLimit } = await import('@/server/rate-limit');
    const limit = await checkRateLimit(`pocket-connect:${ctx.userId}`, 10, 3600);
    if (!limit.allowed) return { ok: false, error: 'Too many attempts. Try again in an hour.' };

    const { verifyPocketKey } = await import('@/server/meetings/devices/pocket-sync');
    const { PocketApiError } = await import('@/server/meetings/devices/pocket-api');
    let ownerEmail: string | null;
    try {
      ({ ownerEmail } = await verifyPocketKey(parsed.data.apiKey));
    } catch (err) {
      if (err instanceof PocketApiError) return { ok: false, error: err.message };
      throw err;
    }

    await connectIntegration(ctx, 'pocket', {
      accessToken: parsed.data.apiKey,
      accountLabel: ownerEmail ?? 'Pocket',
      ...(parsed.data.webhookSecret ? { webhookSecret: parsed.data.webhookSecret } : {}),
    });

    const { after } = await import('next/server');
    after(async () => {
      try {
        await runSync(ctx, 'pocket', 'initial');
      } catch (err) {
        console.error('[pocket] first import failed:', (err as Error).message);
      }
    });

    revalidatePath('/integrations');
    return {
      ok: true,
      data: { ownerEmail },
      message: 'Pocket connected. Your last 30 days of recordings are importing now; they appear under Meetings as they finish.',
    };
  });
}

/**
 * A webhook address for Pocket, so recordings arrive the moment Pocket has
 * transcribed them. Mints a dedicated workspace key limited to adding records,
 * shown once; revoking it in Settings → API keys cuts the webhook off alone.
 */
export async function createPocketWebhookLinkAction(): Promise<ActionResult<{ url: string }>> {
  return guard(async () => {
    const ctx = await requireCtx();
    // Minting a credential is an admin action, as it is in Settings.
    ctxAssert(ctx, 'workspace:manage');
    const { createApiKey } = await import('@/server/api/auth');
    const { env } = await import('@/lib/env');
    const key = await createApiKey(ctx, { name: 'Pocket webhook', role: 'member' });
    const url = `${env.APP_URL.replace(/\/$/, '')}/api/v1/devices/pocket?key=${encodeURIComponent(key.plaintext)}`;
    return { ok: true, data: { url }, message: 'Webhook link created. Copy it now; it is shown only once.' };
  });
}
