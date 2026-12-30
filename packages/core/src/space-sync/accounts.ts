/**
 * An account is a provider and an address (S5): one address can be a Google and a Microsoft account.
 * `accountKey` names it everywhere accounts are told apart; a Google account's key is its address,
 * as it was when there were no others.
 */
import type { SpaceProvider } from '../spaces/index.js';

const MICROSOFT = 'microsoft:';

/** What a provider is called where Flint names it. */
export const PROVIDER_NAMES: Readonly<
  Record<SpaceProvider, { readonly drive: string; readonly account: string }>
> = {
  google: { drive: 'Google Drive', account: 'Google' },
  microsoft: { drive: 'OneDrive', account: 'Microsoft' },
};

export function accountKey(provider: string | undefined, address: string): string {
  const plain = address.trim().toLowerCase();
  return provider === 'microsoft' ? `${MICROSOFT}${plain}` : plain;
}

export function readAccountKey(key: string): {
  readonly provider: SpaceProvider;
  readonly address: string;
} {
  const plain = key.trim().toLowerCase();
  return plain.startsWith(MICROSOFT)
    ? { provider: 'microsoft', address: plain.slice(MICROSOFT.length) }
    : { provider: 'google', address: plain };
}
