'use client';

import * as React from 'react';
import { usePathname } from 'next/navigation';
import { ToastProvider } from '@/components/ui/feedback';
import type { BillingState } from '@/lib/billing/plans';
import { BillingBanner, Paywall } from './billing-gate';
import { setShellTimeZone } from '@/lib/timezone';
import { setShellBusinessType } from '@/lib/business-shell';
import { BoltLauncher } from './bolt-launcher';
import { CommandBar } from './command-bar';
import { Sidebar, type NavCounts, type SidebarUser, type SidebarWorkspace } from './sidebar';

/**
 * Client shell.
 *
 * Only the parts that genuinely need interactivity live on the client — the
 * sidebar, the command bar and the toast surface. Page content stays a server
 * component and streams into `children`, so navigating between pages does not
 * re-download the shell.
 */
export function AppShell({
  user,
  workspace,
  workspaces,
  counts,
  billing,
  canManageBilling,
  timeZone,
  businessType = null,
  children,
}: {
  user: SidebarUser;
  workspace: SidebarWorkspace;
  workspaces: SidebarWorkspace[];
  counts: NavCounts;
  billing: BillingState;
  canManageBilling: boolean;
  /** The reader's timezone, from their browser; null on a first visit. */
  timeZone: string | null;
  /** What kind of business: decides the words, sections and examples. */
  businessType?: string | null;
  children: React.ReactNode;
}) {
  // Set while rendering, on the server and in the browser, so client
  // components print the same times the server components did.
  setShellTimeZone(timeZone);
  setShellBusinessType(businessType);
  const [commandOpen, setCommandOpen] = React.useState(false);
  const pathname = usePathname();
  // Settings stays open after the trial so an admin can subscribe.
  const locked = billing.locked && !pathname.startsWith('/settings');

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⌘K / Ctrl-K opens from anywhere.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen(true);
        return;
      }

      // Bare "/" is a common shortcut, but must not hijack typing in a field.
      if (e.key === '/' && !commandOpen) {
        const target = e.target as HTMLElement | null;
        const typing =
          target?.tagName === 'INPUT' ||
          target?.tagName === 'TEXTAREA' ||
          target?.isContentEditable === true;
        if (!typing) {
          e.preventDefault();
          setCommandOpen(true);
        }
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [commandOpen]);

  return (
    <ToastProvider>
      <div className="flex min-h-dvh flex-col lg:flex-row">
        <Sidebar
          user={user}
          workspace={workspace}
          workspaces={workspaces}
          counts={counts}
          onOpenCommandBar={() => setCommandOpen(true)}
        />
        {/* Room for the phone tab bar, which floats over the bottom of the page. */}
        <main className="min-w-0 flex-1 max-lg:pb-[calc(4.5rem+env(safe-area-inset-bottom))]">
          <BillingBanner billing={billing} canManage={canManageBilling} />
          {locked ? <Paywall canManage={canManageBilling} /> : children}
        </main>
      </div>
      <BoltLauncher onOpen={() => setCommandOpen(true)} />
      <CommandBar open={commandOpen} onClose={() => setCommandOpen(false)} />
    </ToastProvider>
  );
}

/**
 * Standard page frame. Kept here so every page gets identical gutters and
 * max-width without repeating the classes.
 */
export function PageShell({
  children,
  className,
  wide = false,
}: {
  children: React.ReactNode;
  className?: string;
  wide?: boolean;
}) {
  return (
    <div
      className={[
        'mx-auto w-full px-4 py-6 sm:px-6 lg:px-8 lg:py-8',
        wide ? 'max-w-[1600px]' : 'max-w-7xl',
        className ?? '',
      ].join(' ')}
    >
      {children}
    </div>
  );
}
