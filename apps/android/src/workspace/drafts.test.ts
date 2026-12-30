import { describe, expect, it } from 'vitest';
import { DRAFT_MS, draftName, previousDraft, setAside, type Draft } from './drafts';

const draft = (text: string, files: readonly string[] = []): Draft => ({
  text,
  files,
  note: null,
  at: 1_000,
});

describe('a capture that was closed (CAP-08, D-220)', () => {
  it('is set aside, in the place of the one before', () => {
    expect(setAside(draft('Call Alex'), draft('Older'))?.text).toBe('Call Alex');
    expect(setAside(draft('', ['attachments/a.png']), null)?.files).toHaveLength(1);
  });

  it('leaves the one before when nothing was written', () => {
    expect(setAside(draft(' \n'), draft('Older'))?.text).toBe('Older');
    expect(setAside(draft(''), null)).toBeNull();
  });

  it('is offered for a day', () => {
    const kept = draft('Call Alex');
    expect(previousDraft(kept, kept.at + DRAFT_MS - 1)).toBe(kept);
    expect(previousDraft(kept, kept.at + DRAFT_MS)).toBeNull();
    expect(previousDraft(undefined, 0)).toBeNull();
  });

  it('is named by its first words, or by its files', () => {
    expect(draftName(draft('\nCall Alex\nabout the invoice'))).toBe('Call Alex');
    expect(draftName(draft('', ['a', 'b']))).toBe('2 files');
  });
});
