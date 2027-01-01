import { listToken, parseCapture, type CaptureParse, type ListInfo } from '@flint/core/shorthand';

/**
 * What was chosen in the `##` menu (SPACE-04): a list, and how its `##` was written into the text;
 * no list: "New list", also where a list of a like name is there. (An ID alone: kept by an earlier version.)
 */
export type Picked = string | { readonly id: string | null; readonly token: string };

/** From the small window, where there is none for a text without one. */
export function pickedOf(id = '', token = ''): Picked | null {
  if (token !== '') return { id: id === '' ? null : id, token };
  return id === '' ? null : id;
}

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
 * its name ("R&D"), if another list is called nearly so, and if it was renamed since.
 */
export function parsePicked(
  text: string,
  now: Date,
  lists: readonly ListInfo[],
  picked: Picked | null,
): CaptureParse {
  if (picked === null) return parseCapture(text, { now, lists });
  const id = typeof picked === 'string' ? picked : picked.id;
  const line = text.split('\n', 1)[0] ?? '';
  if (id === null) {
    const parsed = parseCapture(text, { now, lists });
    const sign = parsed.tokens.find(({ kind, role }) => kind === 'list' && role === 'winner');
    const mine =
      sign && line.slice(sign.start, sign.end) === `##${(picked as { token: string }).token}`;
    return mine ? parseCapture(text, { now, lists, chooseNewList: true }) : parsed;
  }
  const list = lists.find((each) => each.id === id);
  if (list) {
    const token = typeof picked === 'string' ? listToken(list.name) : picked.token;
    const at = lastAt(line, token);
    if (at !== -1) {
      // (As long as the name it stands for: every place in the text stays where it is.)
      const name = STAND_IN.repeat(token.length);
      const from = at + 2;
      const parsed = parseCapture(text.slice(0, from) + name + text.slice(from + token.length), {
        now,
        lists: [{ ...list, name }, ...lists.filter((each) => each !== list)],
      });
      if (parsed.target.kind === 'existing' && parsed.target.list.id === id)
        return { ...parsed, target: { kind: 'existing', list } };
    }
  }
  // Its name was typed on: of several lists with one name, the picked one is meant.
  const first = [...lists].sort((a, b) => Number(b.id === id) - Number(a.id === id));
  return parseCapture(text, { now, lists: first });
}
