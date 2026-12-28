/**
 * SYNC-01, D-199: Google takes two `compat.json`, made by two PCs that sync for the first time in the
 * same moment, and its listing may leave out the older one for a while. A mark that your lists moved,
 * written into the newer one meanwhile, must still reach every PC.
 */
import { describe, expect, it } from 'vitest';
import { CutPc } from '../../test/cut-off-pcs.js';
import { bodyOf, taskList } from '../../test/several-lists.js';
import { readMoved } from './compat.js';
import { metaOf } from './drive.js';
import { FakeDrive } from './fake-drive.js';
import { oneCompat } from './one-compat.js';
import { decodeUtf8, encodeUtf8 } from './utf8.js';

type Where = 'google' | 'microsoft';

/** Both places; on Google the older of two `compat.json` is listed only `late` ms after it was made. */
function world(late: number) {
  const both = { google: new FakeDrive(), microsoft: FakeDrive.oneDrive() };
  const tick = (ms: number): void => {
    both.google.clock += ms;
    both.microsoft.clock += ms;
  };
  const list = both.google.list.bind(both.google);
  both.google.list = (id) => {
    const all = list(id);
    const [first, second] = all
      .filter((file) => file.flintId === 'compat.json')
      .sort((one, other) => (one.created ?? 0) - (other.created ?? 0));
    const hidden = first && second && both.google.clock - (first.created ?? 0) < late;
    return hidden ? all.filter((file) => file.id !== first.id) : all;
  };
  const make = (device: string, provider: Where): CutPc => {
    const pc = new CutPc(device, both[provider]);
    pc.places = both;
    pc.state.provider = provider;
    pc.saved = JSON.stringify(pc.state);
    // Each step takes a moment.
    pc.turns = () => {
      tick(300);
      return 0;
    };
    return pc;
  };
  const files = (): number => both.google.names().filter((name) => name === 'compat.json').length;
  const settle = async (pcs: readonly CutPc[], rounds: number): Promise<void> => {
    for (let round = 0; round < rounds; round++)
      for (const pc of pcs) {
        tick(100_000);
        const { moving } = pc.state;
        if (moving) await pc.move(moving.to.provider).catch(() => undefined);
        const other = pc.state.provider === 'google' ? 'microsoft' : 'google';
        if ((await pc.sync()) === 'moved') await pc.follow(other).catch(() => undefined);
      }
  };
  return { tick, make, files, settle };
}

it.each([
  [0, 0],
  [5_000, 0],
  [20_000, 0],
  [60_000, 0],
  [300_000, 0],
  [60_000, 3],
  [60_000, -3],
])(
  'two first syncs at once, then one PC switches: both end in one place (listed %i ms late, a clock %i h ahead)',
  async (late, ahead) => {
    let two = 0;
    const apart: string[] = [];
    for (let step = 1; step <= 14; step++)
      for (const mover of ['A', 'B'])
        for (const back of [false, true]) {
          const { make, files, settle } = world(late);
          const [a, b] = [make('A', 'google'), make('B', 'google')];
          (mover === 'A' ? b : a).skew = ahead * 3_600_000;
          a.set('k1', taskList('k1', '- [ ] one [id:: one01]'));
          b.set('k2', taskList('k2', '- [ ] two [id:: two01]'));
          let steps = 0;
          a.before = async () => {
            if (++steps === step) await b.sync();
          };
          await a.sync();
          a.before = null;
          if (files() < 2) continue;
          two++;
          const pc = mover === 'A' ? a : b;
          await pc.move('microsoft').catch(() => undefined);
          await settle([a, b], 4);
          if (back) {
            await pc.move('google').catch(() => undefined);
            await settle([a, b], 4);
          }
          a.edit('k1', (text) => `${text}- [ ] later [id:: lat01]\n`);
          await settle([a, b], 3);
          const where = `${mover} at ${step}${back ? ', and back' : ''}`;
          if (a.state.provider !== b.state.provider) apart.push(`${where}: two places`);
          else if (bodyOf(b.text('k1')).join() !== bodyOf(a.text('k1')).join())
            apart.push(`${where}: not the same lists`);
          if (![a, b].every((each) => each.lists.has('k1') && each.lists.has('k2')))
            apart.push(`${where}: a list is missing`);
          if (back && files() > 1) apart.push(`${where}: still two files`);
        }
    expect(two).toBeGreaterThan(0);
    expect(apart).toEqual([]);
  },
  60_000,
);

describe('one compat.json is left', () => {
  const HOUR = 3_600_000;
  const now = Date.UTC(2026, 2, 10, 9, 0);
  const synced = { app: 'Flint', version: '1.12.0', sync: 2 };
  const mark = (at: number) => ({
    moved: {
      id: 'm1',
      provider: 'microsoft',
      account: 'you@example.com',
      folder: 'f',
      at,
      device: 'B',
    },
    sync: 2,
  });
  const claim = { filling: { id: 'c', device: 'C', at: now } };
  /** `later`: when the oldest was written last, after the newer one. */
  const cases: [
    string,
    object,
    object,
    { files: number; moved: boolean; sync?: number },
    number?,
  ][] = [
    ['nothing said in either', {}, {}, { files: 1, moved: false }],
    ['a mark in the newer one', {}, mark(now), { files: 1, moved: true }],
    [
      'an old mark, synced here long after it',
      {},
      mark(now),
      { files: 1, moved: false },
      30 * HOUR,
    ],
    ['a mark in the oldest', mark(now), {}, { files: 1, moved: true }],
    // The place being filled again: that counts, whatever an old one says.
    ['a claim in the oldest', claim, mark(now), { files: 1, moved: false }],
    ['a claim in the newer one: left to who made it', {}, claim, { files: 2, moved: false }],
    ['a claim in the newer one, left long ago', {}, claim, { files: 1, moved: false }, 2 * HOUR],
    [
      'a mark in the newer one, the clock of a device ahead',
      { devices: { A: { ...synced, seen: new Date(now + 3 * HOUR).toISOString() } } },
      mark(now),
      { files: 1, moved: true },
    ],
    [
      'the oldest of a newer Flint: left as it is',
      { sync: 99 },
      mark(now),
      { files: 2, moved: false, sync: 99 },
    ],
    ['one of a newer Flint', {}, { ...mark(now), sync: 99 }, { files: 2, moved: false }],
  ];
  it.each(cases)('%s', async (_what, oldest, newer, wanted, later = 0) => {
    const drive = new FakeDrive();
    drive.clock = now;
    const { id: folder } = drive.folder(null, 'Flint');
    const devices = { A: { ...synced, seen: new Date(now).toISOString() } };
    for (const said of [oldest, newer]) {
      const text = JSON.stringify({ flint: 1, sync: 1, devices, ...said });
      drive.create(folder, 'meta', 'compat.json', 'compat.json', encodeUtf8(text), 'A');
      drive.clock += 1_000;
    }
    const [first] = drive.list(folder);
    if (first && later > 0) {
      drive.clock += later;
      drive.update(first, drive.read(first), { device: 'A' });
    }
    const files = await oneCompat(drive.as(), drive.list(folder), 'A');
    expect(files).toHaveLength(wanted.files);
    expect(drive.list(folder)).toEqual(files);
    const kept = metaOf(files, 'compat.json');
    expect(kept?.id).toBe(first?.id);
    const said = JSON.parse(decodeUtf8(drive.read({ id: kept?.id ?? '' }))) as object;
    expect(readMoved(said) !== null).toBe(wanted.moved);
    if (wanted.sync) expect(said).toMatchObject({ sync: wanted.sync });
  });
});
