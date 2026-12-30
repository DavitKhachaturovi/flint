import { listIdOf, readSpaceArchive, type SpaceBase, type ZipCodec } from '../spaces/index.js';

/**
 * D-224 Q5: whether a space's provider has a list, as a round here left it that ended after `since`. Your own drive's
 * copy goes only then. One that can't be read hasn't got it.
 */
export async function delivered(
  base: Pick<SpaceBase, 'read'>,
  codec: ZipCodec,
  listId: string,
  /** When the space's last round here ended (`SpaceStatus`), and the time it has to be after. */
  lastSync: number | null | undefined,
  since: number,
): Promise<boolean> {
  if (lastSync === null || lastSync === undefined || lastSync < since) return false;
  try {
    const synced = await base.read();
    if (!synced) return false;
    return [...readSpaceArchive(synced, codec).lists].some(
      ([name, text]) => listIdOf(name, text) === listId,
    );
  } catch {
    return false;
  }
}
