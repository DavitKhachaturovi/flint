import { generateId } from '@flint/core';
import { fromDate } from '@flint/core/time';
import { flintSystem } from '../modules/flint-system';

/** MEDIA-02: `2026-12-25-101500-k3f9`, as on the PC; Android adds the extension. */
export function attachmentBase(now = new Date()): string {
  const { year, month, day, hour, minute } = fromDate(now);
  const two = (value: number): string => String(value).padStart(2, '0');
  const time = `${two(hour)}${two(minute)}${two(now.getSeconds())}`;
  return `${year}-${two(month)}-${two(day)}-${time}-${generateId(() => false)}`;
}

/** Copies what the user chooses into the Flint folder: the links to it. */
export async function pickAttachments(
  kind: 'gallery' | 'camera' | 'file',
): Promise<readonly string[]> {
  return (await flintSystem.pick(kind, attachmentBase())).map(({ path }) => path);
}
