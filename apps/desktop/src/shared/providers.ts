/** What the windows call each provider a space can live with (SPACE-10, S5). */
export type Provider = 'google' | 'microsoft';

export const PROVIDERS: Readonly<
  Record<
    Provider,
    {
      /** Where your own lists can be, as sync says it. */
      readonly cloud: string;
      /** Its drive in full, and as "your …" and "another member’s …" say it. */
      readonly drive: string;
      readonly short: string;
      /** Whose account and sign-in it is. */
      readonly account: string;
      /** Where a deleted file goes there. */
      readonly trash: string;
      /** Where its storage is managed (Free up space, D-199). */
      readonly storage: string;
    }
  >
> = {
  google: {
    cloud: 'Google Drive',
    drive: 'Google Drive',
    short: 'Drive',
    account: 'Google',
    trash: 'Drive’s trash',
    storage: 'https://one.google.com/storage',
  },
  microsoft: {
    cloud: 'OneDrive',
    drive: 'Microsoft OneDrive',
    short: 'OneDrive',
    account: 'Microsoft',
    trash: 'OneDrive’s recycle bin',
    storage: 'https://onedrive.live.com/?v=managestorage',
  },
};

export const providerOf = (
  value: { readonly provider?: Provider | undefined } | undefined,
): (typeof PROVIDERS)[Provider] => PROVIDERS[value?.provider ?? 'google'];

/** "in your Drive", "in another member’s OneDrive". */
export function driveWhere(space: {
  readonly provider?: Provider | undefined;
  readonly owned?: boolean | undefined;
}): string {
  const { short } = providerOf(space);
  return space.owned === false ? `in another member’s ${short}` : `in your ${short}`;
}

/** The other place your own lists can go to (D-197). */
export const otherPlace = (provider: Provider): Provider =>
  provider === 'google' ? 'microsoft' : 'google';

/** Where in it they are kept. */
export const PLACE_PATHS: Readonly<Record<Provider, string>> = {
  google: 'My Drive › Flint',
  microsoft: 'OneDrive › Apps › Flint',
};

/** Why a work or school account couldn't sign in: Microsoft's approval link helps there (Q17). */
export const NEEDS_APPROVAL = 'your organisation has to approve Flint first';
