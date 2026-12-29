import { parseCapture, type CaptureParse } from '@flint/core/shorthand';
import { describe, expect, it } from 'vitest';
import { readEdit, startEdit, toSave, typed } from './title-edit';

const NOW = new Date(2026, 2, 10, 11, 20);
const lists = [{ id: 'uni1', name: 'Unicorn', mode: 'tasks' as const }];
const parse = (text: string): CaptureParse => parseCapture(text, { now: NOW, lists });

describe('a title while it is edited (MOB-06, D-45)', () => {
  it('reads what is typed, and shows where it is', () => {
    const edit = typed(startEdit('Call Alex'), 'Call Alex @15m !h ##unicorn');
    const { parsed, tokens } = readEdit(edit, parse);
    expect(parsed).toMatchObject({
      title: 'Call Alex',
      priority: 'high',
      reminder: { hour: 11, minute: 35 },
      target: { kind: 'existing', list: { id: 'uni1' } },
    });
    expect(tokens.map(({ start, end }) => edit.text.slice(start, end))).toEqual([
      '@15m',
      '!h',
      '##unicorn',
    ]);
  });

  it('leaves the shorthand that was in the title alone', () => {
    const edit = typed(startEdit('Ask @15:00 about ##infra'), 'Ask @15:00 about ##infra !l');
    const { parsed, tokens } = readEdit(edit, parse);
    expect(parsed).toMatchObject({
      title: 'Ask @15:00 about ##infra',
      reminder: null,
      priority: 'low',
      target: { kind: 'inbox' },
    });
    expect(tokens.map(({ start, end }) => edit.text.slice(start, end))).toEqual(['!l']);
    expect(toSave(edit)).toBe('Ask \\@15:00 about \\##infra !l');
  });

  it('counts a list chosen from the menu, and keeps the title on one line', () => {
    const edit = typed(startEdit('Ship it now'), 'Ship ##unicorn it now', true);
    expect(readEdit(edit, parse).parsed.target).toMatchObject({ kind: 'existing' });
    expect(typed(startEdit('One'), 'One\ntwo').text).toBe('One two');
    expect(typed(startEdit(''), 'New !m').inert).toEqual([]);
  });
});
