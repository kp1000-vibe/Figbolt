import Link from 'next/link';
import { eq } from 'drizzle-orm';
import { requireCtx } from '@/server/context';
import { users } from '@/db/schema';
import { Card, CardBody, CardHeader, CardTitle, DetailRow } from '@/components/ui/primitives';
import { planAccountDeletion } from '@/server/account';
import { shortDate } from '@/lib/utils';
import { DeleteAccount } from './delete-account';

export const metadata = { title: 'Your account' };

export default async function AccountSettingsPage() {
  const ctx = await requireCtx();
  const [me] = await ctx.db
    .select({ name: users.name, email: users.email, createdAt: users.createdAt })
    .from(users)
    .where(eq(users.id, ctx.userId!))
    .limit(1);
  if (!me) return null;

  let plan: Awaited<ReturnType<typeof planAccountDeletion>> | null = null;
  let blocked: string | null = null;
  try {
    plan = await planAccountDeletion(ctx.db, ctx.userId!);
  } catch (err) {
    blocked = (err as Error).message;
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle>Your account</CardTitle>
        </CardHeader>
        <CardBody className="pt-0">
          <dl>
            <DetailRow label="Name">{me.name}</DetailRow>
            <DetailRow label="Email">{me.email}</DetailRow>
            <DetailRow label="Member since">{shortDate(me.createdAt)}</DetailRow>
          </dl>
          <p className="mt-3 text-2xs text-text-subtle">
            How your data is handled: <Link href="/privacy" className="text-accent-text hover:underline">privacy policy</Link> ·{' '}
            <Link href="/terms" className="text-accent-text hover:underline">terms</Link>
          </p>
        </CardBody>
      </Card>

      <Card className="border-danger/30">
        <CardHeader>
          <CardTitle>Delete your account</CardTitle>
        </CardHeader>
        <CardBody className="space-y-3 pt-0">
          {blocked ? (
            <p className="text-sm text-text-muted text-pretty">{blocked}</p>
          ) : (
            <>
              <ul className="ml-5 list-disc space-y-1 text-sm text-text-muted">
                <li>Your sign-in, profile and connected accounts are deleted straight away.</li>
                {plan!.deleted.map((w) => (
                  <li key={w.id}>
                    <strong className="font-medium text-text">{w.name}</strong> is deleted with everything in it, because you are its only member.
                    Any paid plan is cancelled.
                  </li>
                ))}
                {plan!.left.map((w) => (
                  <li key={w.id}>
                    <strong className="font-medium text-text">{w.name}</strong> stays with your teammates
                    {w.newOwner ? `; ${w.newOwner} becomes its owner` : ''}.
                  </li>
                ))}
              </ul>
              <p className="text-2xs text-text-subtle">This cannot be undone. Backups are cleared within 30 days.</p>
              <DeleteAccount email={me.email} />
            </>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
