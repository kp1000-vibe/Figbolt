import { businessType, type BusinessType } from './business-types';

/**
 * The workspace's business type for client components, set by the app shell
 * while it renders (on the server and in the browser), so a client component
 * deep in the tree words things the same way the server did.
 */
let current: string | null = null;

export function setShellBusinessType(key: string | null): void {
  current = key;
}

export function shellBusiness(): BusinessType {
  return businessType(current);
}
