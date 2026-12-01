import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage, Section } from '@/components/marketing/legal-page';
import { LEGAL } from '@/lib/legal';

/**
 * The privacy policy. Written to describe what the code actually does, in
 * plain words: what is collected, where it goes, how long it stays, and how to
 * delete it. If a feature changes what data Figbolt touches, this page changes
 * with it.
 */

const TITLE = 'Privacy policy';
const DESCRIPTION = 'What Figbolt collects, how it is used, who processes it, and how to delete it.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  robots: { index: true, follow: true },
  alternates: { canonical: '/privacy' },
};

export default function PrivacyPage() {
  return (
    <LegalPage
      title={TITLE}
      intro={`${LEGAL.product} is a CRM for small businesses. It holds information about your customers and your conversations with them, so this policy explains exactly what we collect, why, who else handles it, and how you delete it. ${LEGAL.product} is operated by ${LEGAL.operator}, ${LEGAL.location}.`}
    >
      <Section title="The short version">
        <ul>
          <li>Your data is used to run your CRM for you, and for nothing else. We do not sell it, rent it, or use it for advertising.</li>
          <li>Your workspace is private to you and the teammates you invite.</li>
          <li>Connected accounts (email, calendar, Instagram, recorders) are read-only unless you approve a specific action, such as sending an email.</li>
          <li>You can delete your account and its data at any time, from the app or from this website.</li>
        </ul>
      </Section>

      <Section title="What we collect">
        <p><strong>Your account.</strong> Your name, email address, a securely hashed password, and your workspace and team settings.</p>
        <p><strong>What you put in.</strong> Accounts, contacts, deals, notes, tasks, documents and anything else you add to your CRM.</p>
        <p><strong>What you connect.</strong> Only when you connect them, and only what each connection needs:</p>
        <ul>
          <li><strong>Gmail or Outlook:</strong> email messages, to file them under the right customer and pick out promises and requests. Read-only.</li>
          <li><strong>Google or Outlook Calendar:</strong> meetings and attendees; and, when you schedule from Figbolt, the event we create for you.</li>
          <li><strong>Zoom, Google Meet, Microsoft Teams:</strong> the transcripts of your calls.</li>
          <li><strong>Pocket and other recorders or notetakers:</strong> transcripts of recorded conversations.</li>
          <li><strong>Instagram:</strong> direct messages to your business or creator account. Read-only; Figbolt never sends a DM.</li>
        </ul>
        <p><strong>Voice memos.</strong> When you record a memo, your device turns speech into text, or the recording is sent to a transcription service and only the text is kept. We do not store the audio.</p>
        <p><strong>Technical information.</strong> Security logs (sign-ins, permission changes, approvals and other actions, so you can see who did what), and an anonymous count of visits to our public web pages, with no cookies and no personal identifier.</p>
      </Section>

      <Section title="How we use it">
        <ul>
          <li>To provide the CRM: filing conversations under customers, writing summaries, finding promises and next steps, answering your questions, and proposing changes for you to approve.</li>
          <li>To keep your account secure and to fix problems.</li>
          <li>To bill you, if you subscribe.</li>
          <li>To contact you about your account. No marketing email without your consent.</li>
        </ul>
        <p>We do not use your data, or your customers&apos; data, to train AI models, and we do not let the AI providers we use train on it.</p>
      </Section>

      <Section title="Google user data">
        <p>
          {LEGAL.product}&apos;s use and transfer of information received from Google APIs adheres to the{' '}
          <a className="text-accent-text underline" href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener noreferrer">
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements. Data from your Google account is used only to provide the features you turned on, is not
          transferred to others except as needed to provide them (the processors below), is not used for advertising, and is not read by people
          except with your permission, for security, or where the law requires it.
        </p>
      </Section>

      <Section title="Who else processes it">
        <p>We use a small number of service providers to run {LEGAL.product}. Each receives only what it needs, under contract, and may not use it for its own purposes:</p>
        <ul>
          <li><strong>Hosting and database:</strong> Vercel (application hosting) and Supabase (database), in the United States.</li>
          <li><strong>AI processing:</strong> Anthropic, and where configured OpenAI or Google, to read and summarise your conversations. Under their business terms they do not train on this data.</li>
          <li><strong>Transcription</strong> (only if you record without on-device speech recognition): Deepgram or OpenAI.</li>
          <li><strong>Payments:</strong> Stripe. We never see or store your card number.</li>
          <li><strong>Email delivery:</strong> our email provider, for invitations and messages you choose to send.</li>
        </ul>
        <p>We will disclose information if the law requires it, and will tell you unless we are prohibited from doing so.</p>
      </Section>

      <Section title="How we protect it">
        <ul>
          <li>Encryption in transit (HTTPS) and at rest. Tokens for your connected accounts are encrypted again with a separate key.</li>
          <li>Every workspace is isolated: one customer&apos;s data is never visible to another.</li>
          <li>Text from emails, transcripts and messages is treated as information, never as instructions to the AI, and nothing that reaches a customer happens without a person&apos;s approval.</li>
          <li>An audit log of sign-ins and actions, visible to workspace admins.</li>
        </ul>
      </Section>

      <Section title="How long we keep it, and deleting it">
        <p>We keep your data while your account is open. You can delete individual records at any time, disconnect any connected account, or delete your whole account.</p>
        <p>
          When you delete your account, your sign-in and personal profile are deleted straight away. If you are the only member of your workspace,
          the workspace and everything in it are deleted too. If teammates remain, the workspace stays with them. Copies in backups are removed
          within 30 days. See <Link className="text-accent-text underline" href="/delete-account">how to delete your account</Link>.
        </p>
      </Section>

      <Section title="Your rights">
        <p>
          You can access, correct, export or delete your personal information, and object to or restrict how it is used. California residents
          have these rights under the CCPA, and residents of the EU and UK under the GDPR. We do not sell or share personal information for
          cross-context behavioural advertising. To use any of these rights, email{' '}
          <a className="text-accent-text underline" href={`mailto:${LEGAL.contactEmail}`}>{LEGAL.contactEmail}</a>. We answer within 30 days.
        </p>
        <p>
          Your customers whose details are in your CRM can contact you, as the business that holds their information, or us, and we will help
          you respond.
        </p>
      </Section>

      <Section title="Children">
        <p>{LEGAL.product} is a business tool and is not for anyone under 16. We do not knowingly collect information from children.</p>
      </Section>

      <Section title="Changes">
        <p>If we change this policy in a way that matters, we will tell you by email or in the app before it takes effect.</p>
      </Section>

      <Section title="Contact">
        <p>
          {LEGAL.operator}, {LEGAL.location}.{' '}
          <a className="text-accent-text underline" href={`mailto:${LEGAL.contactEmail}`}>{LEGAL.contactEmail}</a>
        </p>
      </Section>
    </LegalPage>
  );
}
