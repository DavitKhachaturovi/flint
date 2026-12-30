/**
 * What was being captured when the sheet was closed (CAP-08, D-220): set aside, not in the way of the
 * next one, and back with Restore. Android stopping Flint in the middle isn't closing: that draft is
 * there again by itself.
 */
export interface Draft {
  readonly text: string;
  /** `attachments/…`. */
  readonly files: readonly string[];
  /** For a note (CAP-12): its ID, `+` for a new one, null for today's latest; null: a task. */
  readonly note: { readonly id: string | null } | null;
  /** When it was set aside, epoch ms. */
  readonly at: number;
}

/** After a day nobody misses it. */
export const DRAFT_MS = 24 * 60 * 60_000;

/** The previous draft after closing on `draft`: that one, or the older one when it was empty. */
export function setAside(draft: Draft, before: Draft | null): Draft | null {
  return draft.text.trim() === '' && draft.files.length === 0 ? before : draft;
}

/** The one to offer now, if any. */
export function previousDraft(kept: Draft | null | undefined, now: number): Draft | null {
  return kept && now - kept.at < DRAFT_MS && kept.at <= now ? kept : null;
}

/** Its first words, or what it held. */
export function draftName({ text, files }: Draft): string {
  const line = text.trim().split('\n', 1)[0] ?? '';
  if (line !== '') return line;
  return files.length === 1 ? '1 file' : `${files.length} files`;
}
