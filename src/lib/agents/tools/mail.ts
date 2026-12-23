import { z } from 'zod';
import { and, eq, inArray } from 'drizzle-orm';
import { accounts, emails, type ApprovalPreview } from '@/db/schema';
import { scope, ValidationError } from '@/server/context';
import { record } from '@/server/audit';
import { defineTool, registerTool, type ToolResult } from '../registry';

/**
 * Filing emails found in a mailbox under an account.
 *
 * A mailbox search is read-only and stores nothing. Putting what it found into
 * the CRM is this tool, and it never runs on its own: the search queues it for
 * a person, who sees every message that would be filed and can drop any of
 * them first. Only then are the messages stored, placed on the account's
 * timeline and read by the memory engine.
 *
 * The message bodies are untrusted content. Here they are only ever data: the
 * tool stores them and hands them to extraction, which treats them as evidence.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MAX_EMAILS_PER_FILING = 10;
const MAX_BODY = 12_000;

const address = z.string().max(320).refine((v) => EMAIL_RE.test(v), 'Not an email address.');

export const foundEmailSchema = z.object({
  externalId: z.string().min(1).max(400),
  direction: z.enum(['inbound', 'outbound']),
  fromEmail: address,
  fromName: z.string().max(200).nullable().optional(),
  toEmails: z.array(address).max(50).default([]),
  ccEmails: z.array(address).max(50).default([]),
  subject: z.string().max(500),
  body: z.string().max(MAX_BODY),
  sentAt: z.string().refine((v) => Number.isFinite(new Date(v).getTime()), 'Not a date.'),
  hasAttachments: z.boolean().default(false),
});

export type FoundEmail = z.infer<typeof foundEmailSchema>;

registerTool(
  defineTool({
    name: 'log_emails',
    description:
      'File emails found in a connected mailbox under an account: they are stored, added to its timeline and read for commitments and signals.',
    input: z.object({
      accountId: z.string(),
      provider: z.enum(['gmail', 'outlook_mail']),
      emails: z.array(foundEmailSchema).min(1).max(MAX_EMAILS_PER_FILING),
    }),
    permission: 'record:create',
    risk: 'medium',
    readOnly: false,
    // Always a person's decision, whatever the workspace lets agents do alone.
    neverAutoRun: true,
    async preview({ ctx }, input): Promise<ApprovalPreview> {
      const account = await loadAccount(ctx, input.accountId);
      const n = input.emails.length;
      return {
        kind: 'text',
        body: [
          `File ${n} email${n === 1 ? '' : 's'} under ${account.name}:`,
          '',
          ...input.emails.map((e) =>
            [
              `${e.sentAt.slice(0, 10)} · ${e.direction === 'inbound' ? 'from' : 'to'} ${
                e.direction === 'inbound' ? (e.fromName ? `${e.fromName} <${e.fromEmail}>` : e.fromEmail) : e.toEmails.join(', ')
              }`,
              `  ${e.subject}`,
              `  ${e.body.replace(/\s+/g, ' ').trim().slice(0, 160)}`,
            ].join('\n'),
          ),
        ].join('\n'),
      };
    },
    async execute({ ctx }, input): Promise<ToolResult> {
      const account = await loadAccount(ctx, input.accountId);

      const already = await ctx.db
        .select({ externalId: emails.externalId })
        .from(emails)
        .where(
          and(
            scope(ctx, emails),
            inArray(
              emails.externalId,
              input.emails.map((e) => e.externalId),
            ),
          ),
        );
      const known = new Set(already.map((r) => r.externalId));

      const { ingestEmail } = await import('@/server/memory/ingest');
      let filed = 0;
      for (const item of input.emails) {
        if (known.has(item.externalId)) continue;
        known.add(item.externalId);

        const [row] = await ctx.db
          .insert(emails)
          .values({
            workspaceId: ctx.workspaceId,
            externalId: item.externalId,
            provider: input.provider,
            direction: item.direction,
            fromEmail: item.fromEmail,
            fromName: item.fromName ?? null,
            toEmails: item.toEmails,
            ccEmails: item.ccEmails,
            subject: item.subject,
            bodyText: item.body,
            bodySnippet: item.body.slice(0, 280),
            sentAt: new Date(item.sentAt),
            hasAttachments: item.hasAttachments,
            accountId: account.id,
            userId: ctx.userId,
          })
          .returning({ id: emails.id });
        if (!row) continue;
        filed++;

        // The stored message is the valuable thing; reading it is best-effort.
        try {
          await ingestEmail(ctx, { emailId: row.id });
          const { proposeEmailTasks } = await import('@/server/email/propose');
          await proposeEmailTasks(ctx, row.id);
          const { flagWaitingEmails } = await import('@/server/email/safety');
          await flagWaitingEmails(ctx, row.id);
        } catch (err) {
          console.error(`[log_emails] extraction failed for ${row.id}:`, (err as Error).message);
        }
      }

      if (filed > 0) {
        try {
          const { refreshAccountMemory } = await import('@/server/memory/summarize');
          const { scoreAccountHealth } = await import('@/server/intelligence/health');
          await refreshAccountMemory(ctx, account.id);
          await scoreAccountHealth(ctx, account.id);
        } catch (err) {
          console.error(`[log_emails] account refresh failed for ${account.id}:`, (err as Error).message);
        }
      }

      await record(ctx, {
        action: 'email.filed_from_mailbox',
        resourceType: 'account',
        resourceId: account.id,
        riskLevel: 'medium',
        metadata: { provider: input.provider, filed, skipped: input.emails.length - filed },
      });

      const skipped = input.emails.length - filed;
      return {
        summary:
          `Filed ${filed} email${filed === 1 ? '' : 's'} under ${account.name}.` +
          (skipped > 0 ? ` ${skipped} already there.` : ''),
        data: { filed, skipped, accountId: account.id },
      };
    },
  }),
);

async function loadAccount(ctx: import('@/server/context').Ctx, accountId: string) {
  const [account] = await ctx.db
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(and(scope(ctx, accounts), eq(accounts.id, accountId)))
    .limit(1);
  if (!account) throw new ValidationError('That account no longer exists.');
  return account;
}
