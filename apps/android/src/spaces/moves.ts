import { PERSONAL_SPACE, readSpaceRemoved, wholeHash } from '@flint/core/spaces';
import { join } from '../sync/words';
import type { FlintFiles } from '../workspace/files';
import { NameProblem, type Done, type Workspace } from '../workspace/workspace';
import type { PhoneSpaces } from './spaces';
import { PhoneSpaceData } from './space-data';

/** SPACE-07: how long the Undo bar offers Undo (5 s), and a margin: nothing goes up before that. */
export const MOVE_UNDO_MS = 6_000;
/** An Undo that has to wait for a sync under way first: longer than any of those takes. */
const UNDOING_MS = 10 * 60_000;

/** What moving a list needs of your own lists' sync (`SyncService`). */
export interface OwnSync {
  /** Your lists are moving between Google Drive and OneDrive. */
  readonly busyMoving: boolean;
  request(): Promise<void>;
  /** `to`: the space it goes to, when your other devices get it from there (D-224 Q5). */
  stopBeforeMove(id: string, to?: string | null): Promise<boolean>;
  afterMove(id: string, wasSynced: boolean, stillHere: boolean, as?: string): void;
}

/** What the question before a move says (mockup 24, screen 7). */
export interface MovePlan {
  /** The space it goes to, and those in it who will see it. */
  readonly to: { readonly name: string; readonly people: readonly string[] };
  /** The space it leaves, and those in it who keep their copies. */
  readonly from: { readonly name: string; readonly people: readonly string[] };
}

/**
 * SPACE-07, D-224 Q4: a list or note moves between your own lists and a space, or two spaces, with
 * the PC's safeguards. In this order, so that a stop anywhere loses nothing: its pictures are copied
 * ahead; your own sync stops for it (else it would read as deleted there), which may wait for a run
 * under way; and then, in the workspace's queue and right before its file moves, nothing goes up any
 * more while Undo is offered, and the space it leaves is told to record it as taken out (the others
 * keep their copies). That is renewed once the file has moved, as only then the Undo bar shows. What
 * waits is on the disk: a move whose wait Android cut off is finished at the next start.
 */
export class SpaceMoves {
  private readonly options: {
    readonly workspace: Workspace;
    readonly files: FlintFiles;
    readonly sync: OwnSync;
    readonly spaces: PhoneSpaces;
    readonly now?: () => number;
  };

  constructor(options: SpaceMoves['options']) {
    this.options = options;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private data(space: string): PhoneSpaceData {
    return new PhoneSpaceData(this.options.files, space);
  }

  /** Why it can't move there; null: it can. */
  problem(id: string, to: string): string | null {
    const { workspace, sync } = this.options;
    const problem = workspace.moveProblem(id, to);
    if (problem !== null) return problem;
    if (sync.busyMoving && [workspace.spaceOf(id), to].includes(PERSONAL_SPACE))
      return 'Your lists are moving to another place. Try again after that.';
    return null;
  }

  plan(id: string, to: string): MovePlan {
    const { workspace, spaces } = this.options;
    const of = (space: string): MovePlan['to'] => {
      const view = spaces.view.find((each) => each.id === space);
      return { name: view?.name ?? 'Personal', people: view?.people ?? [] };
    };
    return { from: of(workspace.spaceOf(id)), to: of(to) };
  }

  async move(id: string, to: string, now: Date): Promise<Done | null> {
    const { workspace, sync, spaces } = this.options;
    const from = workspace.spaceOf(id);
    if (from === to) return null;
    const problem = this.problem(id, to);
    if (problem !== null) throw new NameProblem(problem);
    // Sync brings a note's text before its pictures: those that can come now, first.
    if ((await workspace.missingFiles(id)).length > 0 && workspace.filesLate(from) === null)
      await (from === PERSONAL_SPACE ? sync.request() : spaces.sync.request(from));
    const { people, name } = this.plan(id, to).to;
    const copied: string[] = [];
    let wasSynced = false;
    let done: Done | null = null;
    try {
      // Before anything stops for it: from here on it is quick.
      await workspace.carryTo(id, to, copied);
      wasSynced = from === PERSONAL_SPACE && (await sync.stopBeforeMove(id, await this.synced(to)));
      done = await workspace.moveToSpace(id, to, now, {
        copied,
        fresh: () => this.wasTakenOut(to, id),
        guard: this.guard(id, from, to, null),
        undo: (movedId, back) => this.undo(id, movedId, from, to, wasSynced, copied, back),
      });
    } finally {
      if (!done) await workspace.dropCopies(to, copied);
      this.goOn(id, from, to, wasSynced, done?.listId);
    }
    return done && people.length > 0
      ? { ...done, label: `Shared with ${join(people)} · in ${name}` }
      : done;
  }

  /**
   * Undo moves it as well: the same, the other way. `movedId`: the ID it has now; it gets the one it
   * had, `id`, back.
   */
  private async undo(
    id: string,
    movedId: string,
    home: string,
    left: string,
    wasSynced: boolean,
    copied: readonly string[],
    back: (options: {
      readonly fresh: () => Promise<boolean>;
      readonly guard: (movedId: string) => Promise<void>;
    }) => Promise<void>,
  ): Promise<void> {
    const { workspace, sync } = this.options;
    const unshared = async (change: (unsharing: Map<string, number>) => void): Promise<void> => {
      if (home !== PERSONAL_SPACE) await this.data(home).changeUnsharing(change);
    };
    let stopped = false;
    let undone = false;
    try {
      // Tapped in time: nothing goes up, and nothing is recorded, however long the way back waits.
      const long = this.now() + UNDOING_MS;
      if ((workspace.arriving.get(left, movedId) ?? 0) > this.now())
        workspace.arriving.set(left, movedId, long);
      await unshared((unsharing) => {
        if ((unsharing.get(id) ?? 0) > this.now()) unsharing.set(id, long);
      });
      stopped =
        left === PERSONAL_SPACE && (await sync.stopBeforeMove(movedId, await this.synced(home)));
      await back({
        // (Its time was over before that: the others have it as taken out by now.)
        fresh: () => this.wasTakenOut(home, id),
        guard: this.guard(movedId, left, home, id),
      });
      undone = true;
      // It is back: whatever happens to it now is no longer about taking it out.
      await unshared((unsharing) => void unsharing.delete(id));
      await workspace.dropCopies(left, copied);
    } finally {
      if (!undone) {
        if (workspace.arriving.get(left, movedId) !== null)
          workspace.arriving.set(left, movedId, this.now());
        await unshared((unsharing) => {
          if (unsharing.has(id)) unsharing.set(id, this.now());
        }).catch(() => undefined);
      }
      this.goOn(movedId, left, home, stopped, id);
      // It synced with your own lists before: it does again.
      if (undone && home === PERSONAL_SPACE) sync.afterMove(id, wasSynced, true);
    }
  }

  /**
   * What keeps a move from anyone else while Undo is offered; called in the workspace's queue right
   * before the file moves, and again right after. `known`: the ID the others where it goes have it
   * by already (Undo), so that nothing there has to wait.
   */
  private guard(
    id: string,
    from: string,
    to: string,
    known: string | null,
  ): (movedId: string) => Promise<void> {
    const { workspace, spaces } = this.options;
    let there = known;
    /** It came into that space a moment ago and never went up: nobody there has it. */
    let unseen: boolean | null = null;
    return async (movedId) => {
      const first = unseen === null;
      const due = this.now() + MOVE_UNDO_MS;
      unseen ??= (workspace.arriving.get(from, id) ?? 0) > this.now();
      if (to !== PERSONAL_SPACE) {
        const data = this.data(to);
        // Moved out a moment ago, and back by hand: they still have it, too.
        if (first && there === null && (await data.readUnsharing()).has(id)) there = id;
        spaces.sync.hold(to, MOVE_UNDO_MS);
        if (there !== movedId) workspace.arriving.set(to, movedId, due);
        // (Once it is there again: before that it would read as deleted.)
        else if (!first) {
          await data.changeUnsharing((unsharing) => void unsharing.delete(movedId));
          await data.noteMoved(movedId, null);
          spaces.sync.sendOwn(to);
        }
      }
      if (from === PERSONAL_SPACE) return;
      spaces.sync.hold(from, MOVE_UNDO_MS);
      if (unseen) {
        // (Not before it left: a round reading the lists right now would take it for one to share.)
        if (!first) workspace.arriving.delete(from, id);
        return;
      }
      const data = this.data(from);
      const link = await data.readLink();
      if (!link || link.extra?.['ended'] !== undefined) return;
      await data.changeUnsharing((unsharing) => void unsharing.set(id, due));
      if (first) return;
      // For your other devices only: where it went, so that their copies go (D-224 Q5).
      const was = await spaces.lastHash(from, id);
      const whole = movedId === id ? workspace.textElsewhere(id, to, from) : null;
      await data.noteMoved(id, {
        to,
        at: new Date(this.now()).toISOString(),
        ...(movedId !== id && { as: movedId }),
        ...(was !== undefined && { was }),
        ...(whole !== null && { all: wholeHash(whole) }),
      });
      spaces.sync.sendOwn(from);
    };
  }

  /** That space, when your other devices get a list from there. */
  private async synced(space: string): Promise<string | null> {
    if (space === PERSONAL_SPACE) return null;
    const link = await this.data(space).readLink();
    return link && link.extra?.['ended'] === undefined ? space : null;
  }

  /** After its file moved, or didn't. `as`: the ID it has now. */
  private goOn(id: string, from: string, to: string, wasSynced: boolean, as = id): void {
    const { workspace, sync, spaces } = this.options;
    if (from === PERSONAL_SPACE)
      sync.afterMove(id, wasSynced, workspace.has(id) && workspace.spaceOf(id) === from, as);
    for (const space of [from, to]) if (space !== PERSONAL_SPACE) void spaces.sync.request(space);
  }

  /** D-190 Q15: taken out of that space before, it comes back in as a fresh copy. */
  private async wasTakenOut(space: string, id: string): Promise<boolean> {
    if (space === PERSONAL_SPACE) return false;
    return readSpaceRemoved((await this.data(space).readMeta('removed.json')) ?? undefined).has(id);
  }
}
