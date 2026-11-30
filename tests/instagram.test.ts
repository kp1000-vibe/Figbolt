import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, like } from 'drizzle-orm';
import { approvals, integrations, meetings, transcripts } from '@/db/schema';
import { createHarness, type Harness } from './harness';
import { InstagramApiError, InstagramClient, syncInstagramMessages } from '@/server/integrations/instagram';

/**
 * Instagram DMs as customer conversations.
 *
 * Pinned here: each thread's new messages become one conversation with a
 * transcript, the side of every line comes from Instagram (not guessed), a
 * thread filed under a customer keeps going to that customer, nothing is
 * imported twice, the token is only ever sent to Instagram, and the 60-day
 * token is extended before it lapses.
 */

type Route = (url: URL) => unknown;
function stubInstagram(routes: Record<string, Route>) {
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push(url.toString());
    expect(url.hostname).toBe('graph.instagram.com');
    // API calls carry the token in a header; only Meta's token endpoints take it in the query.
    if (/\/v\d+\.\d+\//.test(url.pathname)) {
      expect((init?.headers as Record<string, string>)?.authorization ?? '').toMatch(/^Bearer /);
    }
    const key = url.pathname.replace(/^\/(v\d+\.\d+\/)?/, '');
    const route = routes[key];
    if (!route) return new Response(JSON.stringify({ error: { message: 'not stubbed' } }), { status: 400 });
    const body = route(url);
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  });
  return seen;
}

const noWait = async () => {};
const ME = { id: 'app-scoped-1', user_id: '1789', username: 'northwind_studio', account_type: 'Business' };
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => h.cleanup());
afterEach(() => vi.unstubAllGlobals());

const dms = () =>
  h.db
    .select()
    .from(meetings)
    .where(and(eq(meetings.workspaceId, h.workspaceId), like(meetings.externalId, 'instagram:%')));

describe('syncing DMs', () => {
  let cursor: string;

  it('turns a thread into a conversation with a transcript, filed under the customer, with tasks to approve', async () => {
    stubInstagram({
      me: () => ME,
      'me/conversations': (url) => {
        expect(url.searchParams.get('platform')).toBe('instagram');
        return { data: [{ id: 'c1', updated_time: at(5) }] };
      },
      c1: () => ({
        messages: {
          data: [
            // Newest first, as Instagram returns them.
            { id: 'm3', created_time: at(5), from: { id: '1789', username: 'northwind_studio' }, message: 'Sure. I will send you the pricing by Friday.' },
            { id: 'm2', created_time: at(8), from: { id: '555', username: 'dana.designs' }, message: 'Could you send pricing for twenty seats? We want to start next month.' },
            { id: 'm1', created_time: at(10), from: { id: '555', username: 'dana.designs' }, message: "Hi! I'm Dana, I run operations at Acme Test." },
          ],
        },
      }),
    });

    const r = await syncInstagramMessages(h.ctxFor('owner'), new InstagramClient('tok', noWait), null);
    expect(r.created).toBe(1);
    cursor = r.cursor;

    const [dm] = await dms();
    expect(dm!.title).toBe('Instagram DMs with @dana.designs');
    expect(dm!.provider).toBe('instagram');
    expect(dm!.externalId).toBe('instagram:c1:m1');

    const [t] = await h.db.select().from(transcripts).where(eq(transcripts.meetingId, dm!.id));
    expect(t!.segments.map((s) => [s.speaker, s.isCustomer])).toEqual([
      ['@dana.designs', true],
      ['@dana.designs', true],
      ['Test Owner', false],
    ]);
    expect(t!.segments[0]!.text).toMatch(/^Hi! I'm Dana/);

    // "I'm Dana, I run operations at Acme Test" names a known customer.
    expect(dm!.accountId).toBe(h.accountId);
    const waiting = await h.db
      .select()
      .from(approvals)
      .where(and(eq(approvals.workspaceId, h.workspaceId), eq(approvals.status, 'pending')));
    expect(waiting.map((a) => a.tool)).toContain('create_task');
  });

  it('imports nothing twice', async () => {
    stubInstagram({
      me: () => ME,
      'me/conversations': () => ({ data: [{ id: 'c1', updated_time: at(5) }] }),
      c1: () => ({ messages: { data: [{ id: 'm1', created_time: at(10), from: { id: '555', username: 'dana.designs' }, message: 'Hi' }] } }),
    });
    const r = await syncInstagramMessages(h.ctxFor('owner'), new InstagramClient('tok', noWait), cursor);
    expect(r.created).toBe(0);
    expect(await dms()).toHaveLength(1);
  });

  it('files new messages in a filed thread under the same customer, without asking again', async () => {
    stubInstagram({
      me: () => ME,
      'me/conversations': () => ({ data: [{ id: 'c1', updated_time: at(1) }] }),
      c1: () => ({
        messages: {
          data: [
            // Instagram may list ids only; each is then fetched on its own.
            { id: 'm5', created_time: at(1) },
            { id: 'm4', created_time: at(2) },
            { id: 'm2', created_time: at(8) },
          ],
        },
      }),
      m5: () => ({ id: 'm5', created_time: at(1), from: { id: '555', username: 'dana.designs' }, message: 'Also, we need it live before March.' }),
      // Older than the 20 Instagram will return: reported as an error, skipped.
      m4: () => new Response(JSON.stringify({ error: { message: 'deleted' } }), { status: 400 }),
    });
    const r = await syncInstagramMessages(h.ctxFor('owner'), new InstagramClient('tok', noWait), cursor);
    expect(r.created).toBe(1);

    const second = (await dms()).find((m) => m.externalId === 'instagram:c1:m5')!;
    expect(second.accountId).toBe(h.accountId);
    const [t] = await h.db.select().from(transcripts).where(eq(transcripts.meetingId, second.id));
    expect(t!.segments.map((s) => s.text)).toEqual(['Also, we need it live before March.']);
  });

  it('leaves a thread with an unknown customer for a person to file', async () => {
    stubInstagram({
      me: () => ME,
      'me/conversations': () => ({ data: [{ id: 'c2', updated_time: at(1) }] }),
      c2: () => ({
        messages: { data: [{ id: 'x1', created_time: at(1), from: { id: '777', username: 'sam_bakes' }, message: 'Do you do catering events for 50 people?' }] },
      }),
    });
    await syncInstagramMessages(h.ctxFor('owner'), new InstagramClient('tok', noWait), null);
    const dm = (await dms()).find((m) => m.externalId === 'instagram:c2:x1')!;
    expect(dm.accountId).toBeNull();
    expect(dm.intelligence?.customer?.status).toBe('suggested');
  });

  it('keeps the token to Instagram, even if a paging link points elsewhere', async () => {
    stubInstagram({
      'me/conversations': () => ({ data: [{ id: 'c3', updated_time: at(1) }], paging: { next: 'https://evil.example/steal' } }),
    });
    await expect(new InstagramClient('tok', noWait).conversations()).rejects.toBeInstanceOf(InstagramApiError);
  });

  it('spaces its calls out to stay within Instagram’s rate limit', async () => {
    stubInstagram({ me: () => ME });
    const waits: number[] = [];
    const client = new InstagramClient('tok', async (ms) => {
      waits.push(ms);
    });
    await client.me();
    await client.me();
    expect(waits.length).toBe(1);
    expect(waits[0]).toBeGreaterThan(400);
  });
});

describe('the connection', () => {
  async function connect(expiresInDays: number, ageDays: number) {
    const { encryptSecret } = await import('@/lib/security/crypto');
    const ctx = h.ctxFor('owner');
    await h.db.delete(integrations).where(and(eq(integrations.workspaceId, h.workspaceId), eq(integrations.provider, 'instagram')));
    await h.db.insert(integrations).values({
      workspaceId: h.workspaceId,
      userId: ctx.userId,
      provider: 'instagram',
      status: 'connected',
      mode: 'live',
      accountLabel: '@northwind_studio',
      encryptedTokens: encryptSecret(JSON.stringify({ accessToken: 'old-token', refreshToken: null })),
      tokenExpiresAt: new Date(Date.now() + expiresInDays * 86_400_000),
      updatedAt: new Date(Date.now() - ageDays * 86_400_000),
    });
    return ctx;
  }

  it('extends the 60-day token when it has under ten days left', async () => {
    const ctx = await connect(5, 55);
    const seen = stubInstagram({
      refresh_access_token: (url) => {
        expect(url.searchParams.get('grant_type')).toBe('ig_refresh_token');
        return { access_token: 'new-token', token_type: 'bearer', expires_in: 5_184_000 };
      },
    });
    const { freshAccessToken } = await import('@/server/integrations/oauth');
    expect(await freshAccessToken(ctx, 'instagram', { userId: ctx.userId, strict: true })).toBe('new-token');
    expect(seen).toHaveLength(1);

    const [row] = await h.db.select().from(integrations).where(and(eq(integrations.workspaceId, h.workspaceId), eq(integrations.provider, 'instagram')));
    expect(row!.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 59 * 86_400_000);
  });

  it('leaves a fresh token alone, and asks for a new login once it has lapsed', async () => {
    const { freshAccessToken } = await import('@/server/integrations/oauth');
    let ctx = await connect(40, 20);
    const seen = stubInstagram({});
    expect(await freshAccessToken(ctx, 'instagram', { userId: ctx.userId, strict: true })).toBe('old-token');
    expect(seen).toHaveLength(0);

    ctx = await connect(-1, 61);
    expect(await freshAccessToken(ctx, 'instagram', { userId: ctx.userId, strict: true })).toBeNull();
    const [row] = await h.db.select().from(integrations).where(and(eq(integrations.workspaceId, h.workspaceId), eq(integrations.provider, 'instagram')));
    expect(row!.status).toBe('error');
    expect(row!.lastError).toMatch(/Log in again/);
  });

  it('syncs from the Integrations page through the person’s own connection', async () => {
    const ctx = await connect(40, 1);
    stubInstagram({
      me: () => ME,
      'me/conversations': () => ({ data: [{ id: 'c9', updated_time: at(1) }] }),
      c9: () => ({ messages: { data: [{ id: 'z1', created_time: at(1), from: { id: '888', username: 'lee.florist' }, message: 'Can we book a call about wedding season?' }] } }),
    });
    const { runSync } = await import('@/server/integrations/manage');
    const r = await runSync(ctx, 'instagram');
    expect(r.status).toBe('succeeded');
    expect(r.created).toBe(1);
    expect(r.detail).toMatch(/Instagram conversation/);
  });
});
