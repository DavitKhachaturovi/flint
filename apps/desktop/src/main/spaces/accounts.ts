/**
 * SPACE-10 (Davit's decision 5, docs/04 §9): the accounts spaces can live with, several at once.
 * Personal sync's account stays where it is (`sync\account.bin`: moving it could sign you out,
 * Proposed) and is listed first; every other account is its own file in app data's `accounts\`,
 * encrypted as personal sync's is (Electron's safeStorage). Never in the Flint folder.
 *
 * An account is a provider and an address (S5): one address can be a Google and a Microsoft account.
 * `accountKey` names it everywhere accounts are told apart; a Google account's key is its address,
 * as it was when there were no others.
 */
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { removeFile, writeFileAtomic } from '../storage/atomic.js';
import type { SpaceProvider } from '@flint/core/spaces';
import type { Account, Cipher } from '../sync/store.js';

/** A connected account; without `provider` (personal sync's, and before S5) it is Google's. */
export interface SpaceAccount extends Account {
  readonly provider?: SpaceProvider;
}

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

const keyOf = (account: SpaceAccount): string => accountKey(account.provider, account.email);

/** An account as a file name (never a path out of the folder; `=` can't come from an address). */
const fileOf = (key: string): string => {
  const { provider, address } = readAccountKey(key);
  const name = encodeURIComponent(address).replace(/\./g, '%2E');
  // Not `.bin`: Flint before S5 takes each of those for a Google account and would send Google
  // Microsoft's sign-in (found in Davit's test, going back to 1.9.1).
  return provider === 'microsoft' ? `microsoft=${name}.account` : `${name}.bin`;
};

/** The name the first test versions of S5 gave it: read, and gone at the next write. */
const firstNameOf = (key: string): string | null =>
  readAccountKey(key).provider === 'microsoft' ? fileOf(key).replace(/\.account$/, '.bin') : null;

export class AccountStore {
  private readonly folder: string;
  private readonly cipher: Cipher;
  private readonly personal: () => Promise<Account | null>;

  /** Writes and deletes in the order asked: a renewed sign-in never lands after its Disconnect. */
  private turn: Promise<unknown> = Promise.resolve();

  private inTurn(work: () => Promise<void>): Promise<void> {
    const next = this.turn.then(work);
    this.turn = next.catch(() => undefined);
    return next;
  }

  constructor(folder: string, cipher: Cipher, personal: () => Promise<Account | null>) {
    this.folder = folder;
    this.cipher = cipher;
    this.personal = personal;
  }

  private async read(path: string): Promise<SpaceAccount | null> {
    try {
      const text = await this.cipher.decrypt(await readFile(path));
      const value = JSON.parse(text) as Partial<SpaceAccount>;
      return typeof value.email === 'string' && typeof value.refreshToken === 'string'
        ? {
            email: value.email,
            refreshToken: value.refreshToken,
            ...(value.provider === 'microsoft' && { provider: value.provider }),
          }
        : null;
    } catch {
      return null;
    }
  }

  /** Every connected account: personal sync's first, then the others by address. */
  async list(): Promise<SpaceAccount[]> {
    const personal = await this.personal();
    const out: SpaceAccount[] = personal ? [personal] : [];
    const names = await readdir(this.folder).catch(() => [] as string[]);
    const others: SpaceAccount[] = [];
    for (const name of names.filter((each) => /\.(?:bin|account)$/.test(each)).sort()) {
      const account = await this.read(join(this.folder, name));
      if (account && !out.some((each) => keyOf(each) === keyOf(account))) others.push(account);
    }
    return [...out, ...others.sort((a, b) => a.email.localeCompare(b.email))];
  }

  async get(key: string): Promise<SpaceAccount | null> {
    return (
      (await this.list()).find((account) => keyOf(account) === key.trim().toLowerCase()) ?? null
    );
  }

  /**
   * A newly connected account, or one whose refresh token was replaced (Microsoft's is at every
   * renewal). Personal sync's own needs no file here.
   */
  add(account: SpaceAccount): Promise<void> {
    // All of it in its turn: a Disconnect asked while personal sync's is read comes after it.
    return this.inTurn(async () => {
      const personal = await this.personal();
      if (personal && keyOf(personal) === keyOf(account)) return;
      await this.write(account);
    });
  }

  /** Written here whatever personal sync has: it is about to let go of it (`stop-syncing`). */
  keep(account: SpaceAccount): Promise<void> {
    return this.inTurn(() => this.write(account));
  }

  /** A sign-in replaced by its provider: stored, unless the account was disconnected meanwhile. */
  async renew(account: SpaceAccount): Promise<boolean> {
    let known = false;
    await this.inTurn(async () => {
      known = (await this.get(keyOf(account))) !== null;
      if (known) await this.write(account);
    });
    return known;
  }

  private async write(account: SpaceAccount): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    await writeFileAtomic(
      join(this.folder, fileOf(keyOf(account))),
      await this.cipher.encrypt(JSON.stringify(account)),
      { tempDirectory: join(this.folder, 'tmp') },
    );
    await this.dropFirstName(keyOf(account));
  }

  private async dropFirstName(key: string): Promise<void> {
    const name = firstNameOf(key);
    if (name !== null) await removeFile(join(this.folder, name));
  }

  /** Quitting: what is still being stored or deleted. */
  async settled(): Promise<void> {
    await this.turn;
  }

  /** The account's file goes (personal sync's own copy is `SyncService`'s to forget). */
  remove(key: string): Promise<void> {
    return this.inTurn(() => this.erase(key));
  }

  private async erase(key: string): Promise<void> {
    await removeFile(join(this.folder, fileOf(key)));
    await this.dropFirstName(key);
  }
}
