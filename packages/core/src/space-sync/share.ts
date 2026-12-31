import {
  FILES_MIME_TYPE,
  SPACE_MIME_TYPE,
  SpaceStoreError,
  writeFilesArchive,
  writeSpaceArchive,
  writeSpaceFile,
  type SpaceStore,
  type ZipCodec,
} from '../spaces/index.js';

/** A space's two files at its provider (D-190 Q8). */
export interface SpaceFiles {
  readonly fileId: string;
  readonly filesId: string;
}

/**
 * SPACE-05: a space's two files in an account's drive, empty but for its `space.json`; its first
 * round then uploads what its folder holds. The attachments' file first: the other one is what makes
 * it a space.
 */
export async function makeSpaceFiles(
  store: SpaceStore,
  { id, name }: { readonly id: string; readonly name: string },
  codec: ZipCodec,
): Promise<SpaceFiles> {
  const files = await store.create(
    `${name}.flintfiles`,
    FILES_MIME_TYPE,
    writeFilesArchive({ index: new Map(), data: new Map() }, codec),
  );
  const text = await store.create(
    `${name}.flintspace`,
    SPACE_MIME_TYPE,
    writeSpaceArchive(
      {
        lists: new Map(),
        meta: new Map([['space.json', writeSpaceFile({ id, name, extra: {} })]]),
      },
      codec,
    ),
  );
  return { fileId: text.id, filesId: files.id };
}

/** Whom a space was shared with, and whom the provider didn't share it with. */
export interface Shared {
  readonly shared: readonly string[];
  /** No account at the provider: nothing was shared with them. */
  readonly noAccount: readonly string[];
  /** An organisation's OneDrive didn't share with them (D-222): nothing was shared. */
  readonly outside: readonly string[];
}

/** Gives each address access to both files, without the provider's own e-mail (D-190 Q18). */
export async function shareSpaceWith(
  store: SpaceStore,
  { fileId, filesId }: { readonly fileId: string; readonly filesId?: string },
  addresses: readonly string[],
): Promise<Shared> {
  const shared: string[] = [];
  const noAccount: string[] = [];
  const outside: string[] = [];
  for (const address of addresses) {
    try {
      await store.share([fileId], address);
    } catch (error) {
      const problem = error instanceof SpaceStoreError ? error.problem : null;
      if (problem !== 'no-account' && problem !== 'outside') throw error;
      (problem === 'outside' ? outside : noAccount).push(address);
      continue;
    }
    if (filesId !== undefined) await store.share([filesId], address);
    shared.push(address);
  }
  return { shared, noAccount, outside };
}
