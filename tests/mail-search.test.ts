import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { approvals, contacts, crmEvents, emails, integrations, notes } from '@/db/schema';
import { createHarness, type Harness } from './harness';
import {
  buildMailQuery,
  findAccountEmails,
  nameOf,
  ownMailbox,
  pendingApprovalsForAccount,
  type Mailbox,
  type MailSearcher,
} from '@/server/integrations/mail-search';
import { decideApproval } from '@/server/approvals';
import { toSyncedEmail } from '@/server/integrations/connectors/outlook-mail';
import type { SyncedEmail } from '@/server/integrations/providers';
import { AuthorizationError } from '@/lib/security/permissions';

/**
 * Searching a mailbox for one customer.
 *
 * The search reads and stores nothing. What it finds is a list of proposed
 * changes; a person approves each one, and may edit it first. These tests pin
 * that nothing lands on the account before approval, that an edit can change
 * the content but not the target, and that mail unrelated to the customer
 * never gets onto their account.
 */

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
  await h.db.insert(contacts).values({
    workspaceId: h.workspaceId,
    accountId: h.accountId,
    firstName: 'Dana',
    lastName: 'Lee',
    email: 'dana@acme.test',
  });
});
afterAll(async () => h.cleanup());

const MAILBOX: Mailbox = { provider: 'gmail', label: 'me@ours.test', mode: 'live' };

function mail(n: number, over: Partial<SyncedEmail> = {}): SyncedEmail {
  return {
    externalId: `msg-${n}`,
    messageId: null,
    inReplyTo: null,
    threadExternalId: 't1',
    direction: 'inbound',
    fromEmail: 'dana@acme.test',
    fromName: 'Dana Lee',
    toEmails: ['me@ours.test'],
    ccEmails: [],
    subject: `Pilot plan ${n}`,
    bodyText: 'We would like to start the pilot next month. Could you send the proposal by Friday?',
    sentAt: new Date(Date.UTC(2026, 10, n)),
    hasAttachments: false,
    ...over,
  };
}

function searcher(items: SyncedEmail[]): MailSearcher & { queries: string[] } {
  const queries: string[] = [];
  return {
    queries,
    async search(query) {
      queries.push(query);
      return items;
    },
  };
}

const pendingOf = () =>
  h.db
    .select()
    .from(approvals)
    .where(and(eq(approvals.workspaceId, h.workspaceId), eq(approvals.status, 'pending')));

describe('finding a customer’s emails', () => {
  it('proposes filing them, adding the new person, and a summary: and applies none of it', async () => {
    const ctx = h.ctxFor('owner');
    const fake = searcher([
      mail(1),
      mail(2, { direction: 'outbound', fromEmail: 'me@ours.test', fromName: 'Me', toEmails: ['dana@acme.test'] }),
      mail(3, { fromEmail: 'priya.nair@acme.test', fromName: 'Nair, Priya', subject: 'Pricing question' }),
      // Returned by the mailbox, but nothing to do with this customer.
      mail(4, { fromEmail: 'someone@elsewhere.test', fromName: 'Someone Else', toEmails: ['me@ours.test'] }),
      // An automated sender at the customer's domain is not a person.
      mail(5, { fromEmail: 'noreply@acme.test', fromName: 'Acme Notifications' }),
    ]);

    const result = await findAccountEmails(ctx, h.accountId, { searcher: fake, mailbox: MAILBOX });

    expect(fake.queries[0]).toBe('{from:acme.test to:acme.test cc:acme.test}');
    expect(result.found).toBe(4);
    expect(result.proposed.map((p) => p.tool).sort()).toEqual(['add_note', 'create_contact', 'log_emails']);

    const queued = await pendingOf();
    const filing = queued.find((a) => a.tool === 'log_emails')!;
    const filed = (filing.payload as { emails: { externalId: string }[] }).emails.map((e) => e.externalId);
    expect(filed.sort()).toEqual(['msg-1', 'msg-2', 'msg-3', 'msg-5']);
    expect(filed).not.toContain('msg-4');

    const person = queued.find((a) => a.tool === 'create_contact')!;
    expect(person.payload).toMatchObject({ firstName: 'Priya', lastName: 'Nair', email: 'priya.nair@acme.test', accountId: h.accountId });

    // Nothing has touched the account yet.
    expect(await h.db.select().from(emails).where(eq(emails.workspaceId, h.workspaceId))).toHaveLength(0);
    expect(await h.db.select().from(notes).where(eq(notes.workspaceId, h.workspaceId))).toHaveLength(0);
    expect(await h.db.select().from(contacts).where(eq(contacts.workspaceId, h.workspaceId))).toHaveLength(1);

    expect((await pendingApprovalsForAccount(ctx, h.accountId)).length).toBe(3);
  });

  it('does not propose the same emails twice while they wait', async () => {
    const again = await findAccountEmails(h.ctxFor('owner'), h.accountId, {
      searcher: searcher([mail(1), mail(3, { fromEmail: 'priya.nair@acme.test' })]),
      mailbox: MAILBOX,
    });
    expect(again.found).toBe(2);
    expect(again.alreadyKnown).toBe(2);
    expect(again.proposed).toHaveLength(0);
  });

  it('files only the emails the approver kept, and only on the account proposed', async () => {
    const ctx = h.ctxFor('owner');
    const filing = (await pendingOf()).find((a) => a.tool === 'log_emails')!;
    const payload = filing.payload as { accountId: string; emails: { externalId: string }[] };

    // An edit may not move the change to another record…
    await expect(
      decideApproval(ctx, { approvalId: filing.id, decision: 'approve', editedPayload: { ...payload, accountId: h.otherAccountId } }),
    ).rejects.toThrow(/different record/);
    // …nor slip in a message that was never found.
    await expect(
      decideApproval(ctx, {
        approvalId: filing.id,
        decision: 'approve',
        editedPayload: { ...payload, emails: [{ ...payload.emails[0], subject: 'Rewritten' }] },
      }),
    ).rejects.toThrow(/Only emails that were found/);
    // A refused edit leaves the request open to try again.
    expect((await pendingOf()).some((a) => a.id === filing.id)).toBe(true);

    const kept = payload.emails.filter((e) => e.externalId !== 'msg-5');
    const outcome = await decideApproval(ctx, {
      approvalId: filing.id,
      decision: 'approve',
      editedPayload: { ...payload, emails: kept },
    });
    expect(outcome.executed).toBe(true);

    const stored = await h.db.select().from(emails).where(eq(emails.workspaceId, h.workspaceId));
    expect(stored.map((e) => e.externalId).sort()).toEqual(['msg-1', 'msg-2', 'msg-3']);
    expect(stored.every((e) => e.accountId === h.accountId && e.provider === 'gmail')).toBe(true);
    expect(stored.every((e) => e.processedAt !== null)).toBe(true);

    const timeline = await h.db.select({ type: crmEvents.type }).from(crmEvents).where(eq(crmEvents.accountId, h.accountId));
    expect(timeline.filter((e) => e.type === 'email_received')).toHaveLength(2);
    expect(timeline.filter((e) => e.type === 'email_sent')).toHaveLength(1);
  });

  it('saves a contact with the approver’s corrections', async () => {
    const ctx = h.ctxFor('owner');
    const person = (await pendingOf()).find((a) => a.tool === 'create_contact')!;

    // A typo is refused before the approval is used up.
    await expect(
      decideApproval(ctx, { approvalId: person.id, decision: 'approve', editedPayload: { ...person.payload, firstName: '' } }),
    ).rejects.toThrow(/cannot be saved/);

    const outcome = await decideApproval(ctx, {
      approvalId: person.id,
      decision: 'approve',
      editedPayload: { ...person.payload, title: 'Head of Finance' },
    });
    expect(outcome.executed).toBe(true);

    const [created] = await h.db.select().from(contacts).where(eq(contacts.email, 'priya.nair@acme.test'));
    expect(created).toMatchObject({ firstName: 'Priya', lastName: 'Nair', title: 'Head of Finance', accountId: h.accountId });
  });

  it('adds nothing when the summary is discarded', async () => {
    const ctx = h.ctxFor('owner');
    const note = (await pendingOf()).find((a) => a.tool === 'add_note')!;
    expect((note.payload as { body: string }).body).toContain('Dana Lee: Pilot plan 1');
    await decideApproval(ctx, { approvalId: note.id, decision: 'reject' });
    expect(await h.db.select().from(notes).where(eq(notes.workspaceId, h.workspaceId))).toHaveLength(0);
  });

  it('finds nothing new once they are filed', async () => {
    const again = await findAccountEmails(h.ctxFor('owner'), h.accountId, { searcher: searcher([mail(1), mail(2)]), mailbox: MAILBOX });
    expect(again.proposed).toHaveLength(0);
    expect(again.alreadyKnown).toBe(2);
  });
});

describe('who may search, and whose mailbox', () => {
  it('is refused without a connected mailbox', async () => {
    await expect(findAccountEmails(h.ctxFor('owner'), h.accountId, { searcher: searcher([]) })).rejects.toThrow(
      /Connect your Gmail or Outlook/,
    );
  });

  it('is refused for an account in another workspace, and for a read-only role', async () => {
    await expect(
      findAccountEmails(h.ctxFor('owner'), h.otherAccountId, { searcher: searcher([]), mailbox: MAILBOX }),
    ).rejects.toThrow(/No such account/);
    await expect(
      findAccountEmails(h.ctxFor('viewer'), h.accountId, { searcher: searcher([]), mailbox: MAILBOX }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('uses only the mailbox the person connected themselves', async () => {
    const owner = h.ctxFor('owner');
    const teammate = h.ctxFor('member');

    await h.db.insert(integrations).values({
      workspaceId: h.workspaceId,
      userId: owner.userId,
      provider: 'outlook_mail',
      status: 'connected',
      mode: 'live',
      accountLabel: 'owner@ours.test',
    });

    expect(await ownMailbox(owner)).toMatchObject({ provider: 'outlook_mail', label: 'owner@ours.test' });
    if (teammate.userId !== owner.userId) expect(await ownMailbox(teammate)).toBeNull();
  });
});

describe('the search sent to the mailbox', () => {
  it('is built from addresses, in each provider’s own syntax', () => {
    expect(buildMailQuery('gmail', { domain: 'acme.com', emails: ['dana@acme.com', 'sam@gmail.com'] })).toBe(
      '{from:acme.com to:acme.com cc:acme.com from:sam@gmail.com to:sam@gmail.com cc:sam@gmail.com}',
    );
    expect(buildMailQuery('outlook_mail', { domain: 'acme.com', emails: ['sam@gmail.com'] })).toBe(
      'participants:acme.com OR participants:sam@gmail.com',
    );
  });

  it('reduces what a person types to plain words, so it cannot add an operator', () => {
    const q = buildMailQuery('gmail', { domain: 'acme.com', emails: [], keywords: 'renewal} OR in:anywhere {from:boss@ours.test "x"' });
    expect(q).toBe('{from:acme.com to:acme.com cc:acme.com} renewal in anywhere from boss ours');
    expect(q.split('}').length).toBe(2);
    expect(q).not.toMatch(/[:"{]\S*@|in:|from:boss/);

    expect(buildMailQuery('outlook_mail', { domain: 'acme.com', emails: [], keywords: 'invoice) OR (overdue' })).toBe(
      '(participants:acme.com) AND invoice AND overdue',
    );
  });
});

describe('reading names and Outlook messages', () => {
  it('turns a display name or an address into a first and last name', () => {
    expect(nameOf('Nair, Priya', 'p@x.test')).toEqual({ firstName: 'Priya', lastName: 'Nair' });
    expect(nameOf(null, 'dana.whitfield2@acme.test')).toEqual({ firstName: 'Dana', lastName: 'Whitfield' });
    expect(nameOf('sam@acme.test', 'sam@acme.test')).toEqual({ firstName: 'Sam', lastName: '' });
  });

  it('maps a Graph message, strips HTML, and skips drafts', () => {
    const mapped = toSyncedEmail(
      {
        id: 'AAA',
        internetMessageId: '<m1@acme.test>',
        conversationId: 'c1',
        subject: 'Hello',
        body: { contentType: 'html', content: '<p>Hi <b>there</b></p><script>alert(1)</script>' },
        from: { emailAddress: { name: 'Dana Lee', address: 'dana@acme.test' } },
        toRecipients: [{ emailAddress: { address: 'Me@Ours.test' } }],
        sentDateTime: '2026-11-02T10:00:00Z',
        hasAttachments: true,
      },
      'me@ours.test',
    )!;
    expect(mapped).toMatchObject({
      externalId: 'AAA',
      direction: 'inbound',
      fromName: 'Dana Lee',
      toEmails: ['Me@Ours.test'],
      bodyText: 'Hi there',
      hasAttachments: true,
    });
    expect(toSyncedEmail({ id: 'B', from: { emailAddress: { address: 'ME@ours.test' } }, sentDateTime: '2026-11-02T10:00:00Z' }, 'me@ours.test')!.direction).toBe('outbound');
    expect(toSyncedEmail({ id: 'C', isDraft: true, from: { emailAddress: { address: 'a@b.test' } }, sentDateTime: '2026-11-02T10:00:00Z' }, 'x')).toBeNull();
  });
});
