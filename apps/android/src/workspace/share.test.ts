import { describe, expect, it } from 'vitest';
import { readShare } from './share';
import { isNewer, newestOf } from './versions';

describe('what another app shares (MOB-03)', () => {
  const read = (text: string, subject = ''): unknown => readShare({ text, subject });
  it('makes a title and keeps the rest for the notes', () => {
    const link = 'https://docs.acme.example/guides/migrate-3';
    expect(read(link, 'Migrating to acme 3.0')).toEqual({
      title: 'Migrating to acme 3.0',
      notes: link,
    });
    expect(read(link)).toEqual({
      title: expect.stringContaining('docs.acme.example') as string,
      notes: link,
    });
    expect(read(`Migrating to acme 3.0 ${link}`)).toEqual({
      title: 'Migrating to acme 3.0',
      notes: link,
    });
    expect(read('Buy oat milk')).toEqual({ title: 'Buy oat milk', notes: '' });
    expect(read('First\nSecond\nThird')).toEqual({ title: 'First', notes: 'Second\nThird' });
    const long = 'word '.repeat(60).trim();
    expect(read(long)).toEqual({ title: expect.stringMatching(/…$/) as string, notes: long });
    expect(read('', 'Only a subject')).toEqual({ title: 'Only a subject', notes: '' });
  });
});

describe('a newer version (MOB-12)', () => {
  it('counts only the phone’s own finished releases', () => {
    const releases = [
      { tag_name: 'v2.0.0' },
      { tag_name: 'android-v1.9.0' },
      { tag_name: 'android-v1.10.0' },
      { tag_name: 'android-v1.11.0', draft: true },
      { tag_name: 'android-v1.12.0', prerelease: true },
      null,
    ];
    expect(newestOf(releases)).toBe('1.10.0');
    expect(newestOf({ message: 'rate limited' })).toBeNull();
    expect(isNewer('1.10.0', '1.9.9')).toBe(true);
    expect(isNewer('1.0.0', '1.0.0')).toBe(false);
  });
});
