'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { cn } from '@/lib/utils';
import { LogoTile } from '@/components/brand/logo';
import { navFor, isActive, type NavItem } from './nav';
import { shellBusiness } from '@/lib/business-shell';
import { ChevronLeft, NavIcon, Search } from './icons';
import type { NavCounts } from './sidebar';

/**
 * Phone chrome: a top bar in the website's night sky, and a tab bar along the
 * bottom. Only rendered below `lg`; the desktop app keeps its sidebar.
 *
 * Tabs cover where people spend their day on a phone. Everything else is one
 * tap away under More, which opens the full navigation drawer.
 */

const SKY =
  'radial-gradient(1.2px 1.2px at 14% 30%, rgba(255,255,255,.75), transparent 60%),' +
  'radial-gradient(1px 1px at 38% 18%, rgba(255,255,255,.55), transparent 60%),' +
  'radial-gradient(1.3px 1.3px at 63% 40%, rgba(255,255,255,.7), transparent 60%),' +
  'radial-gradient(1px 1px at 86% 22%, rgba(255,255,255,.55), transparent 60%),' +
  'linear-gradient(180deg, #0b1030 0%, #1b2a5e 70%, #2a3672 100%)';

const SUNSET = 'linear-gradient(160deg, #3f4a8f 0%, #7a6aa0 38%, #b57f9c 66%, #e0a08f 100%)';

type Tab = { href: string; label: string; icon: NavItem['icon']; match?: string[] };

/** The tabs, in this business's words (Customers and Visits for a trade). */
function tabsFor(): Tab[] {
  const t = shellBusiness().terms;
  return [
    { href: '/home', label: 'Home', icon: 'home' },
    { href: '/accounts', label: t.accounts, icon: 'building', match: ['/accounts', '/contacts', '/opportunities'] },
    { href: '/ask', label: 'Ask Bolt', icon: 'sparkles' },
    { href: '/meetings', label: t.meetings, icon: 'calendar' },
  ];
}

const GROUPING_SEGMENTS = new Set(['runs', 'transcript', 'email']);

/** The page a back arrow returns to, or null on a top-level page. */
function parentOf(pathname: string): { href: string; label: string } | null {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const up = parts.slice(0, -1);
  // Some path segments only group pages and have no page of their own
  // (/agents/x/runs/y): going "up" to one would be a dead link.
  while (up.length > 1 && GROUPING_SEGMENTS.has(up[up.length - 1]!)) up.pop();
  const href = `/${up.join('/')}`;
  const section = navFor(shellBusiness()).flatMap((g) => g.items).find((item) => item.href === `/${parts[0]}`);
  return { href, label: parts.length === 2 && section ? section.label : 'Back' };
}

/**
 * Whether the previous screen was inside the app. When it was, back means
 * "where I just was" (keeping its scroll and filters), like a native app;
 * when the page was opened from a link or a refresh, back goes to the parent.
 */
function useCameFromApp(pathname: string): boolean {
  const previous = React.useRef<string | null>(null);
  const [fromApp, setFromApp] = React.useState(false);
  React.useEffect(() => {
    setFromApp(previous.current !== null && previous.current !== pathname);
    previous.current = pathname;
  }, [pathname]);
  return fromApp;
}

export function MobileTopBar({ onOpenCommandBar }: { onOpenCommandBar: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const parent = parentOf(pathname);
  const fromApp = useCameFromApp(pathname);

  return (
    <div
      className="sticky top-0 z-30 text-white lg:hidden"
      style={{ background: SKY, paddingTop: 'env(safe-area-inset-top)' }}
    >
      <div className="flex h-14 items-center gap-2 px-3">
        {parent ? (
          <Link
            href={parent.href}
            onClick={(e) => {
              if (fromApp) {
                e.preventDefault();
                router.back();
              }
            }}
            className="-ml-1 flex min-h-11 items-center gap-0.5 rounded-full pr-3 pl-1 text-[15px] text-white/90 transition-colors active:bg-white/10"
          >
            <ChevronLeft className="size-6" />
            <span className="max-w-[12rem] truncate">{parent.label}</span>
          </Link>
        ) : (
          <Link href="/home" className="flex items-center gap-2.5 pl-1" aria-label="Figbolt home">
            <LogoTile className="size-7 ring-1 ring-white/20" />
            <span className="text-lg" style={{ fontFamily: 'var(--font-display), Georgia, serif' }}>
              Figbolt
            </span>
          </Link>
        )}

        <button
          type="button"
          onClick={onOpenCommandBar}
          aria-label="Search and ask"
          className="ml-auto flex size-10 items-center justify-center rounded-full border border-white/30 bg-white/10 backdrop-blur-sm transition-colors active:bg-white/25"
        >
          <Search className="size-[18px]" />
        </button>
      </div>
    </div>
  );
}

export function MobileTabBar({
  counts,
  menuOpen,
  onOpenMenu,
}: {
  counts: NavCounts;
  menuOpen: boolean;
  onOpenMenu: () => void;
}) {
  const pathname = usePathname();
  const TABS = tabsFor();
  const onTab = TABS.some((tab) => tabActive(pathname, tab));
  const waiting = counts.inbox + counts.approvals;

  return (
    <nav
      aria-label="Tabs"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border/70 bg-surface/90 backdrop-blur-xl backdrop-saturate-150 lg:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <ul className="mx-auto grid h-16 max-w-md grid-cols-5 items-center px-1">
        {TABS.slice(0, 2).map((tab) => (
          <TabLink key={tab.href} tab={tab} active={tabActive(pathname, tab)} />
        ))}

        <li className="flex justify-center">
          <Link
            href="/ask"
            aria-label="Ask Bolt"
            aria-current={pathname === '/ask' ? 'page' : undefined}
            className={cn(
              '-mt-6 flex size-14 items-center justify-center rounded-full text-white',
              'shadow-[0_10px_28px_-8px_rgba(63,74,143,.7)] ring-4 ring-bg transition-transform active:scale-95',
            )}
            style={{ background: SUNSET }}
          >
            <NavIcon name="sparkles" className="size-6" />
          </Link>
        </li>

        <TabLink tab={TABS[3]!} active={tabActive(pathname, TABS[3]!)} />

        <li>
          <button
            type="button"
            onClick={onOpenMenu}
            aria-expanded={menuOpen}
            className={cn(
              'relative flex w-full flex-col items-center gap-1 py-1.5 text-[10px] font-medium',
              !onTab && pathname !== '/ask' ? 'text-accent' : 'text-text-subtle',
            )}
          >
            <TabIcon active={!onTab && pathname !== '/ask'}>
              <svg viewBox="0 0 24 24" className="size-[22px]" fill="currentColor" aria-hidden>
                <circle cx="5.5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="18.5" cy="12" r="1.8" />
              </svg>
            </TabIcon>
            More
            {waiting > 0 && (
              <span className="absolute top-0.5 left-1/2 ml-2.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-semibold text-white">
                {waiting > 99 ? '99+' : waiting}
              </span>
            )}
          </button>
        </li>
      </ul>
    </nav>
  );
}

function tabActive(pathname: string, tab: Tab): boolean {
  return (tab.match ?? [tab.href]).some((p) => isActive(pathname, { href: p, label: '', icon: tab.icon }));
}

function TabLink({ tab, active }: { tab: Tab; active: boolean }) {
  return (
    <li>
      <Link
        href={tab.href}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex flex-col items-center gap-1 py-1.5 text-[10px] font-medium transition-colors',
          active ? 'text-accent' : 'text-text-subtle',
        )}
      >
        <TabIcon active={active}>
          <NavIcon name={tab.icon} className="size-[22px]" />
        </TabIcon>
        {tab.label}
      </Link>
    </li>
  );
}

/** The soft pill behind the active tab's icon. */
function TabIcon({ active, children }: { active: boolean; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        'flex h-7 w-12 items-center justify-center rounded-full transition-colors',
        active && 'bg-accent-subtle',
      )}
    >
      {children}
    </span>
  );
}
