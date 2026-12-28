import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromDate } from '@flint/core/time';
import type { ReminderTask, ToastPlan } from './reminders.js';

vi.mock('electron', () => ({ powerMonitor: { on: () => undefined } }));
const { ReminderService } = await import('./reminder-service.js');

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flint-reminders-'));
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const task = (id: string, at: Date, listId = 'inbox'): ReminderTask => ({
  id,
  listId,
  listName: listId,
  title: id,
  at: fromDate(at),
  done: false,
  muted: false,
});

describe('the reminders’ state on this PC (REM-07, D-198)', () => {
  const tasks: ReminderTask[] = [];
  let lists: string[] = ['inbox'];
  const start = async (at: Date) => {
    vi.setSystemTime(at);
    const shown: string[] = [];
    const service = await ReminderService.start({
      statePath: join(folder, 'reminders-state.json'),
      tasks: () => tasks,
      lists: () => lists,
      show: (plan: ToastPlan) =>
        shown.push(...plan.separate.map((each) => `${each.label} | ${each.title}`)),
      log: () => undefined,
    });
    return { service, shown };
  };
  const saved = (): Promise<string> =>
    readFile(join(folder, 'reminders-state.json'), 'utf8').catch(() => '');
  beforeEach(() => {
    tasks.length = 0;
    lists = ['inbox'];
  });

  it('the first start is only once: what passes while Flint is closed after it is missed', async () => {
    tasks.push(task('before', new Date(2026, 2, 10, 9, 0)));
    const first = await start(new Date(2026, 2, 10, 10, 0));
    expect(first.shown).toEqual([]);
    first.service.stop();
    tasks.length = 0;
    await vi.waitFor(async () => expect(await saved()).toContain('since'));
    tasks.push(task('next day', new Date(2026, 2, 11, 9, 0)));
    const second = await start(new Date(2026, 2, 11, 10, 0));
    second.service.stop();
    expect(second.shown).toEqual(['Missed reminder | next day']);
  });

  it('a first start with nothing to remember still says when it was', async () => {
    const first = await start(new Date(2026, 2, 10, 10, 0));
    first.service.stop();
    await vi.waitFor(async () => expect(await saved()).toContain('since'));
  });

  it('an update keeps ringing: a state from before D-198 has no first start', async () => {
    await writeFile(join(folder, 'reminders-state.json'), '{"fired":{}}');
    tasks.push(task('missed', new Date(2026, 2, 10, 9, 0)));
    const { service, shown } = await start(new Date(2026, 2, 10, 10, 0));
    service.stop();
    expect(shown).toEqual(['Missed reminder | missed']);
  });

  it('a list that arrives whole is quiet about the past; later tasks in it ring', async () => {
    await writeFile(join(folder, 'reminders-state.json'), '{"fired":{}}');
    const { service, shown } = await start(new Date(2026, 2, 10, 10, 0));
    lists = ['inbox', 'home'];
    tasks.push(task('rang elsewhere', new Date(2026, 2, 10, 8, 0), 'home'));
    service.check();
    expect(shown).toEqual([]);
    tasks.push(task('arrived late', new Date(2026, 2, 10, 9, 0), 'home'));
    service.check();
    service.stop();
    expect(shown).toEqual(['Missed reminder | arrived late']);
  });
});
