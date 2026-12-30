import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FakeSpaceStore,
  readSpaceArchive,
  spaceRound,
  writeSpaceArchive,
  type SpaceStore,
} from '@flint/core/spaces';
import type { ListsMergeContext } from '@flint/core/sync';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Workspace } from '../capture/workspace.js';
import { prepareFlintFolder } from '../storage/flint-folder.js';
import { FolderSpace, SpaceAttachments, SpaceFolderError } from './local-space.js';
import { spaceCodec } from './platform.js';
import { SpaceData, spaceDataFolder } from './space-data.js';

/**
 * SPACE-02 (D-190, docs/04 §9): a space's sync round on real folders. Alex's and Sam's PCs each
 * hold the space `Home` in their Flint folder; rounds go through a fake provider. Nothing is ever
 * written over a change made here, and a file that can't be read stops the round, never deletes.
 */
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'flint-space-round-'));
});
const opened: Workspace[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((workspace) => workspace.settled()));
  await rm(root, { recursive: true, force: true });
});

const SPACE = 's-home1';
const spaceJson = `${JSON.stringify({ flint: 1, id: SPACE, name: 'Home' }, null, 2)}\n`;
const list = (id: string, body: string): string =>
  `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n${body}`;
const context = (device: string): ListsMergeContext => ({
  mineDevice: device,
  theirsDevice: () => 'OTHER-PC',
  when: () => '10 Mar 09:00',
  touched: () => null,
  isTaken: () => false,
});

/** A member's PC: a Flint folder holding the space, its app data, and its round. */
async function pc(name: string, address: string, cloud: FakeSpaceStore, fileId: string) {
  const folder = join(root, name, 'Flint');
  await prepareFlintFolder(folder, {});
  const space = join(folder, 'Spaces', 'Home');
  await mkdir(join(space, '.flint'), { recursive: true });
  await writeFile(join(space, '.flint', 'space.json'), spaceJson);
  const workspace = await Workspace.open(folder, join(root, name, 'ui-state.json'));
  opened.push(workspace);
  const data = new SpaceData(spaceDataFolder(join(root, name, 'app'), SPACE));
  const busy = new Set<string>();
  const local = new FolderSpace({
    workspace: () => workspace,
    space: SPACE,
    busy: (id) => busy.has(id),
    meta: data,
    member: () => Promise.resolve(address),
  });
  const store: SpaceStore = cloud.as(address);
  const round = () =>
    spaceRound({
      store,
      fileId,
      local,
      base: data,
      codec: spaceCodec,
      context: context(name),
      member: address,
    });
  const file = (list: string) => readFile(join(space, `${list}.md`), 'utf8');
  /** A change by another program (or Flint's editor): the file written, the workspace told. */
  const edit = async (list: string, text: string) => {
    await writeFile(join(space, `${list}.md`), text);
    await workspace.syncWritten(join(space, `${list}.md`));
  };
  return { workspace, space, data, local, round, file, edit, busy };
}

async function members() {
  const cloud = new FakeSpaceStore();
  const owner = cloud.as('alex@example.com');
  const { id } = await owner.create(
    'Home.flintspace',
    'application/vnd.flintnotes.space',
    writeSpaceArchive({ lists: new Map(), meta: new Map([['space.json', spaceJson]]) }, spaceCodec),
  );
  await owner.share([id], 'sam@example.com');
  const alex = await pc('ALEX-PC', 'alex@example.com', cloud, id);
  const sam = await pc('SAM-PC', 'sam@example.com', cloud, id);
  return { cloud, id, alex, sam };
}

describe('a space round on real folders (SPACE-02)', () => {
  it('a list goes up from one PC and arrives on the other, the workspace seeing it', async () => {
    const { alex, sam } = await members();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.round();
    const report = await sam.round();
    expect(report.created).toEqual(['Groceries']);
    expect(await sam.file('Groceries')).toBe(list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    expect(sam.workspace.spaceOfList('gro1')).toBe(SPACE);
    // The base and the round's state are in app data, never in the Flint folder.
    expect(await readdir(sam.data.folder)).toEqual(expect.arrayContaining(['base', 'round.json']));
  });

  it('your pin stays on your PC; the others get the task without it', async () => {
    const { alex, sam, cloud, id } = await members();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.round();
    await sam.round();
    await sam.edit(
      'Groceries',
      list('gro1', '- [ ] Eggs [pinned:: true] [id:: eg01]\n- [ ] Milk [id:: mi01]\n'),
    );
    await sam.round();
    const shared = readSpaceArchive(cloud.content(id) ?? new Uint8Array(), spaceCodec);
    expect(shared.lists.get('Groceries')).not.toContain('pinned');
    await alex.round();
    expect(await alex.file('Groceries')).toBe(
      list('gro1', '- [ ] Eggs [id:: eg01]\n- [ ] Milk [id:: mi01]\n'),
    );
    expect(await sam.file('Groceries')).toContain('[pinned:: true]');
  });

  it('renames, deletes and tasks others deleted reach the other PC through its Trash', async () => {
    const { alex, sam } = await members();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n- [ ] Milk [id:: mi01]\n'));
    await alex.edit('Flat', list('fla1', '- [ ] Fix tap [id:: ta01]\n'));
    await alex.round();
    await sam.round();
    await alex.workspace.renameList('gro1', 'Shopping', new Date());
    await alex.edit('Shopping', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.workspace.deleteList('fla1', new Date());
    await alex.round();
    const report = await sam.round();
    expect(report.renamed).toEqual([['Groceries', 'Shopping']]);
    expect(report.trashed).toEqual(['Flat']);
    expect(report.trashedTasks).toEqual([['Shopping', 'mi01']]);
    expect(await sam.file('Shopping')).toBe(list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    const trash = await readdir(join(sam.space, '.flint', 'trash'));
    expect(trash.some((name) => name.endsWith('-Flat.md'))).toBe(true);
    expect(trash.some((name) => name.endsWith('-task-mi01.md'))).toBe(true);
    // The deleted list is Undo-able on Sam's PC, as any delete.
    expect(sam.workspace.spaceOfList('fla1')).toBe('personal');
    await sam.workspace.undoLast(new Date());
    expect(sam.workspace.spaceOfList('fla1')).toBe(SPACE);
  });

  it('a list edited here during the round is never written over; the next round merges it', async () => {
    const { alex, sam, cloud } = await members();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.round();
    await sam.round();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n- [ ] Tea [id:: te01]\n'));
    await alex.round();
    // Sam types while the round is uploading.
    const typed = list('gro1', '- [ ] Eggs [id:: eg01]\n- [ ] Jam [id:: ja01]\n');
    cloud.beforeWrite = () => {
      cloud.beforeWrite = null;
      void sam.edit('Groceries', typed);
    };
    await sam.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n- [ ] Bread [id:: br01]\n'));
    const first = await sam.round();
    expect(first.skipped).toEqual(['Groceries']);
    expect(await sam.file('Groceries')).toBe(typed);
    await sam.round();
    const merged = await sam.file('Groceries');
    for (const task of ['Eggs', 'Tea', 'Jam']) expect(merged).toContain(task);
  });

  it('a note being typed in (nothing saved yet) waits for the next round', async () => {
    const { alex, sam } = await members();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.round();
    await sam.round();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n- [ ] Tea [id:: te01]\n'));
    await alex.round();
    sam.busy.add('gro1');
    expect((await sam.round()).skipped).toEqual(['Groceries']);
    expect(await sam.file('Groceries')).not.toContain('Tea');
    sam.busy.clear();
    await sam.round();
    expect(await sam.file('Groceries')).toContain('Tea');
  });

  it('a file that reads empty (another program writing it) stops the round: nothing deleted', async () => {
    const { alex, sam, cloud, id } = await members();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.round();
    await sam.round();
    await writeFile(join(sam.space, 'Groceries.md'), '');
    await expect(sam.round()).rejects.toBeInstanceOf(SpaceFolderError);
    const shared = readSpaceArchive(cloud.content(id) ?? new Uint8Array(), spaceCodec);
    expect([...shared.lists.keys()]).toEqual(['Groceries']);
  });

  it('a new list never replaces a file of the same name; a rename never lands on one', async () => {
    const { sam } = await members();
    await sam.local.lists();
    await sam.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await expect(sam.local.create('groceries', list('gro2', ''))).rejects.toMatchObject({
      problem: 'taken',
    });
    await sam.edit('Flat', list('fla1', '- [ ] Fix tap [id:: ta01]\n'));
    await sam.local.lists();
    await expect(sam.local.rename('Flat', 'GROCERIES')).rejects.toMatchObject({ problem: 'taken' });
    expect(await sam.file('Groceries')).toBe(list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    // Only the case changing: the same file, renamed in place.
    await sam.local.rename('Flat', 'flat');
    expect(await readdir(sam.space)).toContain('flat.md');
  });

  it('a space name from another member travels; their space ID never replaces ours', async () => {
    const { sam } = await members();
    await sam.local.writeMeta(
      'space.json',
      JSON.stringify({ flint: 1, id: 's-other', name: 'Not ours' }),
    );
    expect(sam.workspace.spaces().find((space) => space.id === SPACE)?.name).toBe('Home');
    await sam.local.writeMeta('space.json', JSON.stringify({ flint: 1, id: SPACE, name: 'Flat' }));
    expect(sam.workspace.spaces().find((space) => space.id === SPACE)?.name).toBe('Flat');
  });

  it('attachments from a space: plain names only, never over a file, marked as from the internet', async () => {
    const { sam } = await members();
    const marked: string[] = [];
    const files = new SpaceAttachments(
      () => sam.space,
      (path) => {
        marked.push(path);
        return Promise.resolve();
      },
    );
    await files.write('20260310-ab12.png', new TextEncoder().encode('png'));
    expect(await readFile(join(sam.space, 'attachments', '20260310-ab12.png'), 'utf8')).toBe('png');
    // Marked before it was put in place (the review's 7), then in place.
    expect(marked[0]).toMatch(/\.new$/);
    expect(marked.at(-1)).toBe(join(sam.space, 'attachments', '20260310-ab12.png'));
    await expect(
      files.write('20260310-AB12.PNG', new TextEncoder().encode('other')),
    ).rejects.toMatchObject({ problem: 'taken' });
    expect(await readFile(join(sam.space, 'attachments', '20260310-ab12.png'), 'utf8')).toBe('png');
    for (const name of ['../Groceries.md', 'desktop.ini', 'evil.library-ms', '.hidden.png']) {
      await expect(files.write(name, new Uint8Array(1))).rejects.toMatchObject({
        problem: 'taken',
      });
      expect(await files.read(name)).toBeNull();
    }
  });

  it('the review’s 11: a rename onto another Unicode form of a name never replaces that file', async () => {
    const { sam } = await members();
    const composed = 'Caf\u00e9';
    const decomposed = 'Cafe\u0301';
    await sam.edit(composed, list('caf1', '- [ ] Beans [id:: be01]\n'));
    await sam.edit(decomposed, list('caf2', '- [ ] Milk [id:: mi02]\n'));
    const names = await readdir(sam.space);
    // NTFS keeps both forms as two files (when the drive doesn't, there is nothing to test).
    if (!names.includes(`${composed}.md`) || !names.includes(`${decomposed}.md`)) return;
    await sam.local.lists();
    await expect(sam.local.rename(composed, decomposed)).rejects.toMatchObject({
      problem: 'taken',
    });
    expect(await sam.file(decomposed)).toBe(list('caf2', '- [ ] Milk [id:: mi02]\n'));
  });

  it('a group made in the space on one PC appears in the other’s sidebar (SPACE-02)', async () => {
    const { alex, sam } = await members();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.edit('Flat', list('fla1', '- [ ] Fix tap [id:: ta01]\n'));
    await alex.round();
    await sam.round();
    await alex.workspace.applySyncGroups(
      [{ id: 'g-home', name: 'Home jobs', lists: ['fla1'] }],
      [],
      SPACE,
    );
    await alex.round();
    await sam.round();
    expect(sam.workspace.syncGroups(SPACE)).toEqual([
      { id: 'g-home', name: 'Home jobs', lists: ['fla1'] },
    ]);
    // Personal's sidebar is untouched.
    expect(sam.workspace.syncGroups()).toEqual([]);
  });

  it('who created and who changed a task travel with it; arriving isn’t changing (D-190 Q12)', async () => {
    const { alex, sam } = await members();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    // Two lists arrive in one round: writing the second makes the workspace see the first's tasks.
    await alex.edit('Flat', list('fla1', '- [ ] Fix tap [id:: ta01]\n'));
    // As Flint does for a task made in it (one written by another program is seen a change later).
    alex.workspace.meta.seen(['eg01', 'ta01'], new Date(Date.now() - 10 * 60_000));
    await alex.round();
    await sam.round();
    expect(sam.workspace.meta.get('eg01')).toMatchObject({
      createdPerson: 'alex@example.com',
      touchedPerson: 'alex@example.com',
    });
    // Sam's arrival is no change of his: Alex's next rounds keep Alex as the last to change it.
    await sam.round();
    await alex.round();
    expect(alex.workspace.meta.get('eg01')?.touchedPerson).toBe('alex@example.com');
    // Sam changes it later: Alex's PC says so.
    await sam.edit('Groceries', list('gro1', '- [x] Eggs [id:: eg01]\n'));
    sam.workspace.meta.touch(['eg01'], new Date(Date.now() + 5 * 60_000));
    await sam.round();
    await alex.round();
    expect(alex.workspace.meta.get('eg01')).toMatchObject({
      createdPerson: 'alex@example.com',
      touchedPerson: 'sam@example.com',
    });
  });
});

describe('a list moved out, during its Undo (D-190 Q15, the S3 review)', () => {
  it('a round waits while it can still be undone: the list never reads as deleted for everyone', async () => {
    const { alex, sam } = await members();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n'));
    await alex.round();
    await sam.round();
    // Moved out, its Undo still offered: recorded only once that is gone.
    await alex.data.writeUnsharing(new Map([['gro1', Date.now() + 60_000]]));
    await alex.workspace.moveToSpace('gro1', 'personal', new Date());
    await expect(alex.round()).rejects.toMatchObject({ problem: 'waiting' });
    await sam.round();
    expect(await sam.file('Groceries')).toContain('Eggs');
    // Undone: the list is back and nothing is recorded. The waiting move is kept until its time is
    // up (a round under way as a list leaves still sees it here: D-224's review), then forgotten.
    await alex.workspace.moveToSpace('gro1', SPACE, new Date());
    await alex.round();
    expect(await alex.data.readMeta('removed.json')).toBeNull();
    expect((await alex.data.readUnsharing()).size).toBe(1);
    await alex.data.writeUnsharing(new Map([['gro1', Date.now() - 1]]));
    await alex.round();
    expect((await alex.data.readUnsharing()).size).toBe(0);
    expect(await alex.data.readMeta('removed.json')).toBeNull();
  });
});

describe('a list you took out on another device (D-224 Q5)', () => {
  const PLANS = list('gro1', '- [ ] Eggs [id:: eg01]\n');
  /** Alex's laptop took Groceries out of Home; their PC and Sam's hear of it. */
  const takenOut = async () => {
    const { cloud, id, alex, sam } = await members();
    const laptop = await pc('ALEX-LAPTOP', 'alex@example.com', cloud, id);
    await alex.edit('Groceries', PLANS);
    for (const each of [alex, laptop, sam]) await each.round();
    await laptop.data.writeUnsharing(new Map([['gro1', Date.now() - 1]]));
    await laptop.workspace.moveToSpace('gro1', 'personal', new Date());
    for (const each of [laptop, alex, sam]) await each.round();
    const made = await alex.workspace.createSpace('Work', 's-work1');
    if (!made.ok) throw new Error(made.problem);
    /** What the space it went to brings to Alex's PC. */
    const arrives = async (text: string) => {
      const path = join(root, 'ALEX-PC', 'Flint', 'Spaces', 'Work', 'Groceries.md');
      await writeFile(path, text);
      await alex.workspace.syncWritten(path);
    };
    return { alex, sam, arrives };
  };

  it('its copy goes to the Trash once the list is where it went; the others keep theirs', async () => {
    const { alex, sam, arrives } = await takenOut();
    await alex.round();
    expect(await alex.file('Groceries')).toBe(PLANS);
    await arrives(PLANS);
    await alex.round();
    await expect(alex.file('Groceries')).rejects.toThrow();
    const trash = await readdir(join(alex.space, '.flint', 'trash'));
    expect(trash.filter((name) => name.includes('Groceries'))).toHaveLength(1);
    expect((await alex.data.readDetached()).size).toBe(0);
    await sam.round();
    expect(await sam.file('Groceries')).toBe(PLANS);
  });

  it('a copy that says more than the moved list stays, and one being typed in waits', async () => {
    const { alex, arrives } = await takenOut();
    await alex.edit('Groceries', list('gro1', '- [ ] Eggs [id:: eg01]\n- [ ] Tea [id:: te01]\n'));
    await arrives(PLANS);
    await alex.round();
    expect(await alex.file('Groceries')).toContain('Tea');
    await alex.edit('Groceries', PLANS);
    alex.busy.add(alex.workspace.listAt(join(alex.space, 'Groceries.md')) ?? '');
    await alex.round();
    expect(await alex.file('Groceries')).toBe(PLANS);
    alex.busy.clear();
    await alex.round();
    await expect(alex.file('Groceries')).rejects.toThrow();
  });
});
