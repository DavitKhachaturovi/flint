/** What the windows call each provider a space can live with (SPACE-10, S5). */
export type Provider = 'google' | 'microsoft';

export const PROVIDERS: Readonly<
  Record<
    Provider,
    {
      /** Its drive in full, and as "your …" and "another member’s …" say it. */
      readonly drive: string;
      readonly short: string;
      /** Whose account and sign-in it is. */
      readonly account: string;
      /** Where a deleted file goes there. */
      readonly trash: string;
    }
  >
> = {
  google: { drive: 'Google Drive', short: 'Drive', account: 'Google', trash: 'Drive’s trash' },
  microsoft: {
    drive: 'Microsoft OneDrive',
    short: 'OneDrive',
    account: 'Microsoft',
    trash: 'OneDrive’s recycle bin',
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
