import type { HotkeyName } from './ipc.js';

/**
 * Every shortcut worth knowing, in one list (D-80, D-100): the `?` sheet shows it (D-186: also
 * where the four global hotkeys change), and Settings' search and the Ctrl+K palette read it.
 * Keep it in step with docs/03 §3.
 */

export interface Shortcut {
  readonly keys: string;
  readonly action: string;
  /** D-186: a global hotkey, changed in the sheet (its keys are the ones set now). */
  readonly hotkey?: HotkeyName;
}

export interface ShortcutGroup {
  readonly name: string;
  readonly shortcuts: readonly Shortcut[];
  /** More words the sheet's filter and Settings' search find the group by. */
  readonly keywords?: string;
}

export const SHORTCUTS: readonly ShortcutGroup[] = [
  {
    // D-186: the only group that changes (click a key cap in the sheet).
    name: 'Anywhere in Windows',
    keywords: 'hotkey hotkeys global',
    shortcuts: [
      { keys: 'Ctrl+Shift+Space', action: 'Quick capture', hotkey: 'capture' },
      // CAP-12, D-198.
      { keys: 'Ctrl+J', action: 'In quick capture: write a quick note instead of a task' },
      { keys: 'Ctrl+Shift+X', action: 'Capture the selected text', hotkey: 'selection' },
      { keys: 'Ctrl+Alt+Space', action: 'Show or hide mini mode', hotkey: 'mini' },
      // MINI-02, D-157: the selection into mini's note.
      {
        keys: 'Ctrl+Alt+X',
        action: 'Capture the selected text into mini mode’s note',
        hotkey: 'miniSelection',
      },
    ],
  },
  {
    name: 'Anywhere in Flint',
    shortcuts: [
      { keys: 'Ctrl+N', action: 'New task in the open list' },
      { keys: 'Ctrl+Shift+N', action: 'New list or note' },
      { keys: 'Ctrl+Shift+S', action: 'Switch space' },
      { keys: 'Ctrl+Shift+J', action: 'Quick note' },
      { keys: 'Ctrl+Shift+H', action: 'Paste from clipboard history' },
      { keys: 'Ctrl+F', action: 'Find in the list or note' },
      { keys: 'Ctrl+Z / Ctrl+Y', action: 'Undo / redo' },
      { keys: 'Alt+← / Alt+→', action: 'Back / forward' },
      { keys: 'Ctrl+\\', action: 'Show or hide the side panel' },
      { keys: 'Ctrl+= / Ctrl+− / Ctrl+0', action: 'Interface size' },
    ],
  },
  {
    name: 'A task list',
    shortcuts: [
      { keys: '↑ / ↓', action: 'Select the task above or below' },
      { keys: 'Shift+↑ / Shift+↓', action: 'Select several' },
      { keys: 'Ctrl+A', action: 'Select every open task' },
      { keys: 'Enter', action: 'Edit the selected task' },
      { keys: 'N', action: 'Add a task (the composer)' },
      { keys: 'Space', action: 'Complete or reopen' },
      { keys: '1 / 2 / 3 / 0', action: 'Priority low, medium, high, none' },
      { keys: 'P', action: 'Pin to Today, or unpin' },
      // FOCUS-02 (D-170).
      { keys: 'F', action: 'Send to Focus, or take out' },
      { keys: 'R', action: 'Set or change the reminder' },
      { keys: 'G', action: 'Give to Claude (Claude Code)' },
      { keys: 'Alt+↑ / Alt+↓', action: 'Move the task up or down' },
      { keys: 'Tab / Shift+Tab', action: 'Make a subtask, or not' },
      { keys: '→ / ←', action: 'Open or close the notes' },
      { keys: 'Shift+Enter', action: 'Open the task as a page' },
      { keys: 'Delete', action: 'Delete (to Trash, with Undo)' },
      { keys: 'Shift+F10', action: 'The task’s menu' },
      { keys: 'Esc', action: 'Clear the selection' },
      { keys: 'T', action: 'Triage Inbox (in Inbox)' },
    ],
  },
  {
    // FOCUS-01 to FOCUS-03 (D-170): on the Focus page.
    name: 'Focus',
    shortcuts: [
      { keys: 'Shift+Space', action: 'Start or pause the timer' },
      { keys: 'Shift+F', action: 'Focus on this (the active task)' },
      { keys: '− / +', action: 'One session fewer or more (the estimate)' },
      { keys: 'F', action: 'Take the task out of Focus' },
    ],
  },
  {
    // TASK-14, D-113: one task at a time.
    name: 'Inbox triage',
    shortcuts: [
      { keys: 'M', action: 'Move to a list (next task)' },
      { keys: 'Space', action: 'Done (next task)' },
      { keys: 'Delete', action: 'Delete (next task)' },
      { keys: '3 / 2 / 1 / 0', action: 'Priority high, medium, low, none' },
      { keys: 'P', action: 'Pin to Today, or unpin' },
      { keys: 'R', action: 'Set the reminder' },
      { keys: 'E', action: 'Edit the title' },
      { keys: '→ / Enter', action: 'Keep in Inbox (next task)' },
      { keys: '←', action: 'Back to the previous task' },
      { keys: 'Ctrl+Z', action: 'Undo the last one' },
      { keys: 'Esc', action: 'Leave triage' },
    ],
  },
  {
    name: 'Editing a task',
    shortcuts: [
      { keys: 'Enter', action: 'Save and start the next task' },
      { keys: 'Shift+Enter', action: 'Go on into its notes' },
      { keys: 'Esc', action: 'Stop editing (it is saved)' },
      { keys: '!h !m !l', action: 'Priority, as you type' },
      { keys: '##list', action: 'Send it to a list' },
      { keys: '@15:00, @tomorrow', action: 'A reminder' },
    ],
  },
  {
    name: 'Notes',
    shortcuts: [
      { keys: '/', action: 'Insert a block (slash commands)' },
      { keys: 'Ctrl+B / Ctrl+I / Ctrl+E', action: 'Bold / italic / inline code' },
      { keys: 'Ctrl+Shift+V', action: 'Paste as plain text' },
      { keys: 'Ctrl+Shift+M', action: 'Monospace for this note' },
      { keys: 'Ctrl+Shift+E', action: 'Source mode for this note' },
      {
        keys: 'Shift+arrows / Shift+click',
        action: 'Select cells in a table (Ctrl+C copies them, Delete clears them)',
      },
    ],
  },
  {
    // MINI-01, D-109 (Q7): letters only while no text field has the caret.
    name: 'Mini mode',
    shortcuts: [
      { keys: 'Ctrl+1 / 2 / 3', action: 'Today / the list tab / Note' },
      // MINI-03, D-158: the second tab shows any task list.
      { keys: 'Click the list tab again', action: 'Choose the list it shows' },
      { keys: '↑ / ↓', action: 'Move the selection' },
      { keys: 'Space', action: 'Complete or reopen' },
      { keys: 'P', action: 'Pin to Today, or unpin' },
      { keys: 'Enter', action: 'Open the task in the main window' },
      { keys: 'N', action: 'Add a task (the composer)' },
      { keys: 'D / S / O', action: 'A reminder card: Done / Snooze 10m / Open' },
      // FOCUS-06 (D-170): Focus chosen in the list tab.
      { keys: 'Shift+Space', action: 'Start or pause the Focus timer' },
      { keys: 'Esc', action: 'Clear the selection, or leave the field' },
      // MINI-04, D-177: the tab at the screen's edge.
      { keys: 'Ctrl+M', action: 'Collapse to the edge' },
      { keys: 'Hover the edge tab', action: 'Peek at mini mode (a click opens it)' },
    ],
  },
];
