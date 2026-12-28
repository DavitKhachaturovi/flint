/** A space's members (SPACE-02) whose rounds can be stopped at any step, or find a list locked. */
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { FakeSpaceStore } from '../src/spaces/fake-store.js';
import {
  readSpaceArchive,
  writeSpaceArchive,
  type SpaceMetaName,
} from '../src/spaces/space-archive.js';
import { spaceRound } from '../src/spaces/space-sync.js';
import type { ZipCodec } from '../src/spaces/zip.js';
import { numbers, People, START, TASKS, type Outcome } from './several-lists.js';

const codec: ZipCodec = {
  deflate: (data) => new Uint8Array(deflateRawSync(data)),
  inflate: (data, size) => new Uint8Array(inflateRawSync(data, { maxOutputLength: size })),
};
const SPACE = '{"flint":1,"id":"s-home1","name":"Home"}';
const pack = (lists: Iterable<readonly [string, string]>): Uint8Array =>
  writeSpaceArchive({ lists: new Map(lists), meta: new Map([['space.json', SPACE]]) }, codec);

export type RoundStop =
  | { readonly how: 'closed'; readonly at: number | string; readonly after?: boolean }
  | { readonly how: 'locked'; readonly list: string };

export class CutMember {
  readonly files: Map<string, string>;
  readonly trash: string[] = [];
  /** Lists deleted or moved out, as they were: an Undo or a restore brings them back. */
  private readonly gone = new Map<string, string>();
  /** A list moved out whose Undo isn't gone yet: the app lets no round start (D-190 Q15). */
  private waiting = false;
  readonly cloud: FakeSpaceStore;
  /** The Flint installed. */
  flint = { spaceRound };
  before: ((step: string) => Promise<void>) | null = null;
  private readonly device: string;
  private readonly fileId: string;
  private readonly meta = new Map<SpaceMetaName, string>([['space.json', SPACE]]);
  private base: Uint8Array | null;
  /** `round.json`. */
  state: string | null = null;

  constructor(
    device: string,
    cloud: FakeSpaceStore,
    fileId: string,
    lists: Readonly<Record<string, string>>,
  ) {
    this.device = device;
    this.cloud = cloud;
    this.fileId = fileId;
    this.files = new Map(Object.entries(lists));
    this.base = pack(this.files);
  }

  leave(name: string, how: 'deleted' | 'away'): void {
    const text = this.files.get(name);
    if (text === undefined) return;
    this.gone.set(name, text);
    this.files.delete(name);
    this.waiting = how === 'away';
  }

  /** The copy, when it stays in Trash: the list is there again already. */
  back(name: string): string | null {
    const text = this.gone.get(name);
    this.gone.delete(name);
    this.waiting = false;
    if (text !== undefined && this.files.has(name)) return text;
    if (text !== undefined) this.files.set(name, text);
    return null;
  }

  edit(name: string, change: (text: string) => string): void {
    this.files.set(name, change(this.files.get(name) ?? ''));
  }

  /** One round; the error it ended with, if any. */
  async round(stop: RoundStop | null = null): Promise<Error | null> {
    const { files, meta, cloud } = this;
    let steps = 0;
    let closed = false;
    const step = async <T>(name: string, call: () => T | Promise<T>): Promise<T> => {
      if (closed) throw new Error('closed');
      steps++;
      await this.before?.(name);
      if (stop?.how === 'locked' && name === `write ${stop.list}`) throw new Error('EBUSY');
      if (stop?.how !== 'closed' || (typeof stop.at === 'number' ? steps : name) !== stop.at)
        return call();
      if (stop.after) await call();
      closed = true;
      throw new Error('closed');
    };
    const real = cloud.as('alex@example.com');
    try {
      await this.flint.spaceRound({
        store: {
          ...real,
          conditionalWrites: false,
          read: (id) => step('store read', () => real.read(id)),
          write: (id, content, revision) =>
            step('store write', () => real.write(id, content, revision)),
          revisions: (id) => step('store revisions', () => real.revisions(id)),
          readRevision: (id, revision) =>
            step('store revision', () => real.readRevision(id, revision)),
        },
        fileId: this.fileId,
        local: {
          lists: () =>
            this.waiting
              ? Promise.reject(new Error('waiting for Undo'))
              : Promise.resolve(new Map(files)),
          meta: () => Promise.resolve(new Map(meta)),
          changedSince: (name, text) => Promise.resolve(files.get(name) !== text),
          write: (name, text) => step(`write ${name}`, () => files.set(name, text).size > 0),
          create: (name, text) =>
            step(`write ${name}`, () => {
              if (files.has(name)) throw new Error(`${name} exists`);
              files.set(name, text);
            }),
          rename: () => Promise.reject(new Error('no renames here')),
          trash: (name) =>
            step('trash', () => {
              this.trash.push(files.get(name) ?? '');
              files.delete(name);
            }),
          trashTask: (_name, block) => step('trash', () => void this.trash.push(block)),
          writeMeta: (name, text) => step('meta', () => void meta.set(name, text)),
        },
        base: {
          read: () => Promise.resolve(this.base),
          write: (content) => step('base', () => void (this.base = content)),
          readState: () => Promise.resolve(this.state),
          writeState: (text) => step('state', () => void (this.state = text)),
        },
        codec,
        context: {
          mineDevice: this.device,
          theirsDevice: () => 'OTHER-PC',
          when: () => '10 Mar 09:00',
          touched: () => null,
          isTaken: () => false,
        },
      });
      return null;
    } catch (error) {
      return error as Error;
    }
  }

  /** What the space's file holds. */
  shared(): ReadonlyMap<string, string> {
    return readSpaceArchive(this.cloud.content(this.fileId) ?? new Uint8Array(), codec).lists;
  }
}

export async function members(
  lists: Readonly<Record<string, string>>,
  count = 2,
): Promise<CutMember[]> {
  const cloud = new FakeSpaceStore();
  const { id } = await cloud
    .as('alex@example.com')
    .create('Home.flintspace', 'x/y', pack(Object.entries(lists)));
  cloud.clock += 600_000;
  return Array.from({ length: count }, (_, who) => new CutMember(`PC-${who}`, cloud, id, lists));
}

export async function settleRounds(...people: CutMember[]): Promise<void> {
  for (let round = 0; round < 4; round++)
    for (const each of people) {
      each.cloud.clock += 200_000;
      await each.round();
    }
}

/** As `cutOffPcs`, in a space. */
export async function cutOffMembers(
  seed: number,
  {
    count = 2,
    races = false,
    leaving = false,
    prepare,
    stopped,
  }: {
    readonly count?: number;
    readonly races?: boolean;
    readonly leaving?: boolean;
    readonly prepare?: (member: CutMember, index: number) => void;
    readonly stopped?: (member: CutMember) => void;
  } = {},
): Promise<Outcome & { readonly agree: boolean; readonly quiet: boolean }> {
  const next = numbers(seed);
  const people = new People(next);
  const all = await members(START, count);
  if (prepare) all.forEach(prepare);
  const [first] = all as [CutMember];
  const { cloud } = first;
  for (let turn = 2 + people.below(4); turn > 0; turn--) {
    // Closer together than two minutes, writes are repaired as made side by side (D-190 Q9).
    cloud.clock += races && people.below(2) === 0 ? 20_000 : 200_000;
    const who = people.below(count);
    const member = all[who] ?? first;
    const other = all[(who + 1) % count] ?? first;
    for (let left = people.below(4); left > 0; left--) people.act(member.files);
    for (let left = people.below(3); left > 0; left--) people.act(other.files);
    if (leaving && people.below(3) === 0) {
      const list = [...TASKS, 'n1'][people.below(3)] ?? 'n1';
      people.act(other.files);
      await other.round();
      if (people.below(2) === 0) await member.round({ how: 'locked', list });
      member.leave(list, people.below(3) === 0 ? 'away' : 'deleted');
      const when = people.below(4);
      const at = 1 + people.below(12);
      if (when === 0) {
        let steps = 0;
        // (Not inside a write: only the file system sees that moment.)
        member.before = (step) => {
          if (step.startsWith('write') || ++steps !== at) return Promise.resolve();
          people.leftInTrash(member.back(list));
          return Promise.resolve();
        };
      }
      if (when < 3) await member.round(when === 1 ? { how: 'closed', at } : null);
      member.before = null;
      people.leftInTrash(member.back(list));
      if (people.below(2) === 0) people.act(member.files);
      continue;
    }
    const kind = people.below(10);
    if (kind < 5) {
      const list = [...TASKS, 'n1'][people.below(3)] ?? 'n1';
      const at = 1 + people.below(16);
      await member.round(
        people.below(3) === 0
          ? { how: 'locked', list }
          : { how: 'closed', at, after: people.below(2) === 0 },
      );
      stopped?.(member);
      if (people.below(3) > 0) people.act(member.files);
    } else if (kind < 8 && races) {
      const at = ['store write', 'store revisions'][people.below(2)];
      member.before = async (step) => {
        if (step !== at) return;
        member.before = null;
        await other.round();
      };
      await member.round();
      member.before = null;
    } else await member.round();
  }
  await settleRounds(...all);
  const uploads = (): number => cloud.calls.filter((call) => call.includes(' write ')).length;
  const before = uploads();
  for (const each of all) await each.round();
  const texts = (lists: ReadonlyMap<string, string>): string[] =>
    Object.keys(START).map((id) => lists.get(id) ?? '');
  const wanted = texts(first.shared()).join('\n');
  const trash = all.flatMap((each) => each.trash);
  const outcome = people.outcome(texts(first.files), trash);
  // Closed right after its delete was sent, with another member writing within two minutes: the list
  // its Undo brought back goes to Trash, for everyone (D-208, Known). It has to be there, whole.
  const inTrash =
    races && leaving && Object.keys(START).some((id) => all.every((each) => !each.files.has(id)));
  const ticked = (lost: string): boolean =>
    lost.startsWith('tick ') &&
    trash.some((text) =>
      text.split('\n').some((line) => line.startsWith(`- [x] ${lost.slice(5)}`)),
    );
  return {
    ...outcome,
    ...(inTrash && { trashed: [], lost: outcome.lost.filter((each) => !ticked(each)) }),
    agree: all.every((each) => texts(each.files).join('\n') === wanted),
    quiet: uploads() === before,
  };
}
