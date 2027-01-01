import { listToken, resolveList } from './lists.js';
import { parseCapture, type CaptureParse, type ShorthandContext } from './parse.js';

/**
 * What was chosen in a `##` menu or list picker (SPACE-04, D-232): a list, and how its `##` was
 * written into the text; no ID: "New list", also where a list of a like name is there.
 */
export interface PickedList {
  readonly id: string | null;
  /** What stands after `##` (`listToken`). */
  readonly token: string;
}

/** An ID alone: kept by an earlier version of the phone. */
export type Picked = string | PickedList;

/** A letter no list is called by: it stands for the picked list's name while the text is read. */
const STAND_IN = '\u318e';

/** Where the line has `##token`, the last one. */
function lastAt(line: string, token: string): number {
  const sign = `##${token}`;
  for (
    let at = line.lastIndexOf(sign);
    at !== -1;
    at = at === 0 ? -1 : line.lastIndexOf(sign, at - 1)
  ) {
    const before = line[at - 1];
    const after = line[at + sign.length];
    if ((before === undefined || /\s/.test(before)) && (after === undefined || /\s/.test(after)))
      return at;
  }
  return -1;
}

/**
 * Reads a capture with what was picked: it wins while its `##` is the one that counts, whatever is in
 * its name ("R&D"), if another list is called nearly so, and if it was renamed since. Nothing picked:
 * as `parseCapture`.
 */
export function parsePicked(
  text: string,
  context: ShorthandContext,
  picked: Picked | null,
): CaptureParse {
  if (picked === null) return parseCapture(text, context);
  const { lists } = context;
  const line = text.split(/[\r\n]/, 1)[0] ?? '';
  /** The text read with `##token` as one sign; null when that isn't the `##` that counts. */
  const readWith = (token: string, target: CaptureParse['target']): CaptureParse | null => {
    const at = token === '' ? -1 : lastAt(line, token);
    if (at === -1) return null;
    // (As long as the name it stands for: every place in the text stays where it is.)
    const name = STAND_IN.repeat(token.length);
    const from = at + 2;
    const parsed = parseCapture(text.slice(0, from) + name + text.slice(from + token.length), {
      ...context,
      lists: [{ id: '', name, mode: 'tasks' }, ...lists],
    });
    const counts = parsed.tokens.some(
      ({ kind, role, start }) => kind === 'list' && role === 'winner' && start === at,
    );
    return counts ? { ...parsed, target } : null;
  };
  const id = typeof picked === 'string' ? picked : picked.id;
  if (id === null) {
    const { token } = picked as PickedList;
    // Made meanwhile: that list. A name Windows can't use, or a note's, is read as typed.
    const found = resolveList(token, lists);
    const target = found.kind === 'close-match' ? { kind: 'new' as const, name: token } : found;
    const usable = target.kind === 'existing' || target.kind === 'new';
    return (usable ? readWith(token, target) : null) ?? parseCapture(text, context);
  }
  const list = lists.find((each) => each.id === id && each.mode === 'tasks');
  if (list) {
    const token = typeof picked === 'string' ? listToken(list.name) : picked.token;
    const parsed = readWith(token, { kind: 'existing', list });
    if (parsed) return parsed;
  }
  // Its name was typed on: of several lists with one name, the picked one is meant.
  const first = [...lists].sort((a, b) => Number(b.id === id) - Number(a.id === id));
  return parseCapture(text, { ...context, lists: first });
}
