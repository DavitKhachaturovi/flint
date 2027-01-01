import type { Picked } from '@flint/core/shorthand';

/** What was picked in the small window, where there is none for a text without one (SPACE-04). */
export function pickedOf(id = '', token = ''): Picked | null {
  if (token !== '') return { id: id === '' ? null : id, token };
  return id === '' ? null : id;
}
