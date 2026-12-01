import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage, Section } from '@/components/marketing/legal-page';
import { LEGAL } from '@/lib/legal';

/**
 * How to delete a Figbolt account, reachable without the app. App stores
 * require a public page like this for any app where people create accounts.
 */

const TITLE = 'Delete your Figbolt account';
const DESCRIPTION = 'How to delete your Figbolt account and its data, what is deleted, and how long it takes.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  robots: { index: true, follow: true },
  alternates: { canonical: '/delete-account' },
};

export default function DeleteAccountPage() {
  return (
    <LegalPage
      title={TITLE}
      intro={`You can delete your ${LEGAL.product} account and its data yourself at any time, on the website or in the Android app. It takes under a minute.`}
    >
      <Section title="Delete it yourself">
        <ol className="ml-5 list-decimal space-y-1.5 pl-1">
          <li>Sign in to {LEGAL.product}, on the web or in the app.</li>
          <li>Open <strong>Settings</strong>, then <strong>Your account</strong>.</li>
          <li>Under <strong>Delete your account</strong>, type your email address to confirm, and choose <strong>Delete my account</strong>.</li>
        </ol>
        <p>
          <Link
            href="/login?next=%2Fsettings%2Faccount"
            className="inline-flex h-9 items-center rounded-[var(--radius-md)] bg-accent px-3.5 text-sm font-medium text-white hover:opacity-90"
          >
            Sign in and delete my account
          </Link>
        </p>
      </Section>

      <Section title="Can't sign in?">
        <p>
          Email <a className="text-accent-text underline" href={`mailto:${LEGAL.contactEmail}?subject=Delete%20my%20Figbolt%20account`}>{LEGAL.contactEmail}</a>{' '}
          from the address you signed up with, asking us to delete your account. We confirm it is you, delete it, and reply within 30 days
          (usually within a few working days).
        </p>
      </Section>

      <Section title="What is deleted">
        <ul>
          <li><strong>Straight away:</strong> your sign-in, your profile (name, email, password), your sessions, and your connections to Gmail, Outlook, Instagram, Zoom and other services.</li>
          <li><strong>If you are the only person in your workspace:</strong> the whole workspace, with every account, contact, deal, conversation, transcript, email, note, task and file in it. Any paid plan is cancelled.</li>
          <li><strong>If teammates remain:</strong> the workspace and its shared records stay with them, and ownership passes to the most senior remaining teammate. Records you created stay, without your name on them.</li>
          <li><strong>Backups:</strong> copies in backups are removed within 30 days.</li>
        </ul>
      </Section>

      <Section title="What we keep">
        <p>
          Billing records of payments you made, which we must keep for tax and accounting law (up to 7 years), and nothing else. Security logs
          that recorded your actions stay with a workspace your teammates still use, so they can see who changed what.
        </p>
      </Section>

      <Section title="Delete some data instead">
        <p>
          You do not have to delete your account to remove data: delete any record from the app, disconnect a service in Integrations, or ask us
          at <a className="text-accent-text underline" href={`mailto:${LEGAL.contactEmail}`}>{LEGAL.contactEmail}</a>.
        </p>
      </Section>
    </LegalPage>
  );
}
