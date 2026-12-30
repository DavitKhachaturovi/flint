import { PERSONAL_SPACE, readSpaceRemoved } from '@flint/core/spaces';
import { join } from '../sync/words';
import type { FlintFiles } from '../workspace/files';
import { NameProblem, type Done, type Workspace } from '../workspace/workspace';
import type { PhoneSpaces } from './spaces';
import { PhoneSpaceData } from './space-data';

/** SPACE-07: how long the Undo bar offers Undo (5 s), and a margin: nothing goes up before that. */
export const MOVE_UNDO_MS = 6_000;

/** What moving a list needs of your own lists' sync (`SyncService`). */
export interface OwnSync {
  /** Your lists are moving between Google Drive and OneDrive. */
  readonly busyMoving: boolean;
  stopBeforeMove(id: string): Promise<boolean>;
  afterMove(id: string, wasSynced: boolean, stillHere: boolean): void;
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
 * the PC's safeguards. In this order, so that a stop anywhere loses nothing: your own sync stops for
 * it (else it would read as deleted there), the space it leaves is told to record it as taken out
 * (the others keep their copies), nothing goes up while Undo is offered, then its file moves. What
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
    const { workspace } = this.options;
    const from = workspace.spaceOf(id);
    if (from === to) return null;
    const problem = this.problem(id, to);
    if (problem !== null) throw new NameProblem(problem);
    const fresh = await this.wasTakenOut(to, id);
    // Before anything stops for it: from here on it is quick.
    await workspace.carryTo(id, to);
    const { people, name } = this.plan(id, to).to;
    const resume = await this.prepare(id, from, to);
    try {
      const done = await workspace.moveToSpace(id, to, now, {
        fresh,
        // Undo moves it as well: the same, the other way.
        undo: async (movedId, back) => {
          const again = await this.prepare(movedId, to, from);
          try {
            await back();
          } finally {
            again();
            // It synced with your own lists before: it does again.
            if (from === PERSONAL_SPACE) resume();
          }
        },
      });
      return done && people.length > 0
        ? { ...done, label: `Shared with ${join(people)} · in ${name}` }
        : done;
    } finally {
      resume();
    }
  }

  /** Before a list's file moves; the answer is called after it did, or didn't. */
  private async prepare(id: string, from: string, to: string): Promise<() => void> {
    const { workspace, files, sync, spaces } = this.options;
    const due = this.now() + MOVE_UNDO_MS;
    if (to !== PERSONAL_SPACE) {
      spaces.sync.hold(to, MOVE_UNDO_MS);
      // A round under way too must not see it before that.
      workspace.arriving.set(id, { space: to, due });
    }
    if (from !== PERSONAL_SPACE) {
      spaces.sync.hold(from, MOVE_UNDO_MS);
      // (One that never went up has nobody to keep a copy.)
      const arrived = workspace.arriving.get(id);
      if (arrived?.space === from && arrived.due > this.now()) workspace.arriving.delete(id);
      else {
        const data = new PhoneSpaceData(files, from);
        const link = await data.readLink();
        if (link && link.extra?.['ended'] === undefined)
          await data.writeUnsharing(new Map(await data.readUnsharing()).set(id, due));
      }
    }
    const wasSynced = from === PERSONAL_SPACE && (await sync.stopBeforeMove(id));
    return () => {
      const stillHere = workspace.spaceOf(id) === PERSONAL_SPACE && workspace.has(id);
      if (from === PERSONAL_SPACE) sync.afterMove(id, wasSynced, stillHere);
      for (const space of [from, to]) if (space !== PERSONAL_SPACE) void spaces.sync.request(space);
    };
  }

  /** D-190 Q15: taken out of that space before, it comes back in as a fresh copy. */
  private async wasTakenOut(space: string, id: string): Promise<boolean> {
    if (space === PERSONAL_SPACE) return false;
    const data = new PhoneSpaceData(this.options.files, space);
    return readSpaceRemoved((await data.readMeta('removed.json')) ?? undefined).has(id);
  }
}
