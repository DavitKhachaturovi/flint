/**
 * One `compat.json` for a place (SYNC-01, D-199). Google takes two of one name (PCs that made it in
 * the same moment), and its listing may leave out the older one for a while, so a mark that your
 * lists moved can be in the newer one, where nobody looks once the older one is listed too.
 */
import { LEFT_AFTER_MS, readMoved, SYNC_VERSION, type CompatFile } from './compat.js';
import { metaOf, type Drive, type RemoteFile } from './drive.js';
import { decodeUtf8, encodeUtf8 } from './utf8.js';

const COMPAT = 'compat.json';

/**
 * The files of a place as listed, with one `compat.json`: a mark in another one is taken over by the
 * oldest, unless a device synced there long after it, and then the other one goes to the trash. A
 * claim ("being filled") counts only in the oldest: the device that made it sees that it isn't held,
 * and one left behind goes. All by the provider's clock: a device's may be hours off. An oldest one
 * of a newer Flint is not for this one to change.
 */
export async function oneCompat(
  drive: Drive,
  files: readonly RemoteFile[],
  device: string,
): Promise<RemoteFile[]> {
  const oldest = metaOf(files, COMPAT);
  const others = files.filter(
    ({ id, kind, flintId }) => kind === 'meta' && flintId === COMPAT && id !== oldest?.id,
  );
  if (!oldest || others.length === 0) return [...files];
  const read = async (file: RemoteFile): Promise<Partial<CompatFile> | null> => {
    try {
      return JSON.parse(decodeUtf8(await drive.read(file))) as Partial<CompatFile> | null;
    } catch (error) {
      // (No JSON: it says nothing, and stays.)
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  };
  const compat = await read(oldest);
  if (!compat || Number(compat.sync) > SYNC_VERSION) return [...files];
  let kept = oldest;
  const gone = new Set<string>();
  for (const file of others) {
    const other = await read(file);
    if (!other || !(Number(other.sync) <= SYNC_VERSION)) continue;
    // (Brought up to date while its device copies.)
    if (other.filling && file.modifiedTime >= oldest.modifiedTime - LEFT_AFTER_MS) continue;
    const mark = other.filling ? null : readMoved(other);
    const late = mark !== null && mark.at > oldest.modifiedTime - LEFT_AFTER_MS;
    if (late && !compat.filling && !readMoved(compat)) {
      const { raisedBy = null } = other;
      Object.assign(compat, { flint: 1, sync: SYNC_VERSION, raisedBy, moved: mark });
      const content = encodeUtf8(JSON.stringify(compat, null, 2));
      kept = await drive.update(kept, content, { device, expect: kept.revision });
    }
    await drive.trash(file);
    gone.add(file.id);
  }
  return files.flatMap((file) => (gone.has(file.id) ? [] : [file.id === kept.id ? kept : file]));
}
