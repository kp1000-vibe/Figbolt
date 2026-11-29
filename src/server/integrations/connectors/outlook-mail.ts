import type { MailConnector, SyncCursor, SyncResult, SyncedEmail } from '../providers';
import { stripHtml } from './gmail';

/**
 * Outlook / Microsoft 365 mail, through Microsoft Graph.
 *
 * Read-only (`Mail.Read`). Two entry points, the same as Gmail:
 *
 *   pull     newest-first paging for sync. The cursor is either Graph's own
 *            `@odata.nextLink` (more pages now) or the time of the newest
 *            message seen (the next run asks for anything after it).
 *   search   Graph `$search`, for "find the emails about this customer".
 *
 * A `nextLink` is only ever followed when it points back at Graph: the cursor
 * is stored data, and a stored URL must not be able to send a bearer token
 * somewhere else.
 */

const GRAPH = 'https://graph.microsoft.com/v1.0';
const FIELDS =
  'id,internetMessageId,conversationId,subject,bodyPreview,body,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,hasAttachments,isDraft';

type GraphAddress = { emailAddress?: { name?: string; address?: string } };
export type GraphMessage = {
  id?: string;
  internetMessageId?: string;
  conversationId?: string;
  subject?: string;
  bodyPreview?: string;
  body?: { contentType?: string; content?: string };
  from?: GraphAddress;
  toRecipients?: GraphAddress[];
  ccRecipients?: GraphAddress[];
  receivedDateTime?: string;
  sentDateTime?: string;
  hasAttachments?: boolean;
  isDraft?: boolean;
};

export class OutlookMailConnector implements MailConnector {
  readonly provider = 'outlook_mail' as const;
  readonly mode = 'live' as const;

  constructor(
    private readonly accessToken: string,
    /** The connected mailbox, used to decide inbound vs outbound. */
    private readonly selfEmail: string,
  ) {}

  async pull(cursor: SyncCursor, limit: number): Promise<SyncResult<SyncedEmail>> {
    let url: URL;
    if (cursor?.startsWith('next:') && isGraphUrl(cursor.slice('next:'.length))) {
      url = new URL(cursor.slice('next:'.length));
    } else {
      url = new URL(`${GRAPH}/me/messages`);
      url.searchParams.set('$select', FIELDS);
      url.searchParams.set('$top', String(Math.min(limit, 50)));
      url.searchParams.set('$orderby', 'receivedDateTime desc');
      const since = cursor?.startsWith('since:') ? new Date(cursor.slice('since:'.length)) : null;
      if (since && Number.isFinite(since.getTime())) {
        url.searchParams.set('$filter', `receivedDateTime gt ${since.toISOString()}`);
      }
    }

    const json = await this.get(url);
    const items = (json.value ?? []).map((m) => toSyncedEmail(m, this.selfEmail)).filter((m): m is SyncedEmail => m !== null);

    if (json['@odata.nextLink'] && isGraphUrl(json['@odata.nextLink'])) {
      return { items, nextCursor: `next:${json['@odata.nextLink']}`, hasMore: true };
    }

    // Caught up. Remember the newest message so the next run is a delta.
    const newest = items.reduce<Date | null>((max, m) => (!max || m.sentAt > max ? m.sentAt : max), null);
    const previous = cursor?.startsWith('since:') ? cursor : null;
    return {
      items,
      nextCursor: newest ? `since:${newest.toISOString()}` : (previous ?? `since:${new Date().toISOString()}`),
      hasMore: false,
    };
  }

  async search(query: string, limit: number): Promise<SyncedEmail[]> {
    const url = new URL(`${GRAPH}/me/messages`);
    url.searchParams.set('$select', FIELDS);
    url.searchParams.set('$top', String(Math.min(limit, 25)));
    // Graph wants the whole expression in double quotes; none may appear inside.
    url.searchParams.set('$search', `"${query.replace(/["\\]/g, ' ')}"`);

    const json = await this.get(url);
    return (json.value ?? [])
      .map((m) => toSyncedEmail(m, this.selfEmail))
      .filter((m): m is SyncedEmail => m !== null)
      .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
  }

  private async get(url: URL): Promise<{ value?: GraphMessage[]; '@odata.nextLink'?: string }> {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${this.accessToken}`, prefer: 'outlook.body-content-type="text"' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Outlook mail request failed: ${res.status}`);
    return (await res.json()) as { value?: GraphMessage[]; '@odata.nextLink'?: string };
  }
}

function isGraphUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname === 'graph.microsoft.com';
  } catch {
    return false;
  }
}

/** Exported for tests. */
export function toSyncedEmail(message: GraphMessage, selfEmail: string): SyncedEmail | null {
  const from = message.from?.emailAddress?.address?.trim();
  if (!message.id || !from || message.isDraft) return null;

  const when = new Date(message.sentDateTime ?? message.receivedDateTime ?? '');
  if (!Number.isFinite(when.getTime())) return null;

  const raw = message.body?.content ?? message.bodyPreview ?? '';
  const bodyText = message.body?.contentType?.toLowerCase() === 'html' ? stripHtml(raw) : raw.trim();
  const addresses = (list: GraphAddress[] | undefined) =>
    (list ?? []).map((r) => r.emailAddress?.address?.trim() ?? '').filter((a) => a.includes('@'));

  return {
    externalId: message.id,
    messageId: message.internetMessageId ?? null,
    inReplyTo: null,
    threadExternalId: message.conversationId ?? null,
    direction: from.toLowerCase() === selfEmail.toLowerCase() ? 'outbound' : 'inbound',
    fromEmail: from,
    fromName: message.from?.emailAddress?.name?.trim() || null,
    toEmails: addresses(message.toRecipients),
    ccEmails: addresses(message.ccRecipients),
    subject: message.subject?.trim() || '(no subject)',
    bodyText,
    sentAt: when,
    hasAttachments: Boolean(message.hasAttachments),
  };
}
