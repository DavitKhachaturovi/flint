import { useEffect } from 'react';

/**
 * D-198: nothing typed is lost by going somewhere else; only Esc (or Cancel) discards. Every field
 * edited in place saves when it loses the keyboard. But a press on another row, list or note can
 * change the page before the browser moves the focus, and the field goes with what was typed in it,
 * never told it was left. So the field is left first: here, before anything reacts to the press, and
 * wherever the page changes without one (`leaveField`: Alt+←, a command).
 */
const FIELDS = [
  '.title-input',
  '.panel-title-input',
  '.page-title-input',
  '.note-title-input',
  '.quick-title-input',
  '.triage-title-input',
].join(', ');

/**
 * Presses that aren't leaving: the field's own row (its buttons act on the row being edited), its
 * right-click menu and pickers, and the clipboard history, which pastes into the field.
 */
const STAYS = '.fl-menu, .fl-picker, .clip-section';

/** The field being edited in place, if any, saves now. */
export function leaveField(): void {
  const field = document.activeElement;
  if (field instanceof HTMLElement && field.matches(FIELDS)) field.blur();
}

/** Once per window: a press anywhere else leaves the field being edited, first. */
export function useLeaveFields(): void {
  useEffect(() => {
    const down = (event: MouseEvent): void => {
      const field = document.activeElement;
      const target = event.target;
      if (!(field instanceof HTMLElement) || !field.matches(FIELDS)) return;
      if (!(target instanceof Element) || field.contains(target)) return;
      if (target.closest(STAYS) || field.closest('.row')?.contains(target)) return;
      field.blur();
    };
    window.addEventListener('mousedown', down, true);
    return () => window.removeEventListener('mousedown', down, true);
  }, []);
}
