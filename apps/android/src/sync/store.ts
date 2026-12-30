import { readState, type BaseStore, type SyncState } from '@flint/core/sync';
import type { SyncAccount, SyncProvider } from './service';
import { readText, type FlintFiles } from '../workspace/files';

/** An ID as a file name: it must never lead out of the folder. */
const safe = (id: string): string => encodeURIComponent(id).replace(/\./g, '%2E');

/**
 * What sync remembers on this phone (docs/04 §7, §8), in `sync/` beside the Flint folder:
 * `state.json`, the merge bases, and which account it is. No sign-in is here: Google Play services
 * has Google's, and Microsoft's is in the phone's safe (docs/05 §8, D-223).
 */
export class SyncStore {
  private readonly files: FlintFiles;

  constructor(files: FlintFiles) {
    this.files = files;
  }

  async readState(): Promise<SyncState> {
    return readState(await readText(this.files, 'state.json'));
  }

  writeState(state: SyncState): Promise<void> {
    return this.files.write('state.json', JSON.stringify(state, null, 2));
  }

  /** The addresses by place: two of them only while a move is written down. */
  private async accounts(): Promise<Partial<Record<SyncProvider, string>>> {
    try {
      const value = JSON.parse((await readText(this.files, 'account.json')) ?? 'null') as Record<
        string,
        unknown
      > | null;
      const address = (key: string): string | undefined => {
        const email = value?.[key];
        return typeof email === 'string' && email !== '' ? email : undefined;
      };
      // (`email`: from before OneDrive, 1.2.0 and older.)
      const [google, microsoft] = [address('google') ?? address('email'), address('microsoft')];
      return { ...(google && { google }), ...(microsoft && { microsoft }) };
    } catch {
      return {};
    }
  }

  /** The connected account: the one at the place the state is about. */
  async readAccount(): Promise<SyncAccount | null> {
    const { provider } = await this.readState();
    const email = (await this.accounts())[provider];
    return email === undefined ? null : { provider, email };
  }

  async writeAccount({ provider, email }: SyncAccount): Promise<void> {
    const accounts = { ...(await this.accounts()), [provider]: email };
    await this.files.write('account.json', JSON.stringify(accounts));
  }

  /** The place your lists left. */
  async dropAccount(provider: SyncProvider): Promise<void> {
    const accounts = await this.accounts();
    delete accounts[provider];
    await this.files.write('account.json', JSON.stringify(accounts));
  }

  /** Disconnected: nothing in the Flint folder or in Drive changes. */
  async forget(): Promise<void> {
    await this.files.remove('account.json');
    await this.files.remove('state.json');
    await this.forgetBases();
  }

  async forgetBases(): Promise<void> {
    for (const { name, directory } of await this.files.list('base'))
      if (!directory) await this.files.remove(`base/${name}`);
  }

  readonly bases: BaseStore = {
    get: (id) => readText(this.files, `base/${safe(id)}.md`),
    set: (id, text) => this.files.write(`base/${safe(id)}.md`, text),
    delete: (id) => this.files.remove(`base/${safe(id)}.md`),
  };
}
