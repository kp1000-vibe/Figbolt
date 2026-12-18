/**
 * Navigation model.
 *
 * Ordered by how often the work actually happens, not by data hierarchy:
 * the AI surfaces and the Inbox sit above the record lists because in an
 * agent-native CRM you arrive with a question or a queue, not to browse tables.
 */

import type { BusinessType } from '@/lib/business-types';

export type NavItem = {
  href: string;
  label: string;
  icon: IconName;
  /** Which inbox/approval counter, if any, badges this item. */
  badge?: 'inbox' | 'approvals' | 'tasks';
  /** Also highlight for these path prefixes. */
  match?: string[];
};

export type NavGroup = { label: string | null; items: NavItem[] };

export type IconName =
  | 'home'
  | 'sparkles'
  | 'inbox'
  | 'building'
  | 'users'
  | 'target'
  | 'check'
  | 'calendar'
  | 'bot'
  | 'workflow'
  | 'chart'
  | 'signal'
  | 'radar'
  | 'loop'
  | 'book'
  | 'plug'
  | 'spark'
  | 'settings';

export const NAV: NavGroup[] = [
  {
    label: null,
    items: [
      { href: '/home', label: 'Home', icon: 'home' },
      { href: '/ask', label: 'Ask Bolt', icon: 'sparkles' },
      { href: '/inbox', label: 'Inbox', icon: 'inbox', badge: 'inbox' },
    ],
  },
  {
    label: 'Records',
    items: [
      { href: '/accounts', label: 'Accounts', icon: 'building' },
      { href: '/contacts', label: 'Contacts', icon: 'users' },
      { href: '/opportunities', label: 'Deals', icon: 'target' },
      { href: '/tasks', label: 'Tasks', icon: 'check', badge: 'tasks' },
      { href: '/meetings', label: 'Meetings', icon: 'calendar' },
    ],
  },
  {
    label: 'Automation',
    items: [
      { href: '/agents', label: 'Agents', icon: 'bot', badge: 'approvals' },
      { href: '/automations', label: 'Automations', icon: 'workflow' },
    ],
  },
  {
    label: 'Intelligence',
    items: [
      { href: '/prospecting', label: 'Prospecting', icon: 'radar' },
      { href: '/analytics', label: 'Analytics', icon: 'chart' },
      { href: '/product-signals', label: 'Product signals', icon: 'signal' },
      { href: '/knowledge', label: 'Knowledge', icon: 'book' },
      { href: '/learning', label: 'Learning', icon: 'loop' },
    ],
  },
  {
    label: 'Workspace',
    items: [
      { href: '/why', label: 'Why Figbolt', icon: 'spark' },
      { href: '/integrations', label: 'Integrations', icon: 'plug' },
      { href: '/settings', label: 'Settings', icon: 'settings', match: ['/settings'] },
    ],
  },
];

/** Flat list, used by the command palette. */
export const NAV_FLAT: NavItem[] = NAV.flatMap((group) => group.items);

/**
 * The navigation in this business's own words: an HVAC company sees
 * Customers, Jobs and Visits, and no Product signals.
 */
export function navFor(business: BusinessType): NavGroup[] {
  const t = business.terms;
  const rename: Record<string, string> = { '/accounts': t.accounts, '/opportunities': t.deals, '/meetings': t.meetings };
  return NAV.map((group) => ({
    ...group,
    items: group.items
      .filter((item) => !business.hide.includes(item.href))
      .map((item) => (rename[item.href] ? { ...item, label: rename[item.href]! } : item)),
  })).filter((group) => group.items.length > 0);
}

export function isActive(pathname: string, item: NavItem): boolean {
  if (pathname === item.href) return true;
  const prefixes = item.match ?? [item.href];
  return prefixes.some((prefix) => pathname.startsWith(`${prefix}/`));
}
