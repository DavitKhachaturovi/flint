import {
  readSpaceArchive,
  readSpaceFile,
  readSpaceGroups,
  SpaceStoreError,
  type SpaceMember,
  type SpaceStore,
  type ZipCodec,
} from '../spaces/index.js';
import { GraphError } from '../microsoft/index.js';
import { isTaskList } from '../sync/index.js';
import { readAccountKey } from './accounts.js';

/** The two files a join link names (SPACE-06). */
export interface InvitedFiles {
  readonly spaceFile: string;
  readonly filesFile: string;
}

/** What an invited space holds, looked at before joining (SPACE-06): nothing is made here yet. */
export interface InvitedSpace {
  readonly id: string;
  readonly name: string;
  /** Whose account holds its files; null when the provider doesn't say. */
  readonly by: string | null;
  /** The others in it, without this account and the holder, by name. */
  readonly with: readonly string[];
  readonly lists: number;
  readonly notes: number;
  readonly groups: number;
  /** Its pictures and files, in bytes. */
  readonly filesSize: number;
  /** Both files together, in bytes. */
  readonly size: number;
  readonly members: readonly SpaceMember[];
}

export class NotASpace extends Error {
  constructor() {
    super('That isn’t a Flint space');
    this.name = 'NotASpace';
  }
}

/** Only one of the two files can be opened: Google's page was left with one of them picked. */
export class OneFileOnly extends Error {
  constructor() {
    super('Only one of the space’s two files can be opened');
    this.name = 'OneFileOnly';
  }
}

/** OneDrive's answers to an account that can never open the file. */
const refusedAccount = (error: unknown): boolean =>
  error instanceof SpaceStoreError &&
  error.cause instanceof GraphError &&
  (error.cause.status === 400 || error.cause.status === 403);

/** `no-access`: not shared with this account (or gone); `signed-out`: sign in again. */
export type JoinRefusal = 'no-access' | 'signed-out' | 'other';

/**
 * Why an account couldn't open an invited space. A work account asking for a file in a personal
 * OneDrive gets 400, not 404 (found in Davit's test, 23 Dec 2026); 403: shared, but not with this
 * account. Only here: a space that syncs is never taken for gone because of either.
 */
export function refusalOf(error: unknown): JoinRefusal {
  const problem = error instanceof SpaceStoreError ? error.problem : null;
  if (problem === 'gone' || refusedAccount(error)) return 'no-access';
  return problem === 'auth' ? 'signed-out' : 'other';
}

/** Reads and checks an invited space with one account (D-190 Q11: it comes from someone else). */
export async function lookAtInvited(
  store: SpaceStore,
  account: string,
  { spaceFile, filesFile }: InvitedFiles,
  codec: ZipCodec,
): Promise<InvitedSpace> {
  const there = store.info(filesFile);
  there.catch(() => undefined);
  const read = await store.read(spaceFile).catch(async (error: unknown) => {
    if (refusalOf(error) !== 'no-access') throw error;
    const other = await there.then(
      () => true,
      () => false,
    );
    throw other ? new OneFileOnly() : error;
  });
  const archive = readSpaceArchive(read.content, codec);
  const file = readSpaceFile(archive.meta.get('space.json') ?? null);
  if (!file) throw new NotASpace();
  const files = await there.catch((error: unknown) => {
    throw refusalOf(error) === 'no-access' ? new OneFileOnly() : error;
  });
  const members = await store.members(spaceFile).catch(() => []);
  const own = readAccountKey(account).address;
  const lists = [...archive.lists.values()].filter(isTaskList).length;
  return {
    id: file.id,
    name: file.name,
    by: members.find((member) => member.owner)?.name ?? null,
    with: members
      .filter((member) => !member.owner && member.address.toLowerCase() !== own)
      .map((member) => member.name),
    lists,
    notes: archive.lists.size - lists,
    groups: readSpaceGroups(archive.meta.get('groups.json')).length,
    filesSize: files.size,
    size: read.ref.size + files.size,
    members,
  };
}
