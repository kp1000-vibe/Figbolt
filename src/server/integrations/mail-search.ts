import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import {
  accounts,
  approvals,
  contacts,
  emails,
  integrations,
  users,
  workspaceMembers,
  type SourceRef,
} from '@/db/schema';
import { env } from '@/lib/env';
import { ctxAssert, scope, ValidationError, type Ctx } from '../context';
import { record } from '../audit';
import { createApproval } from '../approvals';
import type { SyncedEmail } from './providers';

/**
 * "Find this customer's emails in my mailbox, and update the account."
 *
 * The search itself is read-only: it asks Gmail or Outlook for messages to and
 * from the account's people and stores nothing. What it finds becomes a short
 * list of proposed changes, each one a typed tool call waiting in the approval
 * queue:
 *
 *   log_emails       file the messages under the account
 *   create_contact   one per person at the customer who is not a contact yet
 *   add_note         a dated digest of the correspondence
 *
 * Rules enforced here rather than hoped for:
 *
 *   - **Your own mailbox only.** The token used is the acting user's, strictly.
 *     A teammate's connected mailbox is never searched on your behalf.
 *   - **Nothing is written without a person.** `createApproval` is the only
 *     exit; this module never calls a tool's `execute`.
 *   - **The query is built from CRM data**, never from message content, and a
 *     result is kept only if one of the account's own addresses is on it.
 *   - **Message text is data.** It is shown, stored and summarised, never
 *     followed.
 */

export type MailProvider = 'gmail' | 'outlook_mail';
export type Mailbox = { provider: MailProvider; label: string | null; mode: 'live' | 'demo' };

/** The slice of a connector this needs; a fake one is passed in tests. */
export type MailSearcher = { search(query: string, limit: number): Promise<SyncedEmail[]> };

const FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'hotmail.com', 'outlook.com',
  'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'live.com',
]);
const SAFE_ADDRESS = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const SAFE_DOMAIN = /^[a-z0-9.-]+\.[a-z]{2,}$/;
const SEARCH_LIMIT = 25;
const MAX_FILED = 10;
const MAX_NEW_CONTACTS = 5;
const MAX_BODY = 12_000;

/** The acting user's own connected mailbox, if they have one. */
export async function ownMailbox(ctx: Ctx): Promise<Mailbox | null> {
  if (!ctx.userId) return null;
  const [row] = await ctx.db
    .select({ provider: integrations.provider, label: integrations.accountLabel, mode: integrations.mode })
    .from(integrations)
    .where(
      and(
        scope(ctx, integrations),
        eq(integrations.userId, ctx.userId),
        inArray(integrations.provider, ['gmail', 'outlook_mail']),
        ne(integrations.status, 'disconnected'),
      ),
    )
    .orderBy(desc(integrations.updatedAt))
    .limit(1);
  return row ? { provider: row.provider as MailProvider, label: row.label, mode: row.mode } : null;
}

export type FindEmailsResult = {
  mailbox: Mailbox;
  /** Messages the mailbox returned that involve this customer. */
  found: number;
  /** Of those, already in Figbolt or already waiting for approval. */
  alreadyKnown: number;
  proposed: { approvalId: string; tool: string; title: string }[];
};

export async function findAccountEmails(
  ctx: Ctx,
  accountId: string,
  options: { keywords?: string; searcher?: MailSearcher; mailbox?: Mailbox } = {},
): Promise<FindEmailsResult> {
  ctxAssert(ctx, 'record:create');

  const [account] = await ctx.db
    .select({ id: accounts.id, name: accounts.name, domain: accounts.domain })
    .from(accounts)
    .where(and(scope(ctx, accounts), eq(accounts.id, accountId)))
    .limit(1);
  if (!account) throw new ValidationError('No such account.');

  const mailbox = options.mailbox ?? (await ownMailbox(ctx));
  if (!mailbox) {
    throw new ValidationError('Connect your Gmail or Outlook mailbox in Integrations first.');
  }

  const people = await ctx.db
    .select({ firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email })
    .from(contacts)
    .where(and(scope(ctx, contacts), eq(contacts.accountId, account.id)));

  const contactEmails = [
    ...new Set(people.map((p) => p.email?.toLowerCase().trim() ?? '').filter((e) => SAFE_ADDRESS.test(e))),
  ];
  const rawDomain = (account.domain ?? '').toLowerCase().trim().replace(/^www\./, '');
  const domain = SAFE_DOMAIN.test(rawDomain) && !FREE_MAIL.has(rawDomain) ? rawDomain : null;

  if (!domain && contactEmails.length === 0) {
    throw new ValidationError(
      `Add ${account.name}'s website domain, or a contact with an email address, so there is something to search for.`,
    );
  }

  const searcher = options.searcher ?? (await searcherFor(ctx, mailbox, { account, people, domain, contactEmails }));
  const query = buildMailQuery(mailbox.provider, { domain, emails: contactEmails, keywords: options.keywords });
  const results = await searcher.search(query, SEARCH_LIMIT);

  // Keep only messages that really involve this customer. The mailbox decides
  // what matches a search; this decides what is allowed onto the account.
  const involves = (address: string) => {
    const a = address.toLowerCase().trim();
    return contactEmails.includes(a) || (domain !== null && a.endsWith(`@${domain}`));
  };
  const relevant = results
    .filter((m) => [m.fromEmail, ...m.toEmails, ...m.ccEmails].some(involves))
    .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());

  // Not ones already filed, nor ones already waiting for a decision.
  const stored = relevant.length
    ? await ctx.db
        .select({ externalId: emails.externalId })
        .from(emails)
        .where(
          and(
            scope(ctx, emails),
            inArray(
              emails.externalId,
              relevant.map((m) => m.externalId),
            ),
          ),
        )
    : [];
  const pending = await ctx.db
    .select({ tool: approvals.tool, payload: approvals.payload })
    .from(approvals)
    .where(and(scope(ctx, approvals), eq(approvals.status, 'pending'), inArray(approvals.tool, ['log_emails', 'create_contact'])));

  const known = new Set<string>(stored.map((r) => r.externalId ?? ''));
  const pendingContactEmails = new Set<string>();
  for (const row of pending) {
    const payload = row.payload as { emails?: { externalId?: string }[]; email?: string };
    for (const e of payload.emails ?? []) if (e.externalId) known.add(e.externalId);
    if (row.tool === 'create_contact' && payload.email) pendingContactEmails.add(payload.email.toLowerCase());
  }

  const fresh = relevant.filter((m) => !known.has(m.externalId)).slice(0, MAX_FILED);

  const { ensureToolsLoaded } = await import('@/lib/agents/dispatch');
  const { getTool } = await import('@/lib/agents/registry');
  await ensureToolsLoaded();

  const sources: SourceRef[] = [{ type: 'account', id: account.id, label: account.name }];
  const box = mailbox.label ?? (mailbox.provider === 'gmail' ? 'Gmail' : 'Outlook');
  const proposed: FindEmailsResult['proposed'] = [];

  const propose = async (toolName: string, title: string, rationale: string, payload: Record<string, unknown>) => {
    const tool = getTool(toolName);
    const parsed = tool?.input.safeParse(payload);
    if (!tool || !parsed?.success || !tool.preview) return;
    const preview = await tool.preview({ ctx }, parsed.data);
    const approval = await createApproval(ctx, {
      tool: toolName,
      riskLevel: tool.risk,
      title,
      rationale,
      payload: parsed.data as Record<string, unknown>,
      preview,
      sources,
      expiresAfterHours: 24 * 7,
    });
    proposed.push({ approvalId: approval.id, tool: toolName, title });
  };

  if (fresh.length > 0) {
    await propose(
      'log_emails',
      `File ${fresh.length} email${fresh.length === 1 ? '' : 's'} under ${account.name}`,
      `Found in ${box}. Filing adds them to the timeline and reads them for commitments and signals.`,
      {
        accountId: account.id,
        provider: mailbox.provider,
        emails: fresh.map((m) => ({
          externalId: m.externalId,
          direction: m.direction,
          fromEmail: m.fromEmail,
          fromName: m.fromName,
          toEmails: m.toEmails,
          ccEmails: m.ccEmails,
          subject: m.subject.slice(0, 500),
          body: m.bodyText.slice(0, MAX_BODY),
          sentAt: m.sentAt.toISOString(),
          hasAttachments: m.hasAttachments,
        })),
      },
    );

    // People at the customer who wrote to you but are not contacts yet. Only
    // senders: a name in a From header is something they chose themselves.
    if (domain) {
      const team = await ctx.db
        .select({ email: users.email })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(eq(workspaceMembers.workspaceId, ctx.workspaceId));
      const skip = new Set([...contactEmails, ...team.map((t) => t.email.toLowerCase()), ...pendingContactEmails]);

      let added = 0;
      for (const m of fresh) {
        const email = m.fromEmail.toLowerCase().trim();
        if (added >= MAX_NEW_CONTACTS || skip.has(email) || !email.endsWith(`@${domain}`)) continue;
        if (/^(no-?reply|donotreply|notifications?|mailer-daemon|support|info|billing|hello|team)@/.test(email)) continue;
        skip.add(email);
        const { firstName, lastName } = nameOf(m.fromName, email);
        await propose(
          'create_contact',
          `Add ${[firstName, lastName].filter(Boolean).join(' ')} as a contact at ${account.name}`,
          `They wrote to you from ${email} (“${m.subject.slice(0, 80)}”) and are not in ${account.name}'s contacts.`,
          { firstName, lastName, email, accountId: account.id },
        );
        added++;
      }
    }

    await propose(
      'add_note',
      `Log a summary of the emails with ${account.name}`,
      'A dated digest of what was found, so the thread is readable from the account without opening each message.',
      { subjectType: 'account', subjectId: account.id, accountId: account.id, body: digest(account.name, box, fresh) },
    );
  }

  await record(ctx, {
    action: 'mail.searched',
    resourceType: 'account',
    resourceId: account.id,
    riskLevel: 'low',
    metadata: {
      provider: mailbox.provider,
      mode: mailbox.mode,
      returned: results.length,
      relevant: relevant.length,
      proposed: proposed.length,
    },
  });

  return { mailbox, found: relevant.length, alreadyKnown: relevant.length - fresh.length, proposed };
}

/* ── Query ────────────────────────────────────────────────────────────────── */

/**
 * The provider's own search syntax, from addresses that have already passed a
 * strict pattern. Extra words from the person are reduced to plain words, so
 * nothing they type can add an operator.
 */
export function buildMailQuery(
  provider: MailProvider,
  input: { domain: string | null; emails: string[]; keywords?: string },
): string {
  const targets = [...(input.domain ? [input.domain] : []), ...input.emails.filter((e) => !input.domain || !e.endsWith(`@${input.domain}`))].slice(0, 12);
  const words = (input.keywords ?? '')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !/^(or|and|not)$/i.test(w))
    .slice(0, 6);

  if (provider === 'gmail') {
    // {a b} is Gmail's OR group.
    const who = `{${targets.flatMap((t) => [`from:${t}`, `to:${t}`, `cc:${t}`]).join(' ')}}`;
    return [who, ...words].join(' ');
  }
  const who = targets.map((t) => `participants:${t}`).join(' OR ');
  return words.length ? `(${who}) AND ${words.join(' AND ')}` : who;
}

/* ── Connector ────────────────────────────────────────────────────────────── */

async function searcherFor(
  ctx: Ctx,
  mailbox: Mailbox,
  sample: Parameters<typeof demoSearcher>[0],
): Promise<MailSearcher> {
  if (mailbox.mode === 'demo') {
    // A demo connection has no token. Only ever stands in while the whole
    // deployment is in demo mode, so sample mail cannot reach a live workspace.
    if (env.INTEGRATION_MODE !== 'demo') {
      throw new ValidationError('That mailbox is a demo connection. Disconnect it and connect your real mailbox.');
    }
    return demoSearcher(sample);
  }

  const { freshAccessToken } = await import('./oauth');
  const token = await freshAccessToken(ctx, mailbox.provider, { userId: ctx.userId, strict: true });
  if (!token) throw new ValidationError('Your mailbox connection has expired. Reconnect it in Integrations.');

  if (mailbox.provider === 'gmail') {
    const { GmailConnector } = await import('./connectors/gmail');
    return new GmailConnector(token, mailbox.label ?? '');
  }
  const { OutlookMailConnector } = await import('./connectors/outlook-mail');
  return new OutlookMailConnector(token, mailbox.label ?? '');
}

/**
 * Sample correspondence for the demo workspace, so the flow can be tried
 * before a real mailbox is connected. Ids are stable, so a second search finds
 * nothing new, as a real one would.
 */
function demoSearcher(input: {
  account: { id: string; name: string };
  people: { firstName: string; lastName: string; email: string | null }[];
  domain: string | null;
  contactEmails: string[];
}): MailSearcher {
  return {
    async search() {
      const known = input.people.find((p) => p.email && SAFE_ADDRESS.test(p.email.toLowerCase()));
      const domain = input.domain ?? known?.email?.split('@')[1]?.toLowerCase() ?? null;
      if (!domain) return [];

      const me = 'you@example.com';
      const day = 86_400_000;
      const base = Date.now();
      const knownEmail = known?.email?.toLowerCase() ?? `hello@${domain}`;
      const knownName = known ? `${known.firstName} ${known.lastName}`.trim() : input.account.name;
      const mk = (n: number, m: Omit<SyncedEmail, 'externalId' | 'messageId' | 'inReplyTo' | 'threadExternalId' | 'ccEmails' | 'hasAttachments'>): SyncedEmail => ({
        externalId: `demo-mail-${input.account.id}-${n}`,
        messageId: null,
        inReplyTo: null,
        threadExternalId: `demo-thread-${input.account.id}`,
        ccEmails: [],
        hasAttachments: false,
        ...m,
      });

      return [
        mk(1, {
          direction: 'inbound',
          fromEmail: knownEmail,
          fromName: knownName,
          toEmails: [me],
          subject: 'Re: Next steps after our call',
          bodyText:
            `Thanks for the call yesterday. We would like to go ahead with a pilot for the operations team first. ` +
            `Could you send the revised proposal by Friday? I will loop in our finance lead, Priya Nair, who signs off on anything over budget.\n\n${knownName}`,
          sentAt: new Date(base - 2 * day),
        }),
        mk(2, {
          direction: 'outbound',
          fromEmail: me,
          fromName: 'You',
          toEmails: [knownEmail],
          subject: 'Re: Next steps after our call',
          bodyText:
            'Great to hear. I will send the revised proposal by Friday with the pilot scoped to the operations team, and include the onboarding plan.',
          sentAt: new Date(base - 2 * day + 3_600_000),
        }),
        mk(3, {
          direction: 'inbound',
          fromEmail: `priya.nair@${domain}`,
          fromName: 'Priya Nair',
          toEmails: [me],
          subject: 'Pilot pricing question',
          bodyText:
            'Hello, I look after finance here. Before we sign off, can you confirm whether the pilot is billed monthly and whether we can cancel after the first quarter? ' +
            'Our concern is being locked into an annual contract.\n\nPriya Nair\nHead of Finance',
          sentAt: new Date(base - day),
        }),
      ];
    },
  };
}

/* ── Helpers ──────────────────────────────────────────────────────────────── */

/** "Whitfield, Dana" and "dana.whitfield@" both become Dana Whitfield. */
export function nameOf(display: string | null, email: string): { firstName: string; lastName: string } {
  const cap = (w: string) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w);
  let name = (display ?? '').replace(/["'<>()]/g, ' ').replace(/\s+/g, ' ').trim();
  if (name.includes('@')) name = '';
  if (name.includes(',')) {
    const [last, first] = name.split(',').map((p) => p.trim());
    name = `${first ?? ''} ${last ?? ''}`.trim();
  }
  if (!name) {
    name = (email.split('@')[0] ?? '')
      .replace(/[._-]+/g, ' ')
      .replace(/\d+/g, '')
      .trim()
      .split(' ')
      .map(cap)
      .join(' ');
  }
  const parts = name.split(' ').filter(Boolean);
  return {
    firstName: (parts[0] ?? 'Unknown').slice(0, 80),
    lastName: parts.slice(1).join(' ').slice(0, 80),
  };
}

function digest(accountName: string, box: string, found: SyncedEmail[]): string {
  const lines = [...found]
    .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime())
    .map((m) => {
      const who = m.direction === 'inbound' ? (m.fromName ?? m.fromEmail) : 'Us';
      const gist = m.bodyText.replace(/\s+/g, ' ').trim().slice(0, 220);
      return `- ${m.sentAt.toISOString().slice(0, 10)}, ${who}: ${m.subject}. ${gist}`;
    });
  return [`Emails with ${accountName} (from ${box}):`, '', ...lines].join('\n').slice(0, 7_500);
}

/** Changes waiting for approval that concern one account. */
export async function pendingApprovalsForAccount(ctx: Ctx, accountId: string) {
  const rows = await ctx.db
    .select()
    .from(approvals)
    .where(and(scope(ctx, approvals), eq(approvals.status, 'pending')))
    .orderBy(desc(approvals.createdAt))
    .limit(200);

  const now = Date.now();
  return rows.filter((row) => {
    if (row.expiresAt && row.expiresAt.getTime() < now) return false;
    const p = row.payload as Record<string, unknown>;
    return (
      p['accountId'] === accountId ||
      (p['subjectType'] === 'account' && p['subjectId'] === accountId) ||
      (p['recordType'] === 'account' && p['recordId'] === accountId)
    );
  });
}
