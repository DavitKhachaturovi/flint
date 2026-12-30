/** SYNC-01 (D-197): what only OneDrive's rules bring up, on the fake Drive that follows them. */
import { describe, expect, it } from 'vitest';
import { CutPc } from '../../test/cut-off-pcs.js';
import { FakeDrive } from './fake-drive.js';

const note = (id: string, ...lines: string[]): string =>
  `---\nflint: 1\nid: ${id}\nmode: note\n---\n${lines.join('\n')}\n`;

async function two() {
  FakeDrive.like = 'onedrive';
  const drive = new FakeDrive();
  const [a, b] = [new CutPc('DESKTOP', drive), new CutPc('LAPTOP', drive)];
  a.lists.set('n1', { name: 'Trip', text: note('n1', 'one', 'two', 'three') });
  await a.sync();
  await b.sync();
  return { drive, a, b };
}

describe('a list deleted there and edited here (D-197)', () => {
  it('is put back as the same file, with both changes', async () => {
    const { drive, a, b } = await two();
    const file = drive.fileNamed('Trip')?.id ?? '';
    a.edit('n1', (text) => text.replace('one', 'one from A'));
    await a.sync();
    a.leave('n1', 'deleted');
    await a.sync();
    expect(drive.isTrashed(file)).toBe(true);
    b.edit('n1', (text) => text.replace('three', 'three from B'));
    await b.sync();
    await a.sync();
    expect(drive.fileNamed('Trip')?.id).toBe(file);
    expect(drive.names().filter((name) => name.startsWith('Trip'))).toEqual(['Trip']);
    for (const pc of [a, b])
      expect(pc.text('n1')).toBe(note('n1', 'one from A', 'two', 'three from B'));
  });

  it('its edit written and seen there already, only not noted here: it stays deleted', async () => {
    const { drive, a, b } = await two();
    const file = drive.fileNamed('Trip')?.id ?? '';
    b.edit('n1', (text) => text.replace('three', 'three from B'));
    // The write lands, and Flint is closed before anything of it is noted.
    await b.sync({ how: 'closed', at: 'drive update n1', after: true });
    await a.sync();
    expect(a.text('n1')).toContain('three from B');
    a.leave('n1', 'deleted');
    await a.sync();
    b.restart();
    await b.sync();
    await a.sync();
    expect(drive.isTrashed(file)).toBe(true);
    expect(a.lists.has('n1')).toBe(false);
    expect(b.lists.has('n1')).toBe(false);
  });

  it('deleted for good: this PC’s copy goes back up', async () => {
    const { drive, a, b } = await two();
    a.leave('n1', 'deleted');
    await a.sync();
    drive.emptyTrash();
    b.edit('n1', (text) => text.replace('three', 'three from B'));
    await b.sync();
    await a.sync();
    expect(a.text('n1')).toBe(note('n1', 'one', 'two', 'three from B'));
  });
});

describe('a list deleted there and edited here, in an organisation’s OneDrive (D-222)', () => {
  /** Three PCs with one list, where nothing comes out of the recycle bin. */
  async function three() {
    FakeDrive.like = 'organisation';
    const drive = new FakeDrive();
    FakeDrive.like = 'onedrive';
    const pcs = [
      new CutPc('DESKTOP', drive),
      new CutPc('LAPTOP', drive),
      new CutPc('WORK', drive),
    ] as const;
    pcs[0].lists.set('n1', { name: 'Trip', text: note('n1', 'one', 'two', 'three') });
    for (const pc of pcs) await pc.sync();
    return { drive, pcs };
  }
  const files = (drive: FakeDrive): string[] =>
    drive.names().filter((name) => name.startsWith('Trip'));

  it('comes back at once, with the edit, once on every PC', async () => {
    const { drive, pcs } = await three();
    const [a, b, c] = pcs;
    a.leave('n1', 'deleted');
    await a.sync();
    b.edit('n1', (text) => text.replace('three', 'three from B'));
    for (const pc of [b, a, c]) await pc.sync();
    expect(files(drive)).toEqual(['Trip']);
    for (const pc of pcs) expect(pc.text('n1')).toBe(note('n1', 'one', 'two', 'three from B'));
  });

  it('edited on two PCs: both edits, in one list', async () => {
    const { drive, pcs } = await three();
    const [a, b, c] = pcs;
    a.leave('n1', 'deleted');
    await a.sync();
    b.edit('n1', (text) => text.replace('one', 'one from B'));
    c.edit('n1', (text) => text.replace('three', 'three from C'));
    for (let run = 0; run < 2; run++) for (const pc of [b, c, a]) await pc.sync();
    expect(files(drive)).toEqual(['Trip']);
    for (const pc of pcs)
      expect(pc.text('n1')).toBe(note('n1', 'one from B', 'two', 'three from C'));
  });

  it('edited nowhere: it stays deleted', async () => {
    const { drive, pcs } = await three();
    pcs[0].leave('n1', 'deleted');
    for (let run = 0; run < 2; run++) for (const pc of pcs) await pc.sync();
    expect(files(drive)).toEqual([]);
    for (const pc of pcs) expect(pc.lists.has('n1')).toBe(false);
  });
});

describe('a name taken once per folder (D-197)', () => {
  it('two PCs with a list of the same name: both lists on both, nothing renamed again and again', async () => {
    FakeDrive.like = 'onedrive';
    const drive = new FakeDrive();
    const [a, b] = [new CutPc('DESKTOP', drive), new CutPc('LAPTOP', drive)];
    a.lists.set('n1', { name: 'Trip', text: note('n1', 'mine') });
    b.lists.set('n2', { name: 'trip', text: note('n2', 'yours') });
    for (let run = 0; run < 3; run++) for (const pc of [a, b]) await pc.sync();
    for (const pc of [a, b]) {
      expect(pc.text('n1')).toBe(note('n1', 'mine'));
      expect(pc.text('n2')).toBe(note('n2', 'yours'));
    }
    const calls = drive.calls.length;
    for (const pc of [a, b]) await pc.sync();
    expect(drive.calls.slice(calls).filter((call) => /update|create|trash/.test(call))).toEqual([]);
  });

  it('renamed to a name that is taken: it gets a number, and nothing goes on renaming', async () => {
    const { drive, a, b } = await two();
    a.lists.set('n2', { name: 'Plans', text: note('n2', 'plans') });
    await a.sync();
    await b.sync();
    // Another list took the name there meanwhile.
    b.lists.set('n3', { name: 'Budget', text: note('n3', 'budget') });
    await b.sync();
    const list = a.lists.get('n2');
    if (list) list.name = 'Budget';
    for (let run = 0; run < 3; run++) for (const pc of [a, b]) await pc.sync();
    expect(
      drive
        .names()
        .filter((name) => /Budget/.test(name))
        .sort(),
    ).toEqual(['Budget', 'Budget 1']);
    const calls = drive.calls.length;
    for (const pc of [a, b]) await pc.sync();
    expect(drive.calls.slice(calls).filter((call) => /update|create|trash/.test(call))).toEqual([]);
  });
});
