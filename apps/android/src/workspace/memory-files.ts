import type { FileEntry, FileRead, FlintFiles } from './files';

/** A Flint folder in memory, for tests: what is in it, and writes that fail when asked to. */
export class MemoryFiles implements FlintFiles {
  readonly texts = new Map<string, string>();
  readonly bytes = new Map<string, Uint8Array>();
  /** Paths whose next writes fail (a full phone). */
  readonly failing = new Set<string>();
  readonly notText = new Set<string>();
  private clock = 0;
  private readonly times = new Map<string, number>();

  constructor(texts: Readonly<Record<string, string>> = {}) {
    for (const [path, text] of Object.entries(texts)) this.set(path, text);
  }

  set(path: string, text: string): void {
    this.texts.set(path, text);
    this.times.set(path, ++this.clock);
  }

  list(path: string): Promise<readonly FileEntry[]> {
    const prefix = path === '' ? '' : `${path}/`;
    const found = new Map<string, FileEntry>();
    for (const file of [...this.texts.keys(), ...this.bytes.keys()]) {
      if (!file.startsWith(prefix)) continue;
      const [name = '', ...rest] = file.slice(prefix.length).split('/');
      found.set(name, {
        name,
        directory: rest.length > 0,
        modified: this.times.get(file) ?? 0,
      });
    }
    return Promise.resolve([...found.values()]);
  }

  read(path: string): Promise<FileRead> {
    if (this.notText.has(path)) return Promise.resolve({ kind: 'not-utf8' });
    const text = this.texts.get(path);
    return Promise.resolve(text === undefined ? { kind: 'missing' } : { kind: 'text', text });
  }

  write(path: string, text: string): Promise<void> {
    if (this.failing.has(path)) return Promise.reject(new Error('no space left'));
    this.set(path, text);
    return Promise.resolve();
  }

  readBytes(path: string): Promise<Uint8Array | null> {
    return Promise.resolve(this.bytes.get(path) ?? null);
  }

  writeBytes(path: string, content: Uint8Array): Promise<void> {
    if (this.failing.has(path)) return Promise.reject(new Error('no space left'));
    this.bytes.set(path, content);
    this.times.set(path, ++this.clock);
    return Promise.resolve();
  }

  size(path: string): Promise<number | null> {
    return Promise.resolve(this.bytes.get(path)?.length ?? null);
  }

  rename(from: string, to: string): Promise<void> {
    const text = this.texts.get(from);
    if (text === undefined) return Promise.reject(new Error('not there'));
    if (from !== to && this.texts.has(to)) return Promise.reject(new Error('taken'));
    this.texts.delete(from);
    this.set(to, text);
    return Promise.resolve();
  }

  remove(path: string): Promise<void> {
    this.texts.delete(path);
    this.bytes.delete(path);
    return Promise.resolve();
  }
}
