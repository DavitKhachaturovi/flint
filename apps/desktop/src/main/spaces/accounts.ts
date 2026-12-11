/**
 * SPACE-10 (Davit's decision 5, docs/04 §9): the accounts spaces can live with, several at once.
 * Personal sync's account stays where it is (`sync\account.bin`: moving it could sign you out,
 * Proposed) and is listed first; every other account is its own file in app data's `accounts\`,
 * encrypted as personal sync's is (Electron's safeStorage). Never in the Flint folder.
 */
import { mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from '../storage/atomic.js';
import type { Account, Cipher } from '../sync/store.js';

/** An address as a file name (never a path out of the folder). */
const fileOf = (email: string): string =>
  `${encodeURIComponent(email.trim().toLowerCase()).replace(/\./g, '%2E')}.bin`;

export class AccountStore {
  private readonly folder: string;
  private readonly cipher: Cipher;
  private readonly personal: () => Promise<Account | null>;

  constructor(folder: string, cipher: Cipher, personal: () => Promise<Account | null>) {
    this.folder = folder;
    this.cipher = cipher;
    this.personal = personal;
  }

  private async read(path: string): Promise<Account | null> {
    try {
      const value = JSON.parse(this.cipher.decrypt(await readFile(path))) as Partial<Account>;
      return typeof value.email === 'string' && typeof value.refreshToken === 'string'
        ? { email: value.email, refreshToken: value.refreshToken }
        : null;
    } catch {
      return null;
    }
  }

  /** Every connected account: personal sync's first, then the others by address. */
  async list(): Promise<Account[]> {
    const personal = await this.personal();
    const out: Account[] = personal ? [personal] : [];
    const names = await readdir(this.folder).catch(() => [] as string[]);
    const others: Account[] = [];
    for (const name of names.filter((each) => each.endsWith('.bin')).sort()) {
      const account = await this.read(join(this.folder, name));
      if (account && !out.some((each) => same(each.email, account.email))) others.push(account);
    }
    return [...out, ...others.sort((a, b) => a.email.localeCompare(b.email))];
  }

  async get(email: string): Promise<Account | null> {
    return (await this.list()).find((account) => same(account.email, email)) ?? null;
  }

  /** A newly connected account (personal sync's own needs no file here). */
  async add(account: Account): Promise<void> {
    const personal = await this.personal();
    if (personal && same(personal.email, account.email)) return;
    await mkdir(this.folder, { recursive: true });
    await writeFileAtomic(
      join(this.folder, fileOf(account.email)),
      this.cipher.encrypt(JSON.stringify(account)),
      { tempDirectory: join(this.folder, 'tmp') },
    );
  }

  /** Disconnect: the account's file goes (personal sync's is Settings → Sync's to disconnect). */
  async remove(email: string): Promise<void> {
    await unlink(join(this.folder, fileOf(email))).catch(() => undefined);
  }
}

function same(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}
