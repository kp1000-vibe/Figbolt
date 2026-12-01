import Link from 'next/link';
import { getCurrentUser } from '@/lib/auth/session';
import { SiteFooter, SiteHeader } from '@/components/marketing/site-chrome';
import { LEGAL } from '@/lib/legal';

/** The frame shared by the privacy policy, the terms and the deletion page. */
export async function LegalPage({
  title,
  intro,
  children,
}: {
  title: string;
  intro: string;
  children: React.ReactNode;
}) {
  const user = await getCurrentUser().catch(() => null);
  return (
    <div className="min-h-dvh bg-bg">
      <SiteHeader signedIn={Boolean(user)} />
      <main className="mx-auto max-w-3xl px-5 py-10 sm:px-8 sm:py-14">
        <h1 className="text-2xl font-semibold tracking-tight text-text sm:text-3xl">{title}</h1>
        <p className="mt-2 text-xs text-text-subtle">Last updated {LEGAL.effective}</p>
        <p className="mt-5 text-sm leading-relaxed text-text-muted text-pretty">{intro}</p>
        <div className="legal mt-8 space-y-8 text-sm leading-relaxed text-text">{children}</div>
        <nav aria-label="Legal" className="mt-12 flex flex-wrap gap-x-5 gap-y-2 border-t border-border pt-5 text-xs">
          <Link href="/privacy" className="text-text-muted hover:text-accent-text">Privacy policy</Link>
          <Link href="/terms" className="text-text-muted hover:text-accent-text">Terms of service</Link>
          <Link href="/delete-account" className="text-text-muted hover:text-accent-text">Delete your account</Link>
          <a href={`mailto:${LEGAL.contactEmail}`} className="text-text-muted hover:text-accent-text">{LEGAL.contactEmail}</a>
        </nav>
      </main>
      <SiteFooter />
    </div>
  );
}

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-base font-semibold text-text">{title}</h2>
      <div className="space-y-3 text-text-muted [&_li]:ml-5 [&_li]:list-disc [&_li]:pl-1 [&_strong]:font-medium [&_strong]:text-text [&_ul]:space-y-1.5">
        {children}
      </div>
    </section>
  );
}
