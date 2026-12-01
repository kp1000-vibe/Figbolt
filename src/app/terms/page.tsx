import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage, Section } from '@/components/marketing/legal-page';
import { LEGAL } from '@/lib/legal';

const TITLE = 'Terms of service';
const DESCRIPTION = 'The terms for using Figbolt.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  robots: { index: true, follow: true },
  alternates: { canonical: '/terms' },
};

export default function TermsPage() {
  return (
    <LegalPage
      title={TITLE}
      intro={`These terms are an agreement between you and ${LEGAL.operator}, who operates ${LEGAL.product}. By creating an account or using ${LEGAL.product}, you agree to them. If you use ${LEGAL.product} for a business, you agree on its behalf.`}
    >
      <Section title="Your account">
        <ul>
          <li>You must be at least 16 and give accurate information.</li>
          <li>Keep your sign-in secure. You are responsible for what happens in your account and for the teammates you invite.</li>
          <li>Tell us straight away at <a className="text-accent-text underline" href={`mailto:${LEGAL.contactEmail}`}>{LEGAL.contactEmail}</a> if you think your account has been misused.</li>
        </ul>
      </Section>

      <Section title="Your data">
        <p>
          You own what you put into {LEGAL.product} and what it creates from your conversations. You give us permission to store and process it
          only to provide the service to you, as described in the <Link className="text-accent-text underline" href="/privacy">privacy policy</Link>.
        </p>
        <p>
          You are responsible for having the right to bring your customers&apos; information into {LEGAL.product}, and for getting any consent
          the law requires before recording a conversation. Recording laws differ by place; in California and several other US states, everyone
          on a call must agree to it being recorded.
        </p>
      </Section>

      <Section title="AI and approvals">
        <p>
          {LEGAL.product} uses AI to summarise conversations and propose changes. AI can be wrong. Proposed changes and any message to a customer
          wait for a person to approve them, and you are responsible for what you approve and send.
        </p>
      </Section>

      <Section title="Acceptable use">
        <p>Do not use {LEGAL.product} to:</p>
        <ul>
          <li>send spam or messages people have not agreed to receive, or call people who have asked not to be called;</li>
          <li>record people unlawfully, or store information you have no right to hold;</li>
          <li>break the law, infringe others&apos; rights, or harass anyone;</li>
          <li>probe, overload or attack the service, or try to reach other customers&apos; data.</li>
        </ul>
      </Section>

      <Section title="Plans, trials and payment">
        <ul>
          <li>Free use and trials have monthly limits on how many conversations and emails the AI reads, shown in Settings › Billing.</li>
          <li>Paid plans are billed in advance, monthly or yearly, through Stripe, and renew until cancelled. You can cancel at any time in Settings › Billing; the plan runs to the end of the period you paid for.</li>
          <li>Prices may change with at least 30 days&apos; notice before your next renewal.</li>
        </ul>
      </Section>

      <Section title="Connected services">
        <p>
          When you connect Gmail, Outlook, Instagram, Zoom or another service, your use of that service stays under its own terms. You can
          disconnect it at any time in Integrations.
        </p>
      </Section>

      <Section title="Ending">
        <p>
          You can stop using {LEGAL.product} and <Link className="text-accent-text underline" href="/delete-account">delete your account</Link> at any
          time. We may suspend an account that breaks these terms or puts others at risk, and will tell you why unless the law prevents it.
        </p>
      </Section>

      <Section title="Warranty and liability">
        <p>
          {LEGAL.product} is provided &quot;as is&quot;. We work to keep it available, accurate and secure but cannot promise it will always be. To the
          extent the law allows, we are not liable for indirect or consequential losses, and our total liability is limited to what you paid us in
          the 12 months before the claim.
        </p>
      </Section>

      <Section title="Changes and law">
        <p>
          We will tell you before material changes to these terms take effect. These terms are governed by the laws of the State of California,
          United States.
        </p>
      </Section>

      <Section title="Contact">
        <p>
          <a className="text-accent-text underline" href={`mailto:${LEGAL.contactEmail}`}>{LEGAL.contactEmail}</a>
        </p>
      </Section>
    </LegalPage>
  );
}
