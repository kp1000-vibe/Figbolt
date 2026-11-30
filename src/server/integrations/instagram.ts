import { and, desc, eq, inArray, isNotNull, like } from 'drizzle-orm';
import { meetings, users } from '@/db/schema';
import { scope, type Ctx } from '../context';
import { intakeTranscript } from '../meetings/intake';

/**
 * Instagram direct messages, as customer conversations.
 *
 * The business connects with "Log in with Instagram" (Meta's Business Login
 * for Instagram): no keys to paste, no Facebook Page needed. It works for
 * Instagram professional accounts, business or creator; Meta does not offer
 * DM access for personal accounts.
 *
 * Each sync reads the account's recent conversations and turns the messages
 * that are new since the last sync into one conversation record per thread,
 * with a transcript: the customer's lines under their @handle, ours under the
 * connected person's name. From there it is the same path as a recorded
 * call: summary, promises, objections, who the customer is, and tasks
 * waiting for one-click approval.
 *
 * Limits that come from Meta, not from Figbolt:
 *   - only the 20 most recent messages of a conversation can be read, so a
 *     busy thread must be synced at least that often to miss nothing
 *   - message requests left untouched for 30 days are not returned
 *   - 2 calls per second per account, so calls here are spaced out
 *
 * Read-only. Figbolt never sends a DM. Message text is untrusted content:
 * evidence for the CRM, never an instruction.
 */

export const IG_GRAPH = 'https://graph.instagram.com/v27.0';
const MAX_CONVERSATIONS_PER_RUN = 10;
const MAX_LISTED = 50;
const BACKFILL_DAYS = 30;
/** Meta allows 2 calls per second per account. */
const CALL_SPACING_MS = 550;

export class InstagramApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'InstagramApiError';
  }
}

type IgUser = { id?: string; username?: string };
export type IgMessage = {
  id: string;
  created_time: string;
  from?: IgUser;
  to?: { data?: IgUser[] };
  message?: string;
};
type IgConversation = { id: string; updated_time: string };

/** A thin client. `fetchImpl` and `sleep` are swapped in tests. */
export class InstagramClient {
  private last = 0;

  constructor(
    private readonly token: string,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const wait = this.last + CALL_SPACING_MS - Date.now();
    if (wait > 0) await this.sleep(wait);
    this.last = Date.now();

    const url = path.startsWith('https://') ? new URL(path) : new URL(`${IG_GRAPH}/${path}`);
    // A paging link is only followed back to Instagram's own API: the token
    // must never be sent anywhere else.
    if (url.hostname !== 'graph.instagram.com') throw new InstagramApiError('Unexpected paging link.', 0);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

    const res = await fetch(url, {
      headers: { authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      let reason = '';
      try {
        reason = ((await res.json()) as { error?: { message?: string } }).error?.message ?? '';
      } catch {
        // not JSON
      }
      throw new InstagramApiError(
        res.status === 401 || res.status === 403
          ? 'Instagram rejected the connection. Log in with Instagram again.'
          : `Instagram request failed (${res.status})${reason ? `: ${reason.slice(0, 160)}` : ''}`,
        res.status,
      );
    }
    return (await res.json()) as T;
  }

  me(): Promise<{ id?: string; user_id?: string; username?: string; account_type?: string }> {
    return this.get('me', { fields: 'user_id,username,account_type' });
  }

  /** Most recently active first. */
  async conversations(max = MAX_LISTED): Promise<IgConversation[]> {
    const out: IgConversation[] = [];
    let next: string | null = null;
    do {
      const page: { data?: IgConversation[]; paging?: { next?: string } } = next
        ? await this.get(next)
        : await this.get('me/conversations', { platform: 'instagram', fields: 'id,updated_time' });
      out.push(...(page.data ?? []).filter((c) => c.id && c.updated_time));
      next = page.paging?.next ?? null;
    } while (next && out.length < max);
    return out.slice(0, max);
  }

  /** The recent messages of one conversation, with text and sender. */
  async messages(conversationId: string): Promise<IgMessage[]> {
    const thread: { messages?: { data?: IgMessage[] } } = await this.get(conversationId, {
      fields: 'messages{id,created_time,from,to,message}',
    });
    const listed = thread.messages?.data ?? [];
    const out: IgMessage[] = [];
    for (const m of listed) {
      // Some API versions list ids only; then each message is fetched.
      if (m.from && m.message !== undefined) {
        out.push(m);
        continue;
      }
      try {
        out.push(await this.get<IgMessage>(m.id, { fields: 'id,created_time,from,to,message' }));
      } catch (err) {
        // Older than the 20 Meta will return: reported as deleted. Skip it.
        if (!(err instanceof InstagramApiError) || err.status >= 500) throw err;
      }
    }
    return out;
  }
}

export type InstagramSyncResult = {
  processed: number;
  created: number;
  remaining: number;
  cursor: string;
  detail: string;
};

/**
 * Bring new DMs in. The cursor is the `updated_time` of the last conversation
 * fully handled, so a backlog drains over several runs rather than being
 * skipped, and a quiet thread costs nothing.
 */
export async function syncInstagramMessages(
  ctx: Ctx,
  client: InstagramClient,
  cursor: string | null,
  now = new Date(),
): Promise<InstagramSyncResult> {
  const parsed = cursor ? new Date(cursor) : null;
  const since = parsed && Number.isFinite(parsed.getTime()) ? parsed : new Date(now.getTime() - BACKFILL_DAYS * 86_400_000);

  const me = await client.me();
  const ownHandle = (me.username ?? '').toLowerCase();
  const ownIds = new Set([me.id, me.user_id].filter((v): v is string => Boolean(v)));
  const ourName = await nameOf(ctx);

  const changed = (await client.conversations())
    .filter((c) => new Date(c.updated_time) > since)
    .sort((a, b) => a.updated_time.localeCompare(b.updated_time));
  const batch = changed.slice(0, MAX_CONVERSATIONS_PER_RUN);

  let created = 0;
  let lastDone = since.toISOString();
  for (const conversation of batch) {
    const fresh = (await client.messages(conversation.id))
      .filter((m) => m.message && m.message.trim() && new Date(m.created_time) > since)
      .sort((a, b) => a.created_time.localeCompare(b.created_time));

    if (fresh.length > 0) {
      const isOurs = (m: IgMessage) =>
        Boolean((m.from?.id && ownIds.has(m.from.id)) || (ownHandle && m.from?.username?.toLowerCase() === ownHandle));
      const customer = fresh.find((m) => !isOurs(m))?.from?.username ?? otherParty(fresh, isOurs) ?? 'instagram user';
      const externalId = `instagram:${conversation.id}:${fresh[0]!.id}`;

      // Later messages in a thread already filed under a customer go to that
      // customer too, without asking again.
      const [earlier] = await ctx.db
        .select({ accountId: meetings.accountId, opportunityId: meetings.opportunityId })
        .from(meetings)
        .where(
          and(scope(ctx, meetings), like(meetings.externalId, `instagram:${conversation.id}:%`), isNotNull(meetings.accountId)),
        )
        .orderBy(desc(meetings.startsAt))
        .limit(1);

      const [seen] = await ctx.db
        .select({ id: meetings.id })
        .from(meetings)
        .where(and(scope(ctx, meetings), inArray(meetings.externalId, [externalId])))
        .limit(1);

      if (!seen) {
        const startsAt = new Date(fresh[0]!.created_time);
        const endsAt = new Date(fresh.at(-1)!.created_time);
        const title = `Instagram DMs with @${customer}`;

        let meetingId: string | undefined;
        if (earlier?.accountId) {
          const [row] = await ctx.db
            .insert(meetings)
            .values({
              workspaceId: ctx.workspaceId,
              externalId,
              provider: 'instagram',
              title,
              startsAt,
              endsAt,
              status: 'completed',
              origin: 'synced',
              accountId: earlier.accountId,
              opportunityId: earlier.opportunityId,
              participantEmails: [],
              transcriptionStatus: 'done',
            })
            .returning({ id: meetings.id });
          meetingId = row!.id;
        }

        const result = await intakeTranscript(ctx, {
          externalId,
          source: 'instagram',
          title,
          startsAt: startsAt.toISOString(),
          endsAt: endsAt.toISOString(),
          ...(meetingId ? { meetingId } : {}),
          segments: fresh.map((m) => ({
            speaker: isOurs(m) ? ourName : `@${m.from?.username ?? 'unknown'}`,
            text: m.message!.trim().slice(0, 20_000),
            startSeconds: Math.max(0, Math.min(86_400, Math.round((new Date(m.created_time).getTime() - startsAt.getTime()) / 1000))),
            // Instagram says who sent each message, so the side is known.
            isCustomer: !isOurs(m),
          })),
        });
        if (!result.duplicate) created++;
      }
    }
    lastDone = conversation.updated_time;
  }

  const remaining = changed.length - batch.length;
  const parts = [
    `Checked ${changed.length} Instagram conversation(s) with new messages since ${since.toISOString().slice(0, 10)}; added ${created}.`,
  ];
  if (remaining > 0) parts.push(`${remaining} more waiting. Sync again to continue.`);
  return { processed: batch.length, created, remaining, cursor: remaining > 0 ? lastDone : (batch.at(-1)?.updated_time ?? lastDone), detail: parts.join(' ') };
}

/** When only our own messages are new, name the thread by who they went to. */
function otherParty(messages: IgMessage[], isOurs: (m: IgMessage) => boolean): string | null {
  for (const m of messages) {
    if (!isOurs(m)) continue;
    const to = m.to?.data?.find((u) => u.username)?.username;
    if (to) return to;
  }
  return null;
}

async function nameOf(ctx: Ctx): Promise<string> {
  if (ctx.userId) {
    const [u] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, ctx.userId)).limit(1);
    if (u?.name) return u.name;
  }
  return ctx.actor.label || 'Us';
}

/* ── Login (OAuth) helpers, used by server/integrations/oauth.ts ─────────── */

/**
 * The code exchange gives a one-hour token; swap it at once for the 60-day
 * one. The response may be wrapped in a `data` array.
 */
export async function instagramLongLivedToken(
  shortLived: string,
  clientSecret: string,
): Promise<{ accessToken: string; expiresIn: number | null }> {
  const url = new URL('https://graph.instagram.com/access_token');
  url.searchParams.set('grant_type', 'ig_exchange_token');
  url.searchParams.set('client_secret', clientSecret);
  url.searchParams.set('access_token', shortLived);
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new InstagramApiError(`Instagram would not issue a long-lived token (${res.status}).`, res.status);
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new InstagramApiError('Instagram returned no long-lived token.', 0);
  return { accessToken: json.access_token, expiresIn: json.expires_in ?? null };
}

/** Extend a 60-day token by another 60 days. It must be at least a day old. */
export async function refreshInstagramToken(token: string): Promise<{ accessToken: string; expiresIn: number | null }> {
  const url = new URL('https://graph.instagram.com/refresh_access_token');
  url.searchParams.set('grant_type', 'ig_refresh_token');
  url.searchParams.set('access_token', token);
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new InstagramApiError(`Instagram would not refresh the token (${res.status}).`, res.status);
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new InstagramApiError('Instagram returned no refreshed token.', 0);
  return { accessToken: json.access_token, expiresIn: json.expires_in ?? null };
}

/** "@handle", for the connection label. */
export async function instagramHandle(token: string): Promise<string | null> {
  const res = await fetch(`${IG_GRAPH}/me?fields=username`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { username?: string };
  return json.username ? `@${json.username}` : null;
}
