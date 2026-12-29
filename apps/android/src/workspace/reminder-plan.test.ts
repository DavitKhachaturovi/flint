import { describe, expect, it } from 'vitest';
import { MemoryFiles } from './memory-files';
import { missedReminders, planReminders, type Alarm } from './reminder-plan';
import { Workspace } from './workspace';

const NOW = new Date(2026, 2, 10, 11, 20, 5);
const AT = new Date(2026, 2, 10, 15);
const INBOX = `---
flint: 1
id: inbox
mode: tasks
---
- [ ] Review the plan [reminder:: 2026-03-10T15:00] [priority:: high] [id:: aa11]
`;
const ALARM: Alarm = {
  id: 'aa11',
  at: AT.getTime(),
  title: 'Review the plan',
  text: '15:00 · high priority',
  list: 'Inbox',
};
const open = (): Promise<Workspace> => Workspace.open(new MemoryFiles({ 'Inbox.md': INBOX }), NOW);
const NOTHING = { schedule: [], cancel: [], clear: [] };

describe('Android’s alarms follow the reminders (MOB-08)', () => {
  it('sets a new one, and leaves one that is right alone', async () => {
    const flint = await open();
    expect(planReminders(flint, [], [], NOW)).toEqual({ ...NOTHING, schedule: [ALARM] });
    expect(planReminders(flint, [ALARM], [], NOW)).toEqual(NOTHING);
  });

  it('says nothing of the task when its text is hidden (REM-10)', async () => {
    const flint = await open();
    const [alarm] = planReminders(flint, [ALARM], [], NOW, true).schedule;
    expect(alarm).toEqual({ ...ALARM, title: 'Flint reminder', text: '', list: '' });
  });

  it('sets it again when its time, title or priority changed', async () => {
    const flint = await open();
    await flint.editTitle('aa11', 'Review the new plan !l', NOW);
    expect(planReminders(flint, [ALARM], [], NOW).schedule).toEqual([
      { ...ALARM, title: 'Review the new plan', text: '15:00 · low priority' },
    ]);
  });

  it('cancels it when the task is done, turned off or gone', async () => {
    const flint = await open();
    await flint.setMuted('aa11', true, NOW);
    expect(planReminders(flint, [ALARM], [], NOW).cancel).toEqual(['aa11']);
    await flint.setMuted('aa11', false, NOW);
    await flint.setDone('aa11', true, NOW);
    expect(planReminders(flint, [ALARM], [], NOW).cancel).toEqual(['aa11']);
    await flint.deleteTask('aa11', NOW);
    expect(planReminders(flint, [ALARM], [], NOW).cancel).toEqual(['aa11']);
  });

  it('never cancels one that is due and has not rung yet', async () => {
    const flint = await open();
    expect(planReminders(flint, [ALARM], [], AT)).toEqual(NOTHING);
    expect(planReminders(flint, [ALARM], [], new Date(AT.getTime() + 1_500))).toEqual(NOTHING);
  });

  it('takes a notification away once its task is dealt with, not before', async () => {
    const flint = await open();
    const after = new Date(AT.getTime() + 60_000);
    expect(planReminders(flint, [], ['aa11'], after)).toEqual(NOTHING);
    await flint.setReminder(
      'aa11',
      { year: 2026, month: 3, day: 10, hour: 16, minute: 0, second: 0 },
      after,
    );
    expect(planReminders(flint, [], ['aa11'], after)).toMatchObject({
      schedule: [{ id: 'aa11' }],
      clear: ['aa11'],
    });
    await flint.setDone('aa11', true, after);
    expect(planReminders(flint, [], ['aa11'], after).clear).toEqual(['aa11']);
  });
});

describe('reminders that arrive too late (REM-07, D-198, MOB-13)', () => {
  const list = (id: string, ...lines: string[]): string =>
    `---\nflint: 1\nid: ${id}\nmode: tasks\n---\n${lines.map((line) => `- [ ] ${line}\n`).join('')}`;
  const minutes = (count: number): Date => new Date(NOW.getTime() + count * 60_000);
  /** Another device's change arrives. */
  const arrives = async (flint: Workspace, id: string, text: string): Promise<void> => {
    await flint.syncWrite(id, text, 'Unicorn', await flint.syncText(id));
  };

  it('shows one whose time passed before it got here, once', async () => {
    const flint = await open();
    const { show: nothing, rung } = missedReminders(flint, undefined, 'a', NOW);
    expect(nothing).toEqual([]);
    const task = 'Call Alex [reminder:: 2026-03-10T11:25] [id:: bb11]';
    await arrives(flint, 'inbox', list('inbox', task));
    const first = missedReminders(flint, rung, 'a', minutes(10));
    expect(first.show).toEqual([
      {
        id: 'bb11',
        at: new Date(2026, 2, 10, 11, 25).getTime(),
        title: 'Call Alex',
        text: 'Missed · 11:25',
        list: 'Inbox',
      },
    ]);
    expect(missedReminders(flint, first.rung, 'a', minutes(11)).show).toEqual([]);
    // Another day, and with nothing of the task.
    const [next] = missedReminders(flint, rung, 'a', minutes(24 * 60)).show;
    expect(next?.text).toBe('Missed · 10 Mar 11:25');
    const [hidden] = missedReminders(flint, rung, 'a', minutes(10), true).show;
    expect(hidden).toMatchObject({ title: 'Flint reminder', text: '' });
  });

  it('leaves the ones to come, off, done or already rung here alone', async () => {
    const flint = await open();
    const { rung } = missedReminders(flint, undefined, null, NOW);
    // This phone had the alarm for 15:00: Android rang it.
    expect(missedReminders(flint, rung, null, new Date(AT.getTime() + 600_000)).show).toEqual([]);
    await arrives(
      flint,
      'inbox',
      list(
        'inbox',
        'Later [reminder:: 2026-03-10T18:00] [id:: cc11]',
        'Off [reminder:: 2026-03-10T11:22] [muted:: true] [id:: dd11]',
      ),
    );
    expect(missedReminders(flint, rung, null, minutes(10)).show).toEqual([]);
  });

  it('is silent about what passed before Flint or its sync started here, or in a new list', async () => {
    const old = 'Old [reminder:: 2026-03-09T10:00] [id:: ee11]';
    const flint = await open();
    const { rung } = missedReminders(flint, undefined, null, NOW);
    await arrives(flint, 'inbox', list('inbox', old));
    // Connected just now: another device's Inbox joins this one.
    expect(missedReminders(flint, rung, 'alex@example.com', minutes(1)).show).toEqual([]);
    await arrives(
      flint,
      'uni1',
      list('uni1', 'New list [reminder:: 2026-03-10T11:21] [id:: ff11]'),
    );
    const joined = missedReminders(flint, rung, null, minutes(10));
    expect(joined.show).toEqual([]);
    // From then on the list is known, and what comes too late in it counts.
    await arrives(flint, 'uni1', list('uni1', 'Next [reminder:: 2026-03-10T11:28] [id:: gg11]'));
    expect(missedReminders(flint, joined.rung, null, minutes(20)).show).toHaveLength(1);
  });

  it('rings again what Android dropped (Force stop)', async () => {
    const flint = await open();
    const late = new Date(AT.getTime() + 600_000);
    expect(planReminders(flint, [ALARM], [], late).schedule).toEqual([ALARM]);
  });
});
