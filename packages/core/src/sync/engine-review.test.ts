/** SYNC-01 (D-199): ordinary sync, what its second review found. */
import { describe, expect, it } from 'vitest';
import { settle, synced, type CutPc } from '../../test/cut-off-pcs.js';
import { bodyOf, taskList } from '../../test/several-lists.js';
import { DriveError } from './drive.js';
import { decodeUtf8, encodeUtf8 } from './utf8.js';

const milk = '- [ ] Milk [id:: mil001]';
const third = '- [ ] From a third [id:: thi001]';

it('a list deleted by two PCs and edited by one in between: no PC stops syncing it', async () => {
  for (let step = 1; step <= 16; step++) {
    const [a, b, c] = (await synced({ k1: taskList('k1', milk) }, 3)) as [CutPc, CutPc, CutPc];
    a.leave('k1', 'deleted');
    b.edit('k1', (text) => text.replace('Milk', 'Milk, two'));
    await b.sync();
    await c.sync();
    c.leave('k1', 'deleted');
    let steps = 0;
    c.before = async () => {
      if (++steps !== step) return;
      c.before = null;
      await a.sync();
    };
    await c.sync();
    c.before = null;
    await settle(b, a, c);
    for (const pc of [a, b, c]) {
      expect(pc.state.notices, `step ${step}, ${pc.device}`).toEqual([]);
      expect([...pc.lists.keys()], `step ${step}, ${pc.device}`).toEqual([...a.lists.keys()]);
    }
  }
});

describe('a file that is missing with nothing saying why', () => {
  /** As 1.11.0 deletes a list: its file first, the record after its uploads. */
  const gone = async (seconds: number) => {
    const [a, b] = (await synced({ k1: taskList('k1', milk), k2: taskList('k2') })) as [
      CutPc,
      CutPc,
    ];
    const { drive } = a;
    const { id } = drive.fileNamed('k1') ?? expect.fail();
    drive.trashInDrive('k1');
    for (let at = 0; at < seconds; at += 5) {
      await b.sync();
      drive.clock += 5_000;
    }
    return { b, drive, id };
  };

  it('recorded up to a minute later: deleted here too, not stopped', async () => {
    for (const seconds of [5, 10, 30, 55]) {
      const { b, drive, id } = await gone(seconds);
      const file = drive.fileNamed('removed.json') ?? expect.fail();
      const removed = { k1: { how: 'deleted', at: drive.clock, device: 'OLD-PC', file: id } };
      drive.update(file, encodeUtf8(JSON.stringify({ flint: 1, removed })), { device: 'OLD-PC' });
      await b.sync();
      expect([b.state.notices, [...b.lists.keys()]], `${seconds} s`).toEqual([[], ['k2']]);
    }
  });

  it('for longer: kept here, and says so; back in between, the time starts again', async () => {
    const { b, drive } = await gone(120);
    expect([b.state.notices, b.lists.has('k1')]).toEqual([['k1'], true]);
    const [a] = (await synced({ k1: taskList('k1', milk) })) as [CutPc];
    const list = a.drive.list.bind(a.drive);
    const without = (id: string) => list(id).filter((file) => file.name !== 'k1');
    for (const listing of [without, list, without]) {
      a.drive.list = listing;
      await a.sync();
      a.drive.clock += 50_000;
    }
    expect(a.state.notices).toEqual([]);
    expect(drive).toBeDefined();
  });
});

it('refused at first, then written over and put back while it is read again: not taken for the one listed', async () => {
  const [a, b] = (await synced({ k1: taskList('k1', milk), k2: taskList('k2') })) as [CutPc, CutPc];
  const older = a.text('k1');
  b.edit('k1', (text) => `${text}${third}\n`);
  await b.sync();
  const { drive } = a;
  const file = (): NonNullable<ReturnType<typeof drive.fileNamed>> =>
    drive.fileNamed('k1') ?? expect.fail();
  const { id } = file();
  const read = drive.read.bind(drive);
  let refused = false;
  drive.read = (asked) => {
    if (asked.id !== id) return read(asked);
    if (!refused) {
      refused = true;
      throw new DriveError('other', 'Drive answered 403: later');
    }
    drive.read = read;
    const listed = decodeUtf8(read(asked));
    drive.update(file(), encodeUtf8(older), { device: 'THIRD-PC' });
    const content = read(asked);
    drive.update(file(), encodeUtf8(listed), { device: 'THIRD-PC' });
    return content;
  };
  await a.sync();
  await settle(a, b);
  a.edit('k1', (text) => `${text}- [ ] typed [id:: typ001]\n`);
  await settle(a, b);
  for (const pc of [a, b]) expect(bodyOf(pc.text('k1')).join()).toContain('From a third');
});

it('two bookkeeping files of one name (made by two PCs at once): every PC goes by the oldest', async () => {
  const [a, b] = (await synced({ k1: taskList('k1', milk) })) as [CutPc, CutPc];
  const { drive } = a;
  const folder = a.state.folderId ?? '';
  const old = drive.fileNamed('compat.json') ?? expect.fail();
  const text = decodeUtf8(drive.read(old));
  drive.clock += 1_000;
  drive.create(folder, 'meta', 'compat.json', 'compat.json', encodeUtf8(text), 'THIRD-PC');
  // The mark of a move, in the one that counts.
  const moved = {
    provider: 'microsoft',
    account: 'you@example.com',
    id: 'm1',
    folder: 'f',
    at: 1,
    device: 'THIRD-PC',
  };
  const marked = { ...(JSON.parse(text) as object), moved };
  drive.update(old, encodeUtf8(JSON.stringify(marked)), { device: 'THIRD-PC' });
  const list = drive.list.bind(drive);
  for (const listing of [list, (id: string) => list(id).reverse()]) {
    drive.list = listing;
    for (const pc of [a, b]) expect(await pc.sync()).toBe('moved');
  }
});
