import Link from 'next/link';
import { notFound } from 'next/navigation';
import { and, eq } from 'drizzle-orm';
import { accounts, emails } from '@/db/schema';
import { requireCtx, scope } from '@/server/context';
import { PageShell } from '@/components/layout/app-shell';
import { Badge, Card, CardBody } from '@/components/ui/primitives';
import { shortDate, timeOfDay } from '@/lib/utils';

export const metadata = { title: 'Email' };

/**
 * Where an email citation lands: the message itself, read-only.
 *
 * The body is customer-written text and is shown as plain text only. Scoped
 * to the workspace, so an id from elsewhere is simply not found.
 */
export default async function EmailCitationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireCtx();

  const [email] = await ctx.db
    .select({
      subject: emails.subject,
      direction: emails.direction,
      fromEmail: emails.fromEmail,
      fromName: emails.fromName,
      toEmails: emails.toEmails,
      ccEmails: emails.ccEmails,
      bodyText: emails.bodyText,
      sentAt: emails.sentAt,
      accountId: emails.accountId,
      accountName: accounts.name,
    })
    .from(emails)
    .leftJoin(accounts, eq(accounts.id, emails.accountId))
    .where(and(scope(ctx, emails), eq(emails.id, id)))
    .limit(1);
  if (!email) notFound();

  return (
    <PageShell>
      <nav className="mb-1.5 flex items-center gap-1.5 text-2xs text-text-subtle">
        <Link href="/inbox" className="hover:text-text">
          Inbox
        </Link>
        {email.accountId && (
          <>
            <span>/</span>
            <Link href={`/accounts/${email.accountId}`} className="hover:text-text">
              {email.accountName}
            </Link>
          </>
        )}
      </nav>

      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="text-xl font-semibold tracking-tight text-text text-balance">{email.subject || '(no subject)'}</h1>
        <Badge tone={email.direction === 'inbound' ? 'accent' : 'neutral'}>
          {email.direction === 'inbound' ? 'Received' : 'Sent'}
        </Badge>
      </div>

      <dl className="mt-3 space-y-1 text-xs text-text-muted">
        <div className="flex gap-2">
          <dt className="w-10 shrink-0 text-text-subtle">From</dt>
          <dd className="min-w-0 break-words">
            {email.fromName ? `${email.fromName} <${email.fromEmail}>` : email.fromEmail}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-10 shrink-0 text-text-subtle">To</dt>
          <dd className="min-w-0 break-words">{email.toEmails.join(', ') || 'Not recorded'}</dd>
        </div>
        {email.ccEmails.length > 0 && (
          <div className="flex gap-2">
            <dt className="w-10 shrink-0 text-text-subtle">Cc</dt>
            <dd className="min-w-0 break-words">{email.ccEmails.join(', ')}</dd>
          </div>
        )}
        <div className="flex gap-2">
          <dt className="w-10 shrink-0 text-text-subtle">Date</dt>
          <dd>
            {shortDate(email.sentAt)} · {timeOfDay(email.sentAt)}
          </dd>
        </div>
      </dl>

      <Card className="mt-5">
        <CardBody className="pt-4">
          <p className="text-sm leading-relaxed whitespace-pre-wrap break-words text-text">
            {email.bodyText || 'This email has no text body.'}
          </p>
        </CardBody>
      </Card>
    </PageShell>
  );
}
