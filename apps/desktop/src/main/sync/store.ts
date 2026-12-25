/**
 * Google Drive sync's files on this PC (SYNC-01, D-161, docs/04 §7), in app data's `sync\`:
 * `state.json`, the merge bases in `base\`, and the account in `account.bin`, encrypted with
 * Electron's safeStorage (DPAPI on Windows). Never in the Flint folder.
 */
import { mkdir, readFile, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { SpaceProvider } from '@flint/core/spaces';
import { readState, type BaseStore, type SyncState } from '@flint/core/sync';
import { removeFile, writeFileAtomic } from '../storage/atomic.js';

export interface Account {
  readonly email: string;
  readonly refreshToken: string;
  /** Not said: Google's. */
  readonly provider?: SpaceProvider;
  /** A Microsoft account that lets Flint open its own folder only (D-197); not said: all its files. */
  readonly access?: 'own';
}

/** An account as it was stored, by any version; null when it isn't one. */
export function readAccount(text: string): Account | null {
  const value = JSON.parse(text) as Partial<Account> | null;
  if (typeof value?.refreshToken !== 'string' || typeof value.email !== 'string') return null;
  const { email, refreshToken } = value;
  if (value.provider !== 'microsoft') return { email, refreshToken };
  return {
    email,
    refreshToken,
    provider: 'microsoft',
    ...(value.access === 'own' && { access: 'own' }),
  };
}

/** What encrypts the account (`signInCipher`; a plain stand-in in tests). It rejects when it can't. */
export interface Cipher {
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

/** A list ID as a file name (IDs are `[A-Za-z0-9_-]`, but a file name must never escape the folder). */
function safeName(id: string): string {
  return encodeURIComponent(id).replace(/\./g, '%2E');
}

export class SyncStore {
  readonly folder: string;
  private readonly cipher: Cipher;

  constructor(folder: string, cipher: Cipher) {
    this.folder = folder;
    this.cipher = cipher;
  }

  private get statePath(): string {
    return join(this.folder, 'state.json');
  }

  /** (Not `account.bin` for Microsoft's: a Flint from before D-197 would offer it to Google.) */
  private accountPath(provider: SpaceProvider = 'google'): string {
    return join(this.folder, provider === 'microsoft' ? 'account.microsoft' : 'account.bin');
  }

  /** Temporary files beside the state, on the same volume (atomic writes, DATA-01). */
  private get temp(): { readonly tempDirectory: string } {
    return { tempDirectory: join(this.folder, 'tmp') };
  }

  private get baseFolder(): string {
    return join(this.folder, 'base');
  }

  async readState(): Promise<SyncState> {
    return readState(await readFile(this.statePath, 'utf8').catch(() => null));
  }

  async writeState(state: SyncState): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    await writeFileAtomic(this.statePath, JSON.stringify(state, null, 2), this.temp);
  }

  /**
   * The account your own lists sync with: the one of the place the state is about. So the state's
   * own file is what switches this PC from one to the other (D-197).
   */
  async readAccount(): Promise<Account | null> {
    const { provider } = await this.readState();
    try {
      const account = readAccount(
        await this.cipher.decrypt(await readFile(this.accountPath(provider))),
      );
      return (account?.provider ?? 'google') === provider ? account : null;
    } catch {
      return null;
    }
  }

  async writeAccount(account: Account): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    await writeFileAtomic(
      this.accountPath(account.provider),
      await this.cipher.encrypt(JSON.stringify(account)),
      this.temp,
    );
  }

  /** The sign-in of the place your lists left. */
  async dropAccount(provider: SpaceProvider): Promise<void> {
    await removeFile(this.accountPath(provider));
  }

  /** Disconnect: the account, the state and the bases go; nothing in the Flint folder or Drive. */
  async forget(): Promise<void> {
    // The sign-in for certain (it throws when it can't): Flint must not go on with it later.
    await removeFile(this.accountPath('google'));
    await removeFile(this.accountPath('microsoft'));
    // Without the sign-in these are only left-overs, and the next connection starts them afresh.
    await removeFile(this.statePath).catch(() => undefined);
    await this.forgetBases().catch(() => undefined);
  }

  /** Forgets what was synced (a new folder), keeping the account. */
  async forgetBases(): Promise<void> {
    await rm(this.baseFolder, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }

  readonly bases: BaseStore = {
    get: async (id) =>
      readFile(join(this.baseFolder, `${safeName(id)}.md`), 'utf8').catch(() => null),
    set: async (id, text) => {
      await mkdir(this.baseFolder, { recursive: true });
      await writeFileAtomic(join(this.baseFolder, `${safeName(id)}.md`), text, this.temp);
    },
    delete: async (id) => {
      await unlink(join(this.baseFolder, `${safeName(id)}.md`)).catch(() => undefined);
    },
  };
}
