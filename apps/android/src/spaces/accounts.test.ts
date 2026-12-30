import { describe, expect, it } from 'vitest';
import { MemoryFiles } from '../workspace/memory-files';
import { Accounts } from './accounts';

const ALEX = 'alex@example.com';
const WORK = 'microsoft:alex@contoso.example';

async function open(own: string | null, files = new MemoryFiles()) {
  const phone = {
    own,
    /** Who signs in next, and which Microsoft accounts let Flint open all their files. */
    next: null as string | null,
    opens: new Set<string>(),
    kept: null as readonly string[] | null,
    asked: [] as string[],
  };
  const accounts = new Accounts({
    files,
    own: () => phone.own,
    signIn: (provider, hint) => {
      phone.asked.push(`${provider} ${hint ?? ''}`.trim());
      if (phone.next !== null && provider === 'microsoft')
        phone.opens.add(`microsoft:${phone.next}`);
      return Promise.resolve(phone.next);
    },
    opens: (key) => Promise.resolve(!key.startsWith('microsoft:') || phone.opens.has(key)),
    tidy: (needed) => {
      phone.kept = needed;
      return Promise.resolve();
    },
  });
  await accounts.load();
  return { accounts, phone, files };
}

describe('accounts for spaces (SPACE-10, D-224 Q2)', () => {
  it('shows the spaces of your lists’ Google account by itself, never a Microsoft one’s', async () => {
    const google = await open(ALEX);
    expect(google.accounts.list()).toEqual([
      { key: ALEX, provider: 'google', address: ALEX, lists: true, spaces: true },
    ]);
    const microsoft = await open(WORK);
    expect(microsoft.accounts.forSpaces()).toEqual([]);
    expect(microsoft.accounts.list()).toMatchObject([{ lists: true, spaces: false }]);
    expect((await open(null)).accounts.list()).toEqual([]);
  });

  it('keeps a sign-in that is just being written down', async () => {
    const files = new MemoryFiles();
    const { accounts, phone } = await open(ALEX, files);
    phone.next = 'alex@contoso.example';
    let during: readonly string[] = [];
    const write = files.write.bind(files);
    files.write = (path, text) => {
      during = accounts.needed();
      return write(path, text);
    };
    await accounts.add('microsoft');
    expect(during).toContain(WORK);
    expect(accounts.needed()).toEqual([ALEX, WORK]);
  });

  it('adds others, remembers them, and asks Microsoft for all files only then', async () => {
    const { accounts, phone, files } = await open(WORK);
    expect(await accounts.add('google')).toBeNull();
    phone.next = 'alex@contoso.example';
    expect(await accounts.turnOn(WORK)).toBe(true);
    expect(phone.asked).toEqual(['google', 'microsoft alex@contoso.example']);
    phone.next = 'sam@example.com';
    await accounts.add('google');
    expect(accounts.forSpaces()).toEqual([WORK, 'sam@example.com']);
    const later = await open(WORK, files);
    expect(later.accounts.forSpaces()).toEqual([WORK, 'sam@example.com']);
  });

  it('turns an account’s spaces off, keeping the sign-in your lists need', async () => {
    const { accounts, phone } = await open(ALEX);
    phone.next = 'alex@contoso.example';
    await accounts.add('microsoft');
    await accounts.turnOff(WORK);
    expect(phone.kept).toEqual([ALEX]);
    await accounts.turnOff(ALEX);
    expect(accounts.list()).toMatchObject([{ key: ALEX, lists: true, spaces: false }]);
    expect(phone.kept).toEqual([ALEX]);
    await accounts.turnOn(ALEX);
    expect(accounts.forSpaces()).toEqual([ALEX]);
  });

  it('keeps an account’s spaces when your lists move away from it', async () => {
    const { accounts, phone } = await open(ALEX);
    await accounts.settle();
    phone.own = WORK;
    await accounts.settle();
    expect(accounts.list()).toMatchObject([
      { key: WORK, lists: true, spaces: false },
      { key: ALEX, lists: false, spaces: true },
    ]);
  });
});
