/**
 * AGENT-06, D-204: your lists move to a place other devices use already: what is hidden from agents is
 * marked there before it is there itself.
 */
import { expect, it } from 'vitest';
import { CutPc } from '../../test/cut-off-pcs.js';
import { taskList } from '../../test/several-lists.js';
import { FakeDrive } from './fake-drive.js';
import { encodeUtf8 } from './utf8.js';

const at = '2026-03-10T08:00:00.000Z';
const mark = { hidden: true, at };
type Marks = {
  agents?: Record<string, { hidden: boolean; at: string }>;
  hiddenWith?: Record<string, { group: string }>;
  locks?: Record<string, { locked: boolean; at: string }>;
};

for (const used of [true, false])
  it(`marks go before the lists (${used ? 'a place in use' : 'a new place'})`, async () => {
    const both = { google: new FakeDrive(), microsoft: FakeDrive.oneDrive() };
    const [pc, other] = [new CutPc('PC', both.google), new CutPc('OTHER', both.microsoft)];
    for (const each of [pc, other]) each.places = both;
    other.state.provider = 'microsoft';
    other.saved = JSON.stringify(other.state);
    pc.set('aaaa', taskList('aaaa', '- [ ] one [id:: one001]'));
    pc.set('ssss', taskList('ssss', '- [ ] secret [id:: sec001]'));
    pc.set('gggg', taskList('gggg', '- [ ] grouped [id:: gro001]'));
    await pc.sync();
    // As a sync with marks and groups leaves the place.
    const google = both.google;
    const write = (name: string, value: object): void => {
      const file = google.list(pc.state.folderId ?? '').find(({ flintId }) => flintId === name);
      if (file) google.update(file, encodeUtf8(JSON.stringify(value)), { device: 'PC' });
      else
        google.create(
          pc.state.folderId ?? '',
          'meta',
          name,
          name,
          encodeUtf8(JSON.stringify(value)),
          'PC',
        );
    };
    write('groups.json', { flint: 1, groups: [{ id: 'work', name: 'Work', lists: ['gggg'] }] });
    const lock = { locked: true, at: mark.at };
    write('items.json', {
      flint: 1,
      items: {},
      agents: { ssss: mark, work: mark },
      locks: { aaaa: lock },
    });
    if (used) {
      other.set('oooo', taskList('oooo', '- [ ] theirs [id:: the001]'));
      await other.sync();
    }
    const open: string[] = [];
    pc.before = () => {
      const { agents = {}, hiddenWith = {} } = JSON.parse(
        both.microsoft.contents('meta').get('items.json') ?? '{}',
      ) as Marks;
      const groups = both.microsoft.contents('meta').get('groups.json') ?? '';
      const there = both.microsoft.contents('list');
      if (there.has('ssss') && !agents['ssss']?.hidden) open.push('ssss');
      const grouped = groups.includes('gggg') ? 'work' : hiddenWith['gggg']?.group;
      if (there.has('gggg') && !(grouped && agents[grouped]?.hidden)) open.push('gggg');
      return Promise.resolve();
    };
    await pc.move('microsoft');
    expect([...both.microsoft.contents('list').keys()]).toEqual(
      expect.arrayContaining(['aaaa', 'ssss', 'gggg']),
    );
    // (A new place is claimed until all of it is there: nobody syncs before that.)
    if (used) expect(open).toEqual([]);
    const items = JSON.parse(both.microsoft.contents('meta').get('items.json') ?? '{}') as Marks;
    expect(items.agents).toMatchObject({ ssss: mark, work: mark });
    expect(items.locks).toEqual({ aaaa: lock });
    if (!used) return;
    // The group is there without the list, as another device had it: hidden still, by whoever syncs.
    const microsoft = both.microsoft;
    const folder = pc.state.folderId ?? '';
    const waiting = (): unknown =>
      (JSON.parse(microsoft.contents('meta').get('items.json') ?? '{}') as Marks).hiddenWith?.[
        'gggg'
      ];
    expect(waiting()).toMatchObject({ group: 'work', device: 'PC' });
    const groups = { flint: 1, groups: [{ id: 'work', name: 'Work', lists: [] }] };
    const file = microsoft.list(folder).find(({ flintId }) => flintId === 'groups.json');
    const content = encodeUtf8(JSON.stringify(groups));
    if (file) microsoft.update(file, content, { device: 'PC' });
    else microsoft.create(folder, 'meta', 'groups.json', 'groups.json', content, 'PC');
    for (const each of [other, pc]) {
      each.marks = {};
      each.restart();
      await each.sync();
      expect([each.device, waiting()]).toMatchObject([each.device, { group: 'work' }]);
    }
    // The device they came from has the group, and the list no longer in it: shown.
    pc.groups = [{ id: 'work', name: 'Work', lists: [] }];
    pc.restart();
    await pc.sync();
    expect(waiting()).toBeUndefined();
  });
