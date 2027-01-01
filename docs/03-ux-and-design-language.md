# 03 — UX & Design Language

Flint should feel **calm, fast, and comfortable**. It is not a dashboard: it never dumps information on the user. This document defines how Flint looks, moves, and responds to input.

---

## 1. Design philosophy

- **Comfort over density.** Generous spacing, few elements per screen, nothing competing for attention. The user should feel relaxed opening Flint, not overwhelmed.
- **No clutter, ever.** Metadata stays hidden until it's useful: shown on hover/selection, or as a tiny indicator. A task row is primarily its text.
- **Meaning without reading.** State is communicated visually (priority stripe, bell, body indicator, check) instead of text labels.
- **Progressive disclosure.** One-line tasks expand into bodies; the Completed section collapses; settings stay in settings.
- **Speed is part of the design.** Nothing the user waits on should take longer than 100 ms; animations never exceed ~150 ms (see Motion).
- **Not a project-management tool.** If a UI element exists mainly to "manage" (fields, statuses, assignees), it does not belong (01, Non-goals).

---

## 2. Interaction model: Navigate vs Edit

Task lists are keyboard-driven, and single keys like **Space** and **1/2/3/0** are commands. But users also type spaces and digits *into* tasks. So every task list has two clearly distinct states:

| State | What's happening | Keys mean |
|---|---|---|
| **Navigate** | A row is *selected* (highlighted), no text cursor | Commands (Space completes, 3 sets high priority, ↑/↓ moves selection) |
| **Edit** | A text cursor is *inside* a task's text | Typing (Space is a space, 3 is a 3) |

- **Enter** → Edit state. **Esc** → back to Navigate (with the same row selected).
- **Mouse (D-89, supersedes D-71's click-to-edit):** a single click on a task **always selects it**, wherever it lands, the title's text included. Editing starts only with a **double-click**, or a **second single click on an already-selected row** (D-76, as in Explorer); the caret lands where the click was on the title (at the end beside it). A link in a title opens with a click on an already-selected row, or with **Ctrl+click** from any state (which marks nothing). Ctrl/Shift+click still mark rows (TASK-07).
- *Superseded by D-89:* **Mouse (D-71, replaces click-to-select-then-click-to-edit):** clicking a task's **title text** enters Edit directly, with the caret where you clicked, and the row stays highlighted; clicking **empty row space** only selects; **double-click** anywhere on the row edits; Esc returns to the selected row. **Proposed:** the caret lands at the matching place in the raw text (markup characters such as `**` counted); clicking a link in a title still opens it; Ctrl/Shift+click selects (TASK-07); a press that becomes a drag never edits.
- **D-74:** a click on another task's text goes **straight into editing** on that row: no selection glide first. The **editing row looks like a dark input field**, like the composer (`--fl-ground-well` with a subtle edge), so Edit is clearly different from a selected row (09 §8).
- **D-76:** a **second single click** on an already-selected row (outside its text) enters Edit too, like renaming in Explorer; a double-click edits from any state. The field eases in when Edit starts and glides when Edit moves to another row (Enter on a new row, a click on another task's text).
- **D-77: nothing is selected when a list opens**; the first ↓ (or ↑) selects the first row, so a single click never unexpectedly starts editing.
- The **selected** row and the **row being edited** must look visibly different (e.g. selection = subtle background; editing = caret + slightly stronger outline).
- This is the same model as Things 3 and Vim, so it feels familiar to developers.

---

## 3. Keyboard map

**Decided** keys come from the agreed feature list. **Proposed** keys are defaults to implement unless changed (see Q-06/Q-08). All in-app keys should be shown in the `?` cheat sheet (NAV-02).

### Global (work from any app)
| Action | Key | Status |
|---|---|---|
| Open capture popup (CAP-01) | Ctrl+Shift+Space, rebindable (D-37) | Decided |
| Capture selected text (CAP-07) | Ctrl+Shift+X, rebindable (D-37) | Decided |
| Capture selected text into mini mode's note (MINI-02) | Ctrl+Alt+X, rebindable; the same Alt exception as mini's hotkey; on a layout where AltGr+X types a character, rebind it (D-157) | Decided |
| Change a global hotkey (APP-08) | Settings → Capture & hotkeys, click the hotkey, press the new keys; Esc cancels | Decided (D-102; was the Hotkeys window of D-44) |
| Change the Flint folder (DATA-07) | Settings → General → Change…, pick a folder, choose what to do in the row (the likeliest preselected), confirm; Flint restarts on it | Decided (D-104) |
| Add a link pattern (NOTE-07) | Settings → Links → Add a link pattern, paste an example link, adjust the short form, Save | Decided (D-104) |

### Capture popup
| Action | Key | Status |
|---|---|---|
| Save task and close | Enter | Decided |
| Close (draft kept) | Esc | Decided |
| Discard the draft and close | Shift+Esc | Decided (D-39) |
| Esc / Shift+Esc anywhere in the popup (also after clicking the card's background) | Esc, Shift+Esc while the popup has the focus; never a global hotkey, so Esc keeps working in other apps while the popup stays open | Decided (D-46) |
| Close the popup from another window | Ctrl+Shift+Space (cursor back to the popup), then Esc; or the × on the card | Decided (D-46) |
| Move the popup | Drag the small grip at the top of the card (not the background, so text never moves the window); not remembered | Decided (D-47, D-68) |
| Accept the highlighted `##` suggestion, or the option on the close-match / new-list card | Enter: the first Enter only accepts, the next Enter saves | Decided (D-40) |
| Save with an open card or menu straight away | The save button (D-25 rules apply to the `##` token) | Decided (D-40) |
| Choose another suggested list | ↑ / ↓ while the `##` suggestion menu is open | Proposed |
| Create a new list instead of the close match | Tab (the card switches to `New list "<name>" · Enter`) | Decided (D-25) |
| Go back to the close match after Tab | Tab again (the card offers `<list> · Tab`) | Proposed |
| Remove a parsed token (priority, list, time) | Click the × on its chip; the token leaves the text | Proposed |
| Type a token without remembering it | The flag, `#` and bell buttons under the box open the priority, list and date/time pickers (CAP-11); each picks with the keyboard and inserts the same chip as the shorthand | Decided (D-57) |
| Date/time picker (also in the main window) | Type a time (`fri 15`, `14:37`) and Enter, or ↑/↓ and Enter on a preset; in the calendar the arrows move the day and Enter picks it; in the wheels ↑/↓ or digits change the column, Tab switches hour / minute, Enter sets, ← goes back to the calendar | Decided (D-70); keys Proposed |
| Add a note below the title (the title line is always one line); also in the main window's composer, and while editing a task's title it opens that task's body (D-78) | Shift+Enter; in a note Shift+Enter is a new line, Enter saves, Up from its first line or Shift+Tab goes back to the title, Backspace on an empty note removes it | Decided (D-38); note keys Proposed |
| Capture hotkey while the popup stays open without focus | Ctrl+Shift+Space brings the cursor back; pressed again while focused, it closes the popup (draft kept) | Decided (D-41) |
| Add another selection while the popup is open | Ctrl+Shift+X in the other app: appended to the selection area | Decided (D-39) |
| Paste screenshot / stack trace / JSON | Ctrl+V | Decided (behaviour in CAP-06) |
| Undo `Created list <name>` from the notice line (D-26) | Ctrl+Z while the title is empty, or click Undo | Proposed |
| Retry `Couldn't save your last capture` | Enter (the capture is back in the popup), or click Retry | Proposed |

### Task list — Navigate state
| Action | Key | Status |
|---|---|---|
| Move selection | ↑ / ↓ | Proposed |
| Extend selection (multi-select) | Shift+↑ / Shift+↓ | Decided |
| Reorder selected task(s) | Alt+↑ / Alt+↓ | Decided |
| Complete / un-complete | Space | Decided |
| Priority low / medium / high / none | 1 / 2 / 3 / 0 | Decided |
| Indent / outdent (one level max) | Tab / Shift+Tab; also Indent / Outdent in the task's right-click menu (D-79) | Decided (Tab indents once) |
| Edit selected task | Enter | Proposed (see Q-08) |
| New task | N (and Ctrl+N anywhere in the app) | Proposed (see Q-08) |
| Expand / collapse task body | → / ← | Proposed |
| Add a subtask to the selected task | Right-click → Add subtask (also on the task's page) | Decided (D-76) |
| Open task as page (TASK-05) | Shift+Enter | Proposed (D-53) |
| Back from a task's page to its list | Esc (or the back arrow, Alt+←) | Proposed (D-53) |
| Select all open tasks (TASK-07) | Ctrl+A (the visible open tasks; never completed ones) | Decided (D-77) |
| Pin / unpin (TODAY-01, D-85) | P; D-122: the faint pin on a row's hover pins, a pinned task's pin unpins | Proposed |
| Set reminder | R (the date and time picker for the selected task; D-94, built 0.4.28) | Proposed |
| Give to Claude (TASK-18) | G (the selected task, completed too; also on the task's page), the task's menu, Ctrl+K, the side panel | Decided (D-151) |
| Send to Focus / take out of it (FOCUS-02) | F (the selected tasks; also the task's menu, the multi-select bar, Ctrl+K) | Decided (D-170) |
| Focus on this: make it the active task (FOCUS-02) | Shift+F (the Focus page and mini's Focus tab; also the task's menu there, Ctrl+K) | Decided (D-170) |
| Start / pause the Focus timer (FOCUS-01) | Shift+Space (the Focus page and mini's Focus tab) | Decided (D-170) |
| Move to list | via Ctrl+K / context menu; single key undecided | Q-06 |
| Delete (to Trash, undo toast) | Delete | Proposed |
| Open the selected task's menu (UI-08) | Shift+F10 or the Menu key | Proposed (D-55) |
| Temporary sort by priority | via Ctrl+K / list menu | Proposed |
| Back to Navigate / clear selection | Esc | Proposed |

### Inbox triage (TASK-14, D-113)
| Action | Key | Status |
|---|---|---|
| Start triage | T in Inbox (nothing typed), Inbox's "Triage · N" (D-115), Today's "Sort Inbox · N", Ctrl+K "Triage Inbox" | Decided |
| Move to a list (next task) | M, then the list picker (type, Enter) | Decided |
| Done / Delete (next task) | Space / Delete | Decided |
| Priority high, medium, low, none (the card stays) | 3 / 2 / 1 / 0 | Decided |
| Pin / reminder (the card stays) | P / R | Decided |
| Keep in Inbox (next task) / back | → or Enter / ← | Decided |
| Edit the title | E, or a click on it | Proposed |
| Undo the last one (its card comes back) | Ctrl+Z | Decided |
| Leave | Esc (at the summary, Enter or Esc); the place is kept for the session (D-114) | Decided |
| Go to a task | A click on the progress line (hover shows "7 of 18") | Decided (D-114) |
| From the first task again | Start over (beside the count, and on the summary) | Decided (D-114) |
| The whole task | A click on the card's notes: the side panel for that card (wide; Up next again with the next card or a click elsewhere, D-115), unfolded on the card (narrow) | Decided (D-114) |
| A quick note's title, on into its text | Enter, Shift+Enter, Tab or ↓ in "Add a title" | Decided (D-115) |

### Task list — Edit state
| Action | Key | Status |
|---|---|---|
| Save and add a new task below | Enter | Decided ("Enter adds a task") |
| Back to Navigate | Esc | Decided |
| Indent / outdent | Tab / Shift+Tab | Decided |

Details of the Navigate/Edit model and the composer, built in M4 (**Proposed**, D-51): the composer adds to the top of its list with the capture shorthand (`##list` sends the task elsewhere, with Undo); Edit-state Enter keeps one new row open for task after task, and nothing typed straight on is lost; Esc and leaving a field save; the existing title is inert while editing, so only typed shorthand applies (D-45); Tab on a new row sets its level; completing moves the selection to the next open task; double-click edits.

### Everywhere in the main window
| Action | Key | Status |
|---|---|---|
| Show or hide mini mode | Ctrl+Alt+Space, anywhere (changeable; D-109's exception to the no-Alt rule). D-177: it goes back where it came from: from the edge tab or a peek it opens mini and collapses it again; from hidden it opens and hides | Decided |
| Collapse mini mode to the edge (MINI-04) | Ctrl+M in mini, also in a text field; before CodeMirror's Ctrl+M in mini's Note editor; no palette command (D-122) | Decided (D-177) |
| Peek at a collapsed mini (MINI-04) | Rest the mouse on the edge tab (350 ms; Settings → Open on hover); a click opens it; drag it along an edge | Decided (D-177; timings Proposed) |
| Mini mode | Ctrl+1/2/3 tabs, ↑/↓, Space, P, Enter opens in the main window, N composer, D/S/O on a reminder card (letters only outside text fields), Esc never hides it (D-109); Alt+↑/↓ moves the selected task, and rows drag (D-110); a click on the active list tab, or its chevron, opens the list picker for the list it shows (D-158) | Decided |
| Command palette / fuzzy search | Ctrl+K, or the sidebar header's search button (D-107; D-106's header pill removed); in a step, Esc or Backspace in the empty field goes back one step, Esc closes from the top | Decided |
| Keyboard cheat sheet | `?` in Navigate state (D-106) | Decided |
| Keyboard cheat sheet | ? (Navigate state) | Decided |
| Undo / redo | Ctrl+Z / Ctrl+Shift+Z (and Ctrl+Y) | Undo decided; redo proposed |
| New list or note (LIST-01) | Ctrl+Shift+N | Decided (D-52) |
| Quick note (NOTE-08) | Ctrl+Shift+J, anywhere in the window | Decided (D-99) |
| Rename a list or note in the sidebar | Double-click, or a slow second click on the open one; Enter saves, Esc cancels (a group: double-click) | Decided (D-99) |
| Rename a note from its page | Click its title (the open note: the slow second click); Enter or leaving saves, Esc cancels | Decided (D-111) |
| Back / forward (NAV-04) | Alt+← / Alt+→, the mouse's side buttons | Decided (D-53) |
| Find in page (NAV-06) | Ctrl+F; Enter / Shift+Enter next / previous match; Esc closes | Decided (D-72) |
| Reorder the selected list, note or group in the sidebar (LIST-06) | Alt+↑ / Alt+↓ with the focus in the sidebar, Manual sort only; with the focus in the task list it moves the selected task; nothing selected, nothing moves | Decided (D-73, D-79) |
| Back / forward on a precision touchpad (NAV-04) | Two-finger horizontal swipe | Decided (D-79) |
| Interface size (UI-12) | Ctrl+= (Ctrl++) / Ctrl+− / Ctrl+0, remembered per display | Decided (D-81) |
| Hide / show the context panel (NAV-07) | Ctrl+\, remembered per display | Decided (D-83) |
| Google Drive sync (SYNC-01) | No shortcut: Ctrl+K has Sync now, Sync settings, Choose what syncs…, Connect Google Drive and, for the open list or note, Sync "<name>" with Google Drive / Stop syncing "<name>"… (D-106) | Decided (D-161) |
| Switch space (SPACE-03) | Ctrl+Shift+S opens the space menu, then 1–9 (or ↑/↓ and Enter); a click on a space's letter switches to it; Ctrl+K "Switch to "<space>"" | Decided (D-189); keys Proposed |
| Paste from clipboard history (NAV-08) | Ctrl+Shift+H in the main window: a picker; Enter inserts, Shift+Enter captures as a task, Ctrl+C copies | Decided (D-128) |

### All text fields
- Auto-closing brackets and quotes with overtype (UI-09, D-57): `()`, `[]`, `{}`, `""`, `''`, ``` `` ```; quotes don't pair right after a letter.
- Right-click: Cut / Copy / Paste / Select all (UI-08, D-55).

### Note mode
| Action | Key | Status |
|---|---|---|
| Slash command menu | / at a line's start or after a space; typing filters, Enter or Tab applies, Esc closes | Decided (D-82) |
| Bold / italic in the editor | Ctrl+B / Ctrl+I | Proposed (D-82) |
| Paste as plain text in the editor | Ctrl+Shift+V | Proposed (D-82) |
| Formatting context menu | Right-click | Decided |
| Bold / italic / inline code / link | Ctrl+B / Ctrl+I / Ctrl+E / Ctrl+K with text selected → link (`[text]()`) | Decided (D-106: Ctrl+K opens the palette unless text is selected in an editor; Ctrl+E for inline code built in 1.1.0, D-141; not in the palette, a deliberate exception to D-106, D-142) |
| Source mode for this note (NOTE-09) | Ctrl+Shift+E (pairs with Monospace's Ctrl+Shift+M; Ctrl+E is inline code) | Decided (D-141, grill Q5); built in 1.1.0; a line over the note says it is on, with Turn off (D-203) |
| Step into a marker or embedded object (show its raw markdown) | ← from just after it, → from just before it; a picture's, video's or file's right-click menu: Edit markdown | Decided (D-141; built in 1.1.0) |
| In a table (NOTE-10, also in task bodies) | Tab / Shift+Tab next / previous cell (Tab in the last cell adds a row); Enter the cell below (adds a row on the last); Shift+Enter nudges; ↑ / ↓ rows, and in and out of the table; ← / → across cell edges; Esc leaves the table; Backspace on the blank line right under a table goes into the end of its last cell, the text unchanged (D-144, Proposed); a drag across cells, Shift+click or Shift+arrows (from the text's edge) select cells, Esc or a plain click / arrow clears them; with cells selected, Ctrl+C copies them (tab-separated and as a markdown table), Delete / Backspace clears them (Undo toast), Ctrl+X does both; Ctrl+V of tab-separated text fills cells from the active one (D-144, Proposed) | Built (1.2.0; D-141 grill Q9, D-144) |

### Mouse
- **D-189:** a list never drags into another space; Move to space ▸ (right-click, Ctrl+K) is the way, with its one dialog when it shares the list (SPACE-07).
- Drag rows to reorder, locked to the vertical axis and the list's bounds (D-54); lists in the sidebar reorder the same way. Rows are not dragged onto sidebar lists (D-64); moving is the right-click menu, the list picker, the action bar and Ctrl+K.
- Click a task to select it (its title too), click it again or double-click to edit (D-89, §2); click the check to complete.
- Right-click empty sidebar space for the **+** menu: New task list, New note, New group (D-69, D-73). Only the title-bar strip at the top drags the window.
- Right-click anything for its menu (UI-08, D-55). **D-86:** inside a multi-selection the menu acts on all of it (a "3 selected" header, counted labels); outside it, the right-clicked item alone is selected first (Windows Explorer). A task: edit, open as page, priority, move, delete; pin / unpin (D-85) and Convert to note (TASK-17, D-85); reminder joins in M6 (**Proposed** items). **D-91:** in groups: Complete · Edit · Open as page / Priority ▸ · Reminder ▸ · Pin / Add ▸ (Subtask, Notes) / Move to… · Duplicate / More ▸ (Indent, Outdent, Format as code, Convert to note) / Delete.
- Shift+click / Ctrl+click for multi-select of tasks, and of lists and notes in the sidebar (D-59). With 2+ tasks selected, the floating action bar appears (TASK-07).
- The mouse's back and forward buttons navigate (NAV-04).
- Cursor: the arrow on every control, the hand only on links (UI-01).
- **D-98:** a page scrolled down shows a "back to top" button at the bottom right of the main column (NAV-09); the sidebar's foot (Trash) stays pinned while the lists scroll.
- **D-105:** links show as they will while a task is typed: a link chip in the composer and the capture popup for each, and in the editors a pasted URL as its short form once the caret isn't inside it.
- **D-103:** the context panel's bottom (and Today's column's) is always in the window, wherever the page is scrolled; the lists blend out above the sidebar's foot.
- **D-102:** a comparison's actions stay at the bottom of its card while the diff scrolls under them; a hotkey being recorded shows by its keycap's ring breathing.

---

## 4. Visual language

### Palette
- **v1: dark mode only**, grayscale with one cool-gray accent **`#9AA0AB`** and **white** for emphasis (brand rule: cool palette, no warm colors, no greens). Light mode is Later.
- Every color is a theme token (`docs/design/tokens.css`); no hard-coded colors in components.
- Full visual spec (grounds, text levels, depth, components): [09](09-visual-design.md).

### Priority styling (TASK-03)
- **None (default):** no stripe. Visually neutral.
- **Low / Medium / High:** a **thin left-edge stripe** on the row. The row itself is never tinted.
- **Decided (D-17, resolves Q-01):** lightness and thickness only, never hue. High = 4 px `#FFFFFF`, Medium = 3 px accent `#9AA0AB`, Low = 2 px `#55585D`. Color-blind-safe by default, so no separate palette option.
- No priority text is shown on rows.

### Row anatomy (task list)
- Checkbox · task text · (tiny indicators, right-aligned and muted): body exists, attachment, bell (reminder), home-list label (only in Today, last, D-90; not on done rows, which show "done 11:20", D-92; D-93: a button, lighter on hover, opening that list with the task selected), pin (only if pinned, D-85; D-92: in Today too, telling pinned rows from the high-priority ones).
- Task text renders its inline markdown; the raw syntax shows only while editing (LIST-02, D-52).
- An overdue reminder: the bell with a small dot and the time in brighter text; no "Overdue" word, no red, no badge (REM-11, D-68).
- The bell is a button: clicking it turns the reminder off (a strike line is drawn through the bell, the time turns faint, an overdue dot goes away) and on again; the bell never moves (REM-12, D-66, D-68). Clicking the **time** opens the date/time picker to change it (REM-01, D-68).
- Hover never stacks a second rounded background against the selected row (UI-03).
- Indicators are small, monochrome, and low-contrast until hover/selection.
- Subtasks are indented one step; no tree lines.
- Non-task content in the file (TASK-15) appears between rows where it sits: headings as quiet section labels, other text as muted markdown; never selectable in Navigate state, and ↑/↓ skips it.
- Long URLs are shown as smart titles and **never wrap** the row (TASK-10).

### Completed tasks
- Live in a collapsible **"Completed · N"** section at the bottom of the same list.
- Rendered muted (lower contrast, checked). **Proposed:** no strikethrough, to keep the section calm and readable.

### Typography
- **Onest** for UI and text, **FiraGO** for Georgian characters only, **Geist Mono** for code blocks, times, counts, chips, and the monospace toggle (NOTE-06). All bundled with the app, never fetched at runtime (09 §7, UI-05, D-60).
- Restraint in sizes and weights: one size for task text, a smaller muted size for indicators/metadata.

### Density
- **Comfortable** (default) and **Compact** settings. Compact reduces vertical padding only; it never adds information.

### Empty states
- Calm and short: one line of text and, at most, one hint (e.g. "Nothing here. Press Ctrl+N to add a task, or capture from anywhere with your hotkey.").
- No illustrations that compete for attention (**Proposed**: a very subtle monochrome mark at most).

### Toasts
- Small, bottom-anchored, short-lived, always with **Undo** where an action is reversible (completion, delete, move, multi-line paste "Keep as one?").
- A toast always sits **above** the list: rows, hovered rows and their text never cover it (D-65).
- Never a blocking confirmation dialog for reversible actions.
- **D-144 (Proposed):** an editor's question is a toast too, never text in the note: a table's edge drag that would take away text asks "This deletes content in 2 cells" with **Delete** and **Cancel**. It stays up longer (8 s); Esc (from the note, after any palette, menu, picker, find bar or slash menu over it has closed), its time running out, another toast and opening another note count as Cancel. Its buttons leave the focus in the note.

### Capture popup look
- Frameless, centered horizontally on the **active monitor**, in the upper third (Spotlight-like) (**Proposed** position).
- **D-38:** a **single-line title** (the only place shorthand is read), the chip preview row, the autocomplete menu when typing `##`, the small list card (CAP-05, D-25), and below them the **selection area**: pasted and selected content as compact blocks (code, JSON and stack traces as a short highlighted preview such as `JSON · 8 lines`, expandable; plain text and notes editable). The title line's placeholder is always "Capture a task…" (D-45: no fallback title; the selection itself is the task).
- **D-39:** a "Previous draft · Restore" line when Ctrl+Shift+X set an earlier draft aside.
- No after-save overlay: the popup hiding is the confirmation. A follow-up message (e.g. `Created list "unis" · Undo`) waits as one quiet line at the top of the popup the next time it opens, if no Flint window is visible (D-26).
- **D-41:** clicking elsewhere closes an empty popup; one with content stays visible without the focus.
- **D-46:** a small × in the card's top right closes it like Esc. **D-47:** the card's background drags the popup; the position is not remembered.
- **D-42:** the key hint (`Enter saves · Esc keeps draft · Shift+Esc discards`) sits on the card, in the bottom toolbar between the tools and the target list, and gives way first when the toolbar is crowded. Around the card the window is fully transparent and lets clicks through, so nothing but the card and its shadow is ever visible.
- Background color matches the theme so it never flashes white/blank when shown (05).

### Mini mode look
- Small, always-on-top, minimal chrome. Shows Today or Inbox with a toggle; compact rows.
- **D-109:** a third tab, Note: one quick note as a sticky note, in a compact editor (mockup 05 has Today and Inbox; the Note tab joins them).
- **D-111:** one size (a width and a height limit) for every tab; Today and Inbox fit their content up to it, Note takes it all; Reset size when it differs from the default; a slow second click on a selected row opens it; the bell turns a reminder off and on. Mini and the capture popup fade in and out (never delaying typing or the focus).
- **D-177 (MINI-04, mockup 16):** mini can collapse to a small tab at a side edge of the screen: hover peeks without the keyboard, a click opens, the card comes out of the tab and slides back into it. The tab is the quietest thing Flint shows: no digits, no colour, one pulse at most (a reminder, a Focus phase's end).
- **D-110:** built from the main window's own parts in a compact size, never copies: the same rows, selection glide, completion, drag, composer, toast, tabs, scrollbars and motion, so it never feels like another app. The card floats on a transparent window (mockup 05's corners and shadow), hangs from its snapped corner and fits its content up to a height limit; resized from its handles. The reminder card shows Today's next reminder and turns into the alert when one fires.

---

**Nothing typed is lost by going somewhere else (D-198, Davit):** a field edited in place saves when it is left, however it is left: a click on another task, list, tab or empty space, a shortcut, another window. **Only Esc (or Cancel) discards**, where a field has something to put back. The press that leaves a field saves it first and then does its own work (`ui/leave-field.ts`; a new inline field is added there). A dialog with something typed in it doesn’t close on a click outside (it nudges); Esc and Cancel close it. A link pattern left half-typed is there again when Settings is opened next.

## 5. Motion

- **Spring animations** on drag-and-drop and reorder: snappy, physical, quick to settle.
- A **small, satisfying completion animation** (check + row moving to Completed).
- The **selection highlight** glides to the newly selected row and **new rows** ease in instead of appearing rigidly (UI-04, D-56).
- **Switching lists or pages:** the content fades in while rising a few pixels, and the sidebar's highlight glides to the new list (UI-04, D-65).
- The whole composer card is one text target: the I-beam over all of it except its buttons, so the cursor doesn't flicker between arrow and I-beam around the text box (UI-01, D-65).
- **Motion never delays input (D-75, supersedes D-67's ~150 / ~250–300 ms limits).** **D-79:** an e2e test records animation and transition events and fails if a page's arrival or a highlight's glide stops running to its end, so motion can't silently disappear again. Every action takes effect immediately; animations are interruptible and retarget smoothly on new input (springs); nothing waits for an animation to finish (a completed task is saved and its row can be undone at once, while the animation plays on). Default durations: **selection** movement ~200 ms; **menus and pickers** opening ~200 ms; **list and page switching** ~320 ms (D-76); the **completion** sequence ~360 ms in all (D-76); small state changes (a strike line, a fade) ~260 ms; hover and colour ~120 ms. **Exception:** the capture popup appears instantly and takes typing from its first frame; it may fade in, but never delays input (CAP-10).
- **Completion (D-67):** the check fills with a small pop, then the row fades, slides and collapses into Completed. **Un-completing** brings the row back smoothly into the open tasks.
- **Animation speed (D-67, D-75):** a setting scales all motion (APP-11, M8), next to the reduce-motion behaviour. If the defaults feel slow in daily use, they are dialled back.
- **The context panel (NAV-07, D-83):** it slides and fades in when it appears, its height eases when its content changes, and its content crossfades when the selection or state changes; nothing waits for it.
- **Standing rule (D-89): motion is part of done.** Every UI change or action that is added comes with smooth, minimal motion for appearing, disappearing and changing state, following the rules above (never delays input, interruptible, off with reduce-motion). A feature isn't done without it, and its motion goes into the motion regression test (e2e, the animation recorder of D-79) where practical.
- **Respect OS reduce-motion** (APP-12): when the OS asks for reduced motion, spring and completion animations are disabled; state changes become instant.
- **Google Drive sync (SYNC-01, D-161):** the status button's cloud crossfades between its marks (~200 ms); a run after a change of the user's leaves the cloud as it is, and only one that takes longer than 10 seconds shows the arrow, which eases down and fades in a loop while it lasts (D-215; stopped under reduce-motion: a still arrow), never at idle; the popover, the setup, Choose and stop dialogs open and close as menus and dialogs do; an item's conflict cloud fades in when a conflict appears (D-163: synced items carry no cloud); a timeline row's "+N" badge fades in and moves with its row as events do (and eases aside when the now pill reaches it, D-167), its menu opens as menus do (D-163); a remote change that adds or removes rows animates them as local ones do; the conflict card fades and collapses when resolved; "No longer synced" fades in under the title.
- **AI agents' changes (AGENT-07, D-185):** move as the user's own changes do, plus one `fl-flash` on each changed row on screen (at most 20 per change); never a focus change, scroll, selection change or list switch; none under reduce-motion.
- **Spaces (SPACE-03, SPACE-06, SPACE-07, D-189; mockup 18, values in 09 §8):** switching: under the space line the old rows fade and slide 12 px out while the new space's slide 12 px in from the other side (toward the space's place in the menu, `--fl-dur-page`); the switcher's tile, name and chevron crossfade; the people line folds; nothing above the line moves; a second switch retargets. A click on a space's letter presses it and pops the switcher's tile as the sidebar switches. A list moved into a shared space travels as a lifted copy to the switcher's tile, the rows close up, the tile pops, the line follows and the row lights up once; Undo flies it back. A new or joined space: its tile pops and its lists slide in. The letter's tooltip fades in after 250 ms. All off under reduce-motion.
- No decorative motion (no idle animations, no bouncing icons).

---

## 6. Accessibility

- Priority never relies on color alone (lightness + thickness, no hue).
- Every action is keyboard-reachable; focus is always visible.
- Reduce-motion respected.
- **Proposed:** proper accessible names/roles for rows, checkboxes, and buttons so screen readers work.
- Sufficient text contrast in the dark theme (light mode is Later).

---

## 7. Writing style (UI copy)

- Short, plain, friendly. No jargon in user-facing text.
- Tell the truth about limitations (e.g. admin-window capture, Focus Assist, "Flint must be running for reminders").
- The privacy promise is stated plainly: "Your notes never leave your machine." **D-161:** with sync: what you choose to sync goes only to your own Google Drive, and Flint has no server; the rest stays on this PC.

---

## 8. Flint for Android (D-165, Proposed unless D-165 records it)

The phone follows the same philosophy with touch in place of the keyboard map: one obvious way to do each thing, no hidden gestures that are the only way to something.

- **Touch, not Navigate/Edit:** no selected row or keyboard states. Tap a checkbox to complete, tap a row for its details, tap a note to read, tap its text to edit.
- **Targets:** at least 48 px tall for rows and buttons (44 px minimum for icon buttons); text 16 px for tasks and note bodies.
- **Gestures, each with a visible alternative:**
  - On a task, swiping right completes it; swiping left reveals Move and Delete.
  - A long-press on a row opens its menu.
  - Dragging after a long-press reorders. **From 1.1.0 (D-217)** a long-press only opens the menu; handles in the edit mode reorder. In Today's timeline, which has no menu, it lifts a reminder to change its time.
  - Android's back gesture leaves a screen.
  - Pull to refresh runs Sync now while connected.
- **Sheets:** capture, sharing to Flint, pickers and confirmations rise from the bottom with a grab handle; a swipe down or back closes them (capture keeps its draft).
- **The undo bar** replaces the PC's toasts: bottom, above the bar and the + button (which moves up out of its way), about 5 s, one action.
- **Keyboard:** capture and the editor open with the keyboard up; the editor's formatting bar rides on the keyboard; the screen resizes so the cursor line is never covered.
- **Haptics:** a light tick on completing a task, on a swipe passing its threshold and on a drag lifting; nothing else vibrates.
- **Motion (D-75, D-89 apply as on the PC):** screens slide in from the right and back out (~320 ms); sheets rise and settle with the spring (~280 ms), and close with a swipe down on their bar (a longer list in one only scrolls, D-231); the completion sequence as on the PC; swiped rows follow the finger and spring back or away; the bottom bar's pill glides between tabs (~200 ms), the old page gone at once and the new one rising a few pixels as it fades in (D-212); the undo bar rises and falls. **Every movement has its way back (Davit, D-218):** what opens also closes (screens, sheets, bars, the + button), a row that comes opens its place and one that goes closes it, the others gliding along, and Undo moves as the action did; rows glide past each other only when their order changed. What loads or was there already doesn't move. A page that takes another's place is seen at once, never after an empty one. Never delaying input; off with Android's "Remove animations" (APP-12's rule).
- **Copy:** the same voice as on the PC (§7); "this phone" where the PC says "this PC".
