import { readMineFile, SpaceStoreError, type SpaceStore } from '../spaces/index.js';
import { decodeUtf8 } from '../sync/index.js';
import { readAccountKey } from './accounts.js';

/** A space your other devices have and this PC doesn't (D-190 Q23). */
export interface SpaceOffer {
  readonly space: string;
  readonly name: string;
  readonly account: string;
  readonly fileId: string;
  readonly filesId?: string;
  /** Your `.flintmine` for it. */
  readonly mineId: string;
  /** Yours alone (no one else is in it): it comes to your other devices by itself (D-195). */
  readonly own: boolean;
  /** Removed from this PC only: offered, and never brought back by itself. */
  readonly removed: boolean;
}

/**
 * What one of your `.flintmine` files offers (D-190 Q23, D-195): its space, when its files are still
 * there. `removed`: taken off this device before; null then, unless you made the space.
 */
export async function spaceOffer(
  store: SpaceStore,
  account: string,
  mine: { readonly fileId: string; readonly space: string },
  removed: boolean,
  now: Date,
): Promise<SpaceOffer | null> {
  const read = await store.read(mine.fileId);
  const file = readMineFile(decodeUtf8(read.content), mine.space, now);
  if (file.kind !== 'ok' || !file.file.about) return null;
  const { name, fileId, filesId } = file.file.about;
  // A space that ended (its files gone) is no offer.
  const asked = store.members(fileId);
  const owned = store.owned?.(fileId);
  // (Answered below; a failure of theirs is only news when the space is there.)
  asked.catch(() => undefined);
  owned?.catch(() => undefined);
  const there = await store.info(fileId).then(
    () => true,
    (error: unknown) => {
      if (error instanceof SpaceStoreError && error.problem === 'gone') return false;
      throw error;
    },
  );
  if (!there) return null;
  // Yours alone: no one else in it, and its owner is this account (a provider may name only the
  // owner of someone else's).
  const { address } = readAccountKey(account);
  const members = await asked;
  const mineToo = owned
    ? await owned
    : members.some((member) => member.owner && member.address.toLowerCase() === address);
  const own = mineToo && members.every((member) => member.owner);
  // One you left stays away; one you made, removed from this device only, can be added again.
  if (removed && !mineToo) return null;
  return {
    own,
    removed,
    space: mine.space,
    name,
    account,
    fileId,
    ...(filesId !== undefined && { filesId }),
    mineId: mine.fileId,
  };
}
