import { listToken, type PickedList } from '@flint/core/shorthand';
import { formatLocalDateTime, type LocalDateTime } from '@flint/core/time';

/**
 * The shorthand a picker inserts (CAP-11, D-57): exactly what typing it would give, so chips,
 * saving and undo behave the same (CAP-03).
 */
export const PRIORITY_TOKENS = { high: '!h', medium: '!m', low: '!l' } as const;

/**
 * A list picked for `##` (D-232): what goes after `##`, kept with the text, so the list is meant
 * whatever is in its name. `id`: null for a new list.
 */
export function pickedList(id: string | null, name: string): PickedList {
  return { id, token: listToken(name) };
}

/** `@2026-11-02 15:00`: an explicit date and time the REM-02 grammar reads exactly. */
export function timeShorthand(at: LocalDateTime): string {
  return `@${formatLocalDateTime(at).replace('T', ' ')}`;
}
