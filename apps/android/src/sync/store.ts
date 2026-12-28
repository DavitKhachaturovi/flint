import { readState, type BaseStore, type SyncState } from '@flint/core/sync';
import { readText, type FlintFiles } from '../workspace/files';

/** An ID as a file name: it must never lead out of the folder. */
const safe = (id: string): string => encodeURIComponent(id).replace(/\./g, '%2E');

/**
 * What sync remembers on this phone (docs/04 §7, §8), in `sync/` beside the Flint folder:
 * `state.json`, the merge bases, and which Google account it is. No sign-in is kept: Google Play
 * services has it (docs/05 §8).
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

  /** The connected account's address. */
  async readAccount(): Promise<string | null> {
    try {
      const value: unknown = JSON.parse((await readText(this.files, 'account.json')) ?? 'null');
      const email = (value as { email?: unknown } | null)?.email;
      return typeof email === 'string' && email !== '' ? email : null;
    } catch {
      return null;
    }
  }

  writeAccount(email: string): Promise<void> {
    return this.files.write('account.json', JSON.stringify({ email }));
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
