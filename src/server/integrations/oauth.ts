import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { integrations, type IntegrationProvider } from '@/db/schema';
import { env } from '@/lib/env';
import { appOrigin } from '@/lib/app-url';
import { decryptSecret, encryptSecret } from '@/lib/security/crypto';
import { scope, ValidationError, type Ctx } from '../context';
import { findProvider } from './providers';

/**
 * OAuth 2.0 authorization-code flow for the per-user connectors.
 *
 * This is the piece that lets Figbolt write to a rep's own calendar. Everything
 * else was already in place — the adapters, the encrypted token column, the
 * scheduling path — but there was no way to obtain a token, so
 * `connectIntegration` threw a message referring to "the OAuth flow" that did
 * not exist.
 *
 * Design decisions worth stating, because each one is a security property:
 *
 * **The token belongs to the user, not the workspace.** An event has to appear
 * on the organiser's calendar, and scoping the grant to one mailbox keeps the
 * blast radius of a leaked token to that person rather than the whole company.
 *
 * **State is signed, not stored.** The `state` parameter carries the workspace,
 * user, provider and an expiry, HMAC'd with AUTH_SECRET. A forged or replayed
 * callback fails signature or expiry checks. A nonce is *also* set in an
 * httpOnly cookie and compared on return, so a valid state stolen from one
 * browser cannot be redeemed in another.
 *
 * **PKCE on every flow.** We hold a client secret, so PKCE is not strictly
 * required, but it costs nothing and removes authorization-code interception
 * as a class of attack.
 *
 * **Refresh happens server-side, before use.** Google access tokens last about
 * an hour; a meeting scheduled in the afternoon would fail against a token
 * minted that morning. `freshAccessToken` refreshes on demand and re-encrypts.
 *
 * Tokens are never logged, never returned to the browser, and never leave the
 * server. The audit trail records that a connection happened, not its contents.
 */

/* ── Provider specs ───────────────────────────────────────────────────────── */

type OAuthSpec = {
  authorizeUrl: string;
  tokenUrl: string;
  /** Extra query params the provider needs on the authorize request. */
  authorizeParams?: Record<string, string>;
  clientId: () => string | undefined;
  clientSecret: () => string | undefined;
  /**
   * How the client authenticates at the token endpoint. Google and Microsoft
   * take the secret in the form body; Zoom wants HTTP Basic.
   */
  clientAuth?: 'body' | 'basic';
  /**
   * False when the provider takes its scopes from the app's own settings
   * rather than the authorize URL (Zoom), so the two cannot disagree.
   */
  sendScopes?: boolean;
  /** Reads the connected account's own identifier, for the UI label. */
  identify?: (accessToken: string) => Promise<string | null>;
  /** False when the provider does not take PKCE parameters (Instagram). */
  pkce?: boolean;
  /** Swap the token from the code exchange for a longer-lived one. */
  upgrade?: (accessToken: string, clientSecret: string) => Promise<{ accessToken: string; expiresIn: number | null }>;
  /**
   * For providers with no refresh token, where the access token itself is
   * extended (Instagram): how, and how long before expiry to do it.
   */
  extend?: { within: number; minAge: number; run: (accessToken: string) => Promise<{ accessToken: string; expiresIn: number | null }> };
};

const GOOGLE: OAuthSpec = {
  authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  authorizeParams: {
    // `offline` is what yields a refresh token at all; `consent` forces it to
    // be re-issued, because Google only sends one on the *first* grant and a
    // reconnect would otherwise leave us unable to refresh.
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
  },
  clientId: () => env.GOOGLE_OAUTH_CLIENT_ID,
  clientSecret: () => env.GOOGLE_OAUTH_CLIENT_SECRET,
  async identify(accessToken) {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { email?: string };
    return json.email ?? null;
  },
};

const MICROSOFT: OAuthSpec = {
  get authorizeUrl() {
    return `https://login.microsoftonline.com/${env.MICROSOFT_TENANT_ID || 'common'}/oauth2/v2.0/authorize`;
  },
  get tokenUrl() {
    return `https://login.microsoftonline.com/${env.MICROSOFT_TENANT_ID || 'common'}/oauth2/v2.0/token`;
  },
  clientId: () => env.MICROSOFT_OAUTH_CLIENT_ID,
  clientSecret: () => env.MICROSOFT_OAUTH_CLIENT_SECRET,
  async identify(accessToken) {
    const res = await fetch('https://graph.microsoft.com/v1.0/me', {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { mail?: string; userPrincipalName?: string };
    return json.mail ?? json.userPrincipalName ?? null;
  },
};

const ZOOM: OAuthSpec = {
  authorizeUrl: 'https://zoom.us/oauth/authorize',
  tokenUrl: 'https://zoom.us/oauth/token',
  clientAuth: 'basic',
  sendScopes: false,
  clientId: () => env.ZOOM_CLIENT_ID,
  clientSecret: () => env.ZOOM_CLIENT_SECRET,
  async identify(accessToken) {
    const res = await fetch('https://api.zoom.us/v2/users/me', {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { email?: string };
    return json.email ?? null;
  },
};

/**
 * Instagram: Business Login for Instagram, for professional (business or
 * creator) accounts. The person logs in with their Instagram account; no
 * Facebook Page is needed. Tokens last 60 days and are extended in place.
 */
const INSTAGRAM: OAuthSpec = {
  authorizeUrl: 'https://www.instagram.com/oauth/authorize',
  tokenUrl: 'https://api.instagram.com/oauth/access_token',
  clientId: () => env.INSTAGRAM_APP_ID,
  clientSecret: () => env.INSTAGRAM_APP_SECRET,
  pkce: false,
  async identify(accessToken) {
    const { instagramHandle } = await import('./instagram');
    return instagramHandle(accessToken);
  },
  async upgrade(accessToken, clientSecret) {
    const { instagramLongLivedToken } = await import('./instagram');
    return instagramLongLivedToken(accessToken, clientSecret);
  },
  extend: {
    // Extend once it has under ten days left; Meta requires it be a day old.
    within: 10 * 86_400_000,
    minAge: 86_400_000,
    async run(accessToken) {
      const { refreshInstagramToken } = await import('./instagram');
      return refreshInstagramToken(accessToken);
    },
  },
};

/**
 * The token request for a spec: credentials in the body, or as HTTP Basic.
 * Exported for tests; the secret never appears in a URL either way.
 */
export function tokenRequest(
  spec: Pick<OAuthSpec, 'clientAuth'>,
  clientId: string,
  clientSecret: string,
  params: Record<string, string>,
): { headers: Record<string, string>; body: string } {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (spec.clientAuth === 'basic') {
    headers.authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
    return { headers, body: new URLSearchParams(params).toString() };
  }
  return {
    headers,
    body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }).toString(),
  };
}

/** Which providers this flow supports. Anything absent stays demo-only. */
const OAUTH: Partial<Record<IntegrationProvider, OAuthSpec>> = {
  gmail: GOOGLE,
  google_calendar: GOOGLE,
  google_drive: GOOGLE,
  outlook_mail: MICROSOFT,
  outlook_calendar: MICROSOFT,
  onedrive: MICROSOFT,
  ms_teams: MICROSOFT,
  google_meet: GOOGLE,
  zoom: ZOOM,
  instagram: INSTAGRAM,
};

export function supportsOAuth(provider: IntegrationProvider): boolean {
  const spec = OAUTH[provider];
  if (!spec) return false;
  return Boolean(spec.clientId() && spec.clientSecret());
}

/** True when this provider can actually be connected for real right now. */
export function oauthReady(provider: IntegrationProvider): boolean {
  return env.INTEGRATION_MODE === 'live' && supportsOAuth(provider);
}

/* ── Redirect URI ─────────────────────────────────────────────────────────── */

/**
 * The redirect URI must match what is registered with the provider byte for
 * byte, so it is derived from one place rather than from the incoming request
 * — an attacker-controlled Host header must not be able to steer the callback.
 */
export function redirectUri(provider: IntegrationProvider): string {
  // appOrigin refuses to return localhost in production, because a loopback
  // redirect URI can never match what is registered with the provider.
  return `${appOrigin()}/api/integrations/${provider}/callback`;
}

/* ── Signed state ─────────────────────────────────────────────────────────── */

const STATE_TTL_MS = 10 * 60_000;
export const OAUTH_COOKIE = 'figbolt_oauth';

type StatePayload = {
  w: string; // workspace id
  u: string; // user id
  p: string; // provider
  n: string; // nonce, echoed in the cookie
  e: number; // expiry, epoch ms
};

function stateSecret(): string {
  const secret = env.AUTH_SECRET;
  if (!secret) {
    if (env.NODE_ENV === 'production') {
      throw new Error('AUTH_SECRET is required to sign OAuth state.');
    }
    return 'figbolt-dev-oauth-state';
  }
  return secret;
}

function sign(value: string): string {
  return createHmac('sha256', stateSecret()).update(value).digest('base64url');
}

export function encodeState(payload: StatePayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${sign(body)}`;
}

export function decodeState(state: string): StatePayload | null {
  const [body, mac] = state.split('.');
  if (!body || !mac) return null;

  const expected = sign(body);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let payload: StatePayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as StatePayload;
  } catch {
    return null;
  }

  if (typeof payload.e !== 'number' || payload.e < Date.now()) return null;
  if (!payload.w || !payload.u || !payload.p || !payload.n) return null;
  return payload;
}

/* ── PKCE ─────────────────────────────────────────────────────────────────── */

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/* ── Step 1: build the consent URL ────────────────────────────────────────── */

export type AuthorizeStart = {
  url: string;
  /** Opaque value to store in an httpOnly cookie and check on return. */
  cookieValue: string;
};

export function buildAuthorizeUrl(
  ctx: Ctx,
  provider: IntegrationProvider,
): AuthorizeStart {
  const spec = OAUTH[provider];
  const connector = findProvider(provider);
  if (!spec || !connector) throw new ValidationError(`${provider} does not support OAuth.`);

  const clientId = spec.clientId();
  if (!clientId || !spec.clientSecret()) {
    throw new ValidationError(
      `${connector.name} is missing its OAuth credentials. Set them and redeploy.`,
    );
  }
  if (!ctx.userId) throw new ValidationError('A signed-in user is required to connect.');

  const nonce = randomBytes(16).toString('base64url');
  const { verifier, challenge } = pkcePair();

  const state = encodeState({
    w: ctx.workspaceId,
    u: ctx.userId,
    p: provider,
    n: nonce,
    e: Date.now() + STATE_TTL_MS,
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(provider),
    response_type: 'code',
    ...(spec.sendScopes === false ? {} : { scope: connector.scopes.join(' ') }),
    state,
    ...(spec.pkce === false ? {} : { code_challenge: challenge, code_challenge_method: 'S256' }),
    ...(spec.authorizeParams ?? {}),
  });

  return {
    url: `${spec.authorizeUrl}?${params.toString()}`,
    // The verifier must survive the round trip but never reach the provider or
    // any page, so it rides in an httpOnly cookie alongside the nonce.
    cookieValue: `${nonce}.${verifier}`,
  };
}

/* ── Step 2: exchange the code ────────────────────────────────────────────── */

export type ExchangedTokens = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  accountLabel: string | null;
};

export async function exchangeCode(
  provider: IntegrationProvider,
  code: string,
  verifier: string,
): Promise<ExchangedTokens> {
  const spec = OAUTH[provider];
  if (!spec) throw new ValidationError(`${provider} does not support OAuth.`);

  const clientId = spec.clientId();
  const clientSecret = spec.clientSecret();
  if (!clientId || !clientSecret) throw new ValidationError('OAuth credentials are not set.');

  const res = await fetch(spec.tokenUrl, {
    method: 'POST',
    ...tokenRequest(spec, clientId, clientSecret, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(provider),
      ...(spec.pkce === false ? {} : { code_verifier: verifier }),
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    // The body can echo parameters, so only the status is surfaced.
    throw new ValidationError(`The provider rejected the authorization code (${res.status}).`);
  }

  type TokenBody = { access_token?: string; refresh_token?: string; expires_in?: number };
  const raw = (await res.json()) as TokenBody & { data?: TokenBody[] };
  // Instagram may wrap the result in a `data` array.
  const json: TokenBody = raw.access_token ? raw : (raw.data?.[0] ?? {});

  if (!json.access_token) throw new ValidationError('No access token in the provider response.');

  let accessToken = json.access_token;
  let expiresIn = json.expires_in ?? null;
  if (spec.upgrade) {
    const upgraded = await spec.upgrade(accessToken, clientSecret).catch(() => null);
    if (!upgraded) throw new ValidationError('The provider would not issue a lasting token. Try connecting again.');
    accessToken = upgraded.accessToken;
    expiresIn = upgraded.expiresIn;
  }

  const label = spec.identify ? await spec.identify(accessToken).catch(() => null) : null;

  return {
    accessToken,
    refreshToken: json.refresh_token ?? null,
    expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
    accountLabel: label,
  };
}

/* ── Step 3: keep it usable ───────────────────────────────────────────────── */

/** Refresh this far before actual expiry, so an in-flight call cannot straddle it. */
const REFRESH_SKEW_MS = 2 * 60_000;

/**
 * A usable access token for this workspace's connection, refreshing first if
 * it is expired or close to it.
 *
 * Returns null rather than throwing when there is no connection — an
 * unconnected calendar is an ordinary state, and the caller falls back to the
 * .ics path.
 *
 * Connections never cross workspaces: only this customer and their teammates
 * can use them. Within the workspace, `userId` picks whose: that person's own
 * connection is preferred, and with `strict` it is the only one allowed —
 * creating a Zoom meeting on a teammate's account would make them the host.
 * Without `userId`, the acting user's connection is still preferred.
 */
export async function freshAccessToken(
  ctx: Ctx,
  provider: IntegrationProvider,
  options: { userId?: string | null; strict?: boolean } = {},
): Promise<string | null> {
  const who = options.userId === undefined ? ctx.userId : options.userId;
  if (options.strict && !who) return null;

  const [row] = await ctx.db
    .select({
      id: integrations.id,
      encryptedTokens: integrations.encryptedTokens,
      tokenExpiresAt: integrations.tokenExpiresAt,
      status: integrations.status,
      updatedAt: integrations.updatedAt,
    })
    .from(integrations)
    .where(
      and(
        scope(ctx, integrations),
        eq(integrations.provider, provider),
        isNotNull(integrations.encryptedTokens),
        options.strict && who ? eq(integrations.userId, who) : undefined,
      ),
    )
    .orderBy(
      ...(who ? [sql`case when ${integrations.userId} = ${who} then 0 else 1 end`] : []),
      desc(integrations.updatedAt),
    )
    .limit(1);

  if (!row?.encryptedTokens) return null;

  let stored: { accessToken: string; refreshToken: string | null };
  try {
    stored = JSON.parse(decryptSecret(row.encryptedTokens));
  } catch {
    console.error(`[oauth] could not decrypt ${provider} tokens`);
    return null;
  }

  const expiresAt = row.tokenExpiresAt?.getTime() ?? null;

  // A provider that extends the access token itself rather than issuing a
  // refresh token: extend it well before it lapses, never after.
  const extend = OAUTH[provider]?.extend;
  if (extend) {
    if (expiresAt === null || expiresAt - extend.within > Date.now()) return stored.accessToken;
    if (expiresAt <= Date.now()) {
      await markError(ctx, row.id, 'The connection expired. Log in again to reconnect.');
      return null;
    }
    if (Date.now() - (row.updatedAt?.getTime() ?? 0) < extend.minAge) return stored.accessToken;
    try {
      const next = await extend.run(stored.accessToken);
      await ctx.db
        .update(integrations)
        .set({
          encryptedTokens: encryptSecret(JSON.stringify({ accessToken: next.accessToken, refreshToken: null })),
          tokenExpiresAt: next.expiresIn ? new Date(Date.now() + next.expiresIn * 1000) : null,
          status: 'connected',
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(integrations.id, row.id));
      return next.accessToken;
    } catch {
      // Still valid for now; try again next time rather than failing the call.
      return stored.accessToken;
    }
  }

  const stale = expiresAt !== null && expiresAt - REFRESH_SKEW_MS <= Date.now();
  if (!stale) return stored.accessToken;

  if (!stored.refreshToken) {
    await markError(ctx, row.id, 'The access token expired and no refresh token is stored. Reconnect.');
    return null;
  }

  const spec = OAUTH[provider];
  const clientId = spec?.clientId();
  const clientSecret = spec?.clientSecret();
  if (!spec || !clientId || !clientSecret) return null;

  try {
    const res = await fetch(spec.tokenUrl, {
      method: 'POST',
      ...tokenRequest(spec, clientId, clientSecret, {
        grant_type: 'refresh_token',
        refresh_token: stored.refreshToken,
      }),
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      await markError(ctx, row.id, `Token refresh failed (${res.status}). Reconnect the account.`);
      return null;
    }

    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) {
      await markError(ctx, row.id, 'Token refresh returned no access token.');
      return null;
    }

    await ctx.db
      .update(integrations)
      .set({
        encryptedTokens: encryptSecret(
          JSON.stringify({
            accessToken: json.access_token,
            // Providers may rotate the refresh token; keep the newest.
            refreshToken: json.refresh_token ?? stored.refreshToken,
          }),
        ),
        tokenExpiresAt: json.expires_in
          ? new Date(Date.now() + json.expires_in * 1000)
          : null,
        status: 'connected',
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(integrations.id, row.id));

    return json.access_token;
  } catch (err) {
    await markError(ctx, row.id, `Token refresh error: ${(err as Error).message.slice(0, 200)}`);
    return null;
  }
}

/** Marks the one connection that failed, not every teammate's. */
async function markError(ctx: Ctx, integrationId: string, message: string): Promise<void> {
  await ctx.db
    .update(integrations)
    .set({ status: 'error', lastError: message, updatedAt: new Date() })
    .where(and(scope(ctx, integrations), eq(integrations.id, integrationId)));
}
