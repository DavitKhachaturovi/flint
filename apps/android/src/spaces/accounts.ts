import { accountKey, readAccountKey } from '@flint/core/space-sync';
import type { SpaceProvider } from '@flint/core/spaces';
import { readText, type FlintFiles } from '../workspace/files';

/** An account as Settings shows it. */
export interface AccountView {
  readonly key: string;
  readonly provider: SpaceProvider;
  readonly address: string;
  /** Your own lists sync with it. */
  readonly lists: boolean;
  /** Its spaces are here. */
  readonly spaces: boolean;
}

export interface AccountsOptions {
  /** What sync remembers, beside the Flint folder. */
  readonly files: FlintFiles;
  /** The account your own lists sync with, by `accountKey`. */
  readonly own: () => string | null;
  /** Signs in for spaces: the address, or null when it was closed. */
  readonly signIn: (provider: SpaceProvider, hint: string | null) => Promise<string | null>;
  /** Whether an account's sign-in opens its spaces: OneDrive's needs all its files (D-224 Q2). */
  readonly opens: (key: string) => Promise<boolean>;
  /** Forgets the sign-ins that nothing needs any more. */
  readonly tidy: (needed: readonly string[]) => Promise<void>;
}

const FILE = 'accounts.json';

/**
 * The accounts on this phone (SPACE-10, D-224 Q2): the one your own lists sync with (`SyncStore`),
 * and those whose spaces are here. A Google account of your own lists shows its spaces by itself, as
 * on the PC; a Microsoft one only when that is turned on, as it then opens all its files. No sign-in
 * is in the file, only addresses.
 */
export class Accounts {
  private readonly options: AccountsOptions;
  /** Those whose spaces were turned on, and Google ones whose spaces were turned off. */
  private on: readonly string[] = [];
  private off: readonly string[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(options: AccountsOptions) {
    this.options = options;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  async load(): Promise<void> {
    try {
      const value = JSON.parse((await readText(this.options.files, FILE)) ?? '{}') as {
        spaces?: unknown;
        off?: unknown;
      };
      const keys = (list: unknown): string[] =>
        Array.isArray(list)
          ? list.filter((key): key is string => typeof key === 'string' && key !== '')
          : [];
      [this.on, this.off] = [keys(value.spaces), keys(value.off)];
    } catch {
      // Unreadable: as if none was added.
    }
  }

  private async save(on: readonly string[], off: readonly string[]): Promise<void> {
    await this.options.files.write(FILE, JSON.stringify({ spaces: on, off }, null, 2));
    [this.on, this.off] = [on, off];
    for (const listener of this.listeners) listener();
  }

  private coming: string | null = null;

  /** Whose sign-ins spaces need, one just being added included. */
  needed(): readonly string[] {
    return [...this.forSpaces(), ...(this.coming === null ? [] : [this.coming])];
  }

  /** The accounts whose spaces are on this phone, by `accountKey`. */
  forSpaces(): readonly string[] {
    const own = this.options.own();
    const mine =
      own !== null && readAccountKey(own).provider === 'google' && !this.off.includes(own);
    return [...new Set([...(mine ? [own] : []), ...this.on])];
  }

  /**
   * Your own lists sync with another account now, or did until now: a Google account whose spaces
   * are here by itself is written down, so they stay when your lists move away from it (Q2).
   */
  async settle(): Promise<void> {
    const missing = this.forSpaces().filter((key) => !this.on.includes(key));
    if (missing.length > 0) await this.save([...this.on, ...missing], this.off);
  }

  list(): readonly AccountView[] {
    const own = this.options.own();
    const spaces = this.forSpaces();
    return [...new Set([...(own === null ? [] : [own]), ...spaces])].map((key) => {
      const { provider, address } = readAccountKey(key);
      return { key, provider, address, lists: key === own, spaces: spaces.includes(key) };
    });
  }

  /** Another account, for its spaces; null when its page was closed. */
  async add(provider: SpaceProvider, hint: string | null = null): Promise<string | null> {
    const address = await this.options.signIn(provider, hint);
    if (address === null) return null;
    const key = accountKey(provider, address);
    // (Signed in, and not written down yet: your own lists' tidying must leave it.)
    this.coming = key;
    try {
      return await this.take(key);
    } finally {
      this.coming = null;
    }
  }

  /** One that has just signed in for its spaces: here from now on (SPACE-06). */
  async keep(provider: SpaceProvider, address: string): Promise<string> {
    return this.take(accountKey(provider, address));
  }

  private async take(key: string): Promise<string> {
    if (!(await this.options.opens(key)))
      throw new Error('That account didn’t let Flint open its spaces.');
    await this.save(
      [...this.on.filter((each) => each !== key), key],
      this.off.filter((each) => each !== key),
    );
    return key;
  }

  /** The spaces of an account that is here already. */
  async turnOn(key: string): Promise<boolean> {
    const { provider, address } = readAccountKey(key);
    if (!(await this.options.opens(key))) return (await this.add(provider, address)) === key;
    await this.save(
      [...this.on.filter((each) => each !== key), key],
      this.off.filter((each) => each !== key),
    );
    return true;
  }

  /**
   * Its spaces no longer sync here: what is on this phone stays. The sign-in goes too, unless your
   * own lists need it.
   */
  async turnOff(key: string): Promise<void> {
    const google = readAccountKey(key).provider === 'google';
    await this.save(
      this.on.filter((each) => each !== key),
      google && key === this.options.own() ? [...new Set([...this.off, key])] : this.off,
    );
    const own = this.options.own();
    await this.options.tidy([...new Set([...(own === null ? [] : [own]), ...this.forSpaces()])]);
  }
}
