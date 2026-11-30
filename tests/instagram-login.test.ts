import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * "Log in with Instagram": the customer's whole setup is one login.
 *
 * Instagram's login differs from Google's in three ways that matter: it takes
 * no PKCE parameters, the code buys a one-hour token that must be swapped for
 * a 60-day one at once, and the result may arrive wrapped in a `data` array.
 */

const ORIGINAL = { ...process.env };

beforeEach(() => {
  process.env['AUTH_SECRET'] = 'test-secret-for-state-signing-only';
  process.env['APP_URL'] = 'https://figbolt.com';
  process.env['INTEGRATION_MODE'] = 'live';
  process.env['INTEGRATION_TOKEN_KEY'] = Buffer.alloc(32, 7).toString('base64url');
  process.env['INSTAGRAM_APP_ID'] = 'ig-app-id';
  process.env['INSTAGRAM_APP_SECRET'] = 'ig-app-secret';
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL };
});

const CTX = { workspaceId: 'ws_1', userId: 'usr_1' } as never;

describe('Log in with Instagram', () => {
  it('sends the person to Instagram asking only to read their messages', async () => {
    const { buildAuthorizeUrl, oauthReady } = await import('@/server/integrations/oauth');
    expect(oauthReady('instagram')).toBe(true);

    const url = new URL(buildAuthorizeUrl(CTX, 'instagram').url);
    expect(url.origin + url.pathname).toBe('https://www.instagram.com/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('ig-app-id');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('redirect_uri')).toBe('https://figbolt.com/api/integrations/instagram/callback');
    expect(url.searchParams.get('scope')!.split(' ').sort()).toEqual([
      'instagram_business_basic',
      'instagram_business_manage_messages',
    ]);
    // Nothing that would let Figbolt post, publish or reply.
    expect(url.searchParams.get('scope')).not.toMatch(/publish|comments|content/);
    expect(url.searchParams.get('code_challenge')).toBeNull();
    expect(url.searchParams.get('state')).toBeTruthy();
  });

  it('swaps the code for a 60-day token and labels the connection with the handle', async () => {
    const calls: { url: string; body?: string }[] = [];
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
      if (url === 'https://api.instagram.com/oauth/access_token') {
        return Response.json({ data: [{ access_token: 'short-lived', user_id: '1789', permissions: 'instagram_business_basic,instagram_business_manage_messages' }] });
      }
      if (url.startsWith('https://graph.instagram.com/access_token')) {
        const u = new URL(url);
        expect(u.searchParams.get('grant_type')).toBe('ig_exchange_token');
        expect(u.searchParams.get('access_token')).toBe('short-lived');
        return Response.json({ access_token: 'long-lived', token_type: 'bearer', expires_in: 5_184_000 });
      }
      if (url.includes('graph.instagram.com/') && url.includes('/me')) {
        return Response.json({ username: 'northwind_studio' });
      }
      return new Response('not stubbed', { status: 500 });
    });

    const { exchangeCode } = await import('@/server/integrations/oauth');
    const tokens = await exchangeCode('instagram', 'the-code', 'unused-verifier');

    expect(tokens.accessToken).toBe('long-lived');
    expect(tokens.refreshToken).toBeNull();
    expect(tokens.accountLabel).toBe('@northwind_studio');
    expect(tokens.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 59 * 86_400_000);

    const exchange = new URLSearchParams(calls[0]!.body);
    expect(exchange.get('grant_type')).toBe('authorization_code');
    expect(exchange.get('client_secret')).toBe('ig-app-secret');
    expect(exchange.get('code_verifier')).toBeNull();
  });

  it('refuses the connection when the 60-day token cannot be had', async () => {
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      if (url === 'https://api.instagram.com/oauth/access_token') return Response.json({ access_token: 'short-lived' });
      return new Response('{}', { status: 400 });
    });
    const { exchangeCode } = await import('@/server/integrations/oauth');
    await expect(exchangeCode('instagram', 'the-code', 'v')).rejects.toThrow(/lasting token/);
  });

  it('is off until the Instagram app is configured', async () => {
    delete process.env['INSTAGRAM_APP_SECRET'];
    const { oauthReady } = await import('@/server/integrations/oauth');
    expect(oauthReady('instagram')).toBe(false);
  });
});
