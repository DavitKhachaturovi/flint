import { describe, expect, it } from 'vitest';
import { MemoryFiles } from './memory-files';
import { planReminders, type Alarm } from './reminder-plan';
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
