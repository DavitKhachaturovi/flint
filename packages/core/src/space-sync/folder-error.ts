/** A local file changed in a way the round must not write over: the round stops, nothing lost. */
export class SpaceFolderError extends Error {
  /** `waiting`: a list moved out whose Undo isn't gone yet (D-190 Q15): the round waits. */
  readonly problem: 'gone' | 'unreadable' | 'changed' | 'taken' | 'waiting';

  constructor(problem: SpaceFolderError['problem'], message: string) {
    super(message);
    this.name = 'SpaceFolderError';
    this.problem = problem;
  }
}
