import type { Metadata, Viewport } from 'next';
import './globals.css';
import { ThemeScript, TimeZoneScript } from '@/components/layout/theme';
import { ServiceWorkerRegistration } from '@/components/layout/service-worker';
import { SITE } from '@/lib/seo';
import { env } from '@/lib/env';

/**
 * Metadata defaults for every route.
 *
 * `robots: { index: false, follow: false }` is deliberate and load-bearing: all
 * but one route in this app is somebody's customer data behind a session. Pages
 * opt *in* to being indexed, and today only the landing page does. See
 * src/lib/seo.ts.
 *
 * metadataBase is what lets the pages below use relative OG image and canonical
 * paths; without it a relative URL in a metadata field is a build error.
 */
export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: { default: `${SITE.name} — ${SITE.category}`, template: `%s · ${SITE.name}` },
  description: SITE.description,
  applicationName: SITE.name,
  robots: { index: false, follow: false },
  // Telephone autodetection rewrites deal amounts and IDs into phone links on
  // iOS, which looks broken in a CRM.
  formatDetection: { telephone: false, address: false, email: false },
  // Ownership proof for Google Search Console and Bing Webmaster Tools. Set
  // the codes in the environment; absent, no tag is rendered.
  verification: {
    ...(env.GOOGLE_SITE_VERIFICATION ? { google: env.GOOGLE_SITE_VERIFICATION } : {}),
    ...(env.BING_SITE_VERIFICATION ? { other: { 'msvalidate.01': env.BING_SITE_VERIFICATION } } : {}),
  },
  // Added to the iOS home screen, open full-screen rather than in a Safari
  // tab. The manifest (src/app/manifest.ts) covers every other platform.
  appleWebApp: { capable: true, title: SITE.name, statusBarStyle: 'black' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Let the app draw under the notch and home indicator; the phone chrome
  // pads itself with the safe-area insets.
  viewportFit: 'cover',
  // The night sky at the top of the website and of the phone app's top bar,
  // so the browser bar and status bar run into it without a seam.
  themeColor: '#0b1030',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <ThemeScript />
        <TimeZoneScript />
      </head>
      {/*
        suppressHydrationWarning: extensions (password managers, dark-mode
        and grammar tools) commonly inject style attributes such as
        `isolation: isolate` onto <body> before React hydrates. That is a
        mismatch we cannot prevent and do not care about; it suppresses
        attribute warnings for this element only, not for its children.
      */}
      <body className="min-h-dvh antialiased" suppressHydrationWarning>
        {children}
        <ServiceWorkerRegistration />
      </body>
    </html>
  );
}
