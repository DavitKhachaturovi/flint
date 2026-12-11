import { findConflicts } from '@flint/core/sync';
import { describe, expect, it } from 'vitest';
import { conflictButtons } from './conflict-view.js';

/** SPACE-08: in a shared space, the conflict card names the person ("Use Nino's"). */
describe('the conflict card’s buttons', () => {
  const block = (header: string) => {
    const [found] = findConflicts(['Leave at 9.', header, '> Leave at 10.']);
    if (!found) throw new Error('no callout');
    return found;
  };

  it('a space’s callout: Use Nino’s', () => {
    const buttons = conflictButtons(
      block(
        "> [!conflict] Also changed by Nino on NINO-PC, 10 Mar 9:52 (the 1 line above is ALEX-PC's)",
      ),
      'ALEX-PC',
    );
    expect(buttons.map((button) => button.label)).toEqual(["Use Nino's", 'Keep mine', 'Keep both']);
  });

  it('personal sync’s callout: Use WORK-PC’s, as before', () => {
    const buttons = conflictButtons(
      block("> [!conflict] Also changed on WORK-PC, 10 Mar 9:52 (the 1 line above is ALEX-PC's)"),
      'ALEX-PC',
    );
    expect(buttons[0]?.label).toBe("Use WORK-PC's");
  });
});
