# 04 — Data & Storage

All user data is plain markdown in a folder the user chooses. No database, no server, no account. (**D-161:** Google Drive sync, SYNC-01, is opt-in and goes only to the user's own Drive; §7.)
The task-line format (§3) uses the established **Dataview inline-field convention**, chosen for reliable parsing (D-20, decided). Changing it later requires a migration of users' files, so treat it as stable.

---

## 1. Principles

1. **Plain markdown, human-readable.** Every list is a `.md` file that opens correctly in Obsidian, VS Code, and GitHub (standard `- [ ]` / `- [x]` checkboxes).
2. **Tolerant of outside edits.** Files may be edited by the CLI, by Claude via the CLI, or by a text editor. Flint must parse what it finds, fill in anything missing (e.g. task IDs), and never destroy content it doesn't understand.
3. **User data in the Flint folder; machine/UI state in app data.** The Flint folder contains only content. Window positions, collapsed sections, drafts, and settings live in `%APPDATA%\Flint`. (Lesson from Obsidian, whose constantly changing `workspace.json` lives inside the vault and causes sync conflicts.)
4. **Never lose data.** Atomic writes, trash, snapshots, undo (DATA-01…05).
5. **Autosave.** There is no Save button. Every change is saved automatically (**Proposed:** debounced ~300 ms; immediately on blur/hide/quit).

---

## 2. Flint folder layout (Proposed)

```
<Flint folder>/                 ← user-configurable (DATA-07); default %USERPROFILE%\Flint (D-24)
  Inbox.md                      ← always exists (LIST-03); frontmatter id: inbox (D-23)
  Unicorn.md                  ← a task list
  Meeting notes.md              ← a note
  attachments/                  ← images/videos (MEDIA-02), referenced by relative paths
  .flint/
    meta.json                   ← per-task bookkeeping (created, last touched), keyed by task ID
    today.json                  ← Today's manual order (task IDs), pin days, the rollover prompt's last answer (D-90)
    focus.json                  ← Focus's sprint: task IDs in order, each with its estimate and count (FOCUS-02, FOCUS-03, D-170)
    sidebar.json                ← sidebar groups and the manual order of lists, notes and groups (LIST-05, LIST-06, D-73)
    agents.json                 ← AGENT-06 (D-185): the lists, notes and groups hidden from AI agents: { "flint": 1, "hidden": { "<list or group ID>": "<ISO time of the change>" }, "shown": { … } } (Proposed format; `shown` keeps un-hiding times for sync's later-change rule)
    archive/                    ← auto-archived completed tasks, one task list per list: `<list ID>.md` (TASK-06, D-88)
    trash/                      ← deleted lists and tasks, with deletion time (DATA-02)
  Spaces/                       ← D-189: shared spaces, each a folder with this layout and `.flint/space.json` (§9)
```

App data (not in the Flint folder):

```
%APPDATA%\Flint\
  settings.json                 ← all settings (APP-11), incl. Flint folder path and hotkeys; `reminderSound` (Flint's own chime, off by default, D-94); `rolloverPrompt`, `snapshotEveryMinutes`, `keepHourlyHours`, `keepDailyDays`, `animationSpeed` (D-100); `linkPatterns` (each with its `examples`, D-105) and `builtInLinksOff` (the built-in recognizers turned off, by id: `ado-work-item`, `ado-pull-request`, `github-issue`, `github-pull-request`, `jira-issue`; D-105)
  window-state.json             ← window sizes/positions per monitor setup, and whether maximized (APP-05, D-96; D-109: mini mode's too, one copy for all windows)
  ui-state.json                 ← collapsed sections and sidebar groups, the sidebar sort (LIST-06), last opened list, guidance state: walkthrough done, tips shown, last version seen (APP-10, APP-14, APP-15)
  (the window's local storage)  ← how often each palette command is used, for "most used" (D-106; a convenience, safe to lose)
  tips.json                     ← how often each first-few-times tip was shown (D-107, D-109: shared by both windows; safe to lose: a tip shows again)
  mini-state.json               ← mini mode's tab, the quick note it shows, and per monitor setup the corner it is anchored to (D-109)
  focus-state.json              ← Focus's timer: the mode, when the session ends (or the time left while paused), the day's session number (FOCUS-01, D-170; machine state, never synced)
  drafts.json                   ← capture popup draft (CAP-08)
  draft-attachments            ← images pasted into the draft, until the capture is saved (CAP-06)
  reminders-state.json          ← last-fired bookkeeping for missed-reminder recovery (REM-07)
  sync\                         ← Google Drive sync: the encrypted account, state.json, the merge bases (SYNC-01, §7, D-161)
  agent-token                   ← AGENT-01 (D-185): the 256-bit token agents' requests must carry; only while agents are on, renewed at each start and turn-on
  agent-state.json              ← AGENT-01 (D-185, Proposed): no secret; Flint's process ID, whether agents are on, read-only or paused, the pipe's name and the version, for `flint.exe`
  mcpb/, Flint.mcpb             ← AGENT-03: the Claude Desktop bundle Add to Claude Desktop writes and opens (rewritten each time)
  agent-changes.json            ← AGENT-07 (D-185): the last 100 agent changes or 7 days (label, agent, time, inverse operations, the Trash files they made), for Recent agent changes and their Undo
%LOCALAPPDATA%\Flint\
  snapshots\                    ← local snapshots (DATA-04)
  logs\                         ← local logs only, never uploaded (APP-09)
```

- File names are the list names, sanitized for Windows (illegal characters replaced). Renaming a list renames its file.
- Each list also has a stable `id` in its frontmatter, so renames don't break references.
- **Which files are lists (D-23):** the top-level `*.md` files only. Subfolders and dot-folders (`.obsidian/`, `.git/`, `.flint/`, `attachments/`) never contain lists. **D-189:** except a space's folder, `Spaces/<name>/` with `.flint/space.json`, whose top-level `*.md` files are that space's lists and notes (§9).
- The daily-use feedback of 31 Oct 2026 (D-52 to D-63) changes nothing in the file format: inline markdown in titles, page view, overdue reminders and the sidebar order are display or app-data matters. Deleted lists go to Trash storage like deleted tasks (D-50, D-55).
- **Files Flint didn't create (D-23):** a file without Flint frontmatter (or without `mode`) is shown as a note. Flint adds `flint`, `id` and `mode` only when it next saves that file because the user edited it in Flint; other frontmatter keys are preserved byte-for-byte.
- **Inbox (D-23, Proposed):** the list with the reserved `id: inbox`. If no list has it at startup, Flint adopts `Inbox.md` if it exists, otherwise creates it.
- **Duplicate list IDs (D-23, Proposed):** e.g. Explorer's "Unicorn - Copy.md" (which also duplicates every task ID) or two files claiming `id: inbox`. The older file (by creation time, then path) keeps its IDs; the copy gets new IDs on its next save.
- **Obsidian vault as the Flint folder (D-23):** if the chosen folder contains `.obsidian/`, onboarding and settings suggest a `Flint` subfolder inside the vault instead; the user can still choose the vault root.
- **OneDrive (D-24):** the default folder `%USERPROFILE%\Flint` is outside OneDrive Known Folder Move (which redirects Documents). If the chosen folder is inside a OneDrive root (`%OneDrive%`, `%OneDriveCommercial%`, `%OneDriveConsumer%`), Flint warns that it is synced and that sync isn't supported yet, and allows continuing. **Proposed:** a file that looks like a OneDrive conflict copy (same list id as another file, name ending in `-<MACHINENAME>`) shows a notice saying so instead of appearing as a normal extra list.

---

## 3. Task-list file format

Task metadata uses **Dataview bracketed inline fields**: `[key:: value]`. This is an existing, widely used plain-text convention from the Obsidian ecosystem (the Dataview plugin, and the Obsidian Tasks plugin's "Dataview format", which reads `[priority:: high]`, `[completion:: …]`, `[created:: …]` and similar). Files therefore stay readable in Obsidian and render as normal checklists in VS Code and GitHub.

**Compatibility, stated honestly (D-21):** queryable with Dataview; Obsidian Tasks (Dataview format) reads `priority` and `id` only, because it reads fields only at the end of the line, stops at the first field it doesn't know, and accepts date-only values. Obsidian compatibility is a bonus, not a goal.

```markdown
---
flint: 1
id: l7c2
mode: tasks
---
- [ ] Fix null ref in tenant resolver [reminder:: 2026-10-30T15:00] [priority:: high] [id:: k3f9]
    Stack trace from staging:
    ```
    NullReferenceException at TenantResolver.Resolve(...)
    ```
    - [ ] Add regression test [id:: m2p1]
- [ ] Ask about staging DNS [pinned:: true] [id:: q8x2]
- [ ] Update CI agent image [priority:: low] [id:: r5t0]

## Completed
- [x] Rotate service principal secret [completion:: 2026-10-28T14:03] [priority:: medium] [id:: a1b2]
```

### Why this format is reliable
The earlier draft used bare trailing tokens (`!high`, `⏰…`, `★`, `^id`) read backwards from the end of the line. That is fragile: a title that ends in `!high` or contains `★` is ambiguous, and emoji can be stored differently across systems. Bracketed fields fix this:
- **Explicit boundaries.** A field is exactly `[` key `::` value `]`. No guessing where the title ends.
- **Order-independent, and position-independent for Flint's own fields.** Flint's fields are recognised anywhere in the line when their value is valid; unknown fields only at the end of the line, so developer text such as `[Vec::new]` stays title text (D-21). Flint writes all fields at the end, in a fixed order.
- **Extensible and lossless.** Unknown keys (from Dataview, Obsidian Tasks, or a future Flint version) are kept and written back unchanged.
- **Plain ASCII keys, ISO 8601 values.** No emoji encodings, no locale-dependent dates.
- **Human-editable.** Someone editing the file by hand (or Claude via the CLI) can see and change every field.

### Fields
| Field | Values | Meaning | Feature |
|---|---|---|---|
| `id` | written: `[a-z0-9]{4,6}` (6 from 1.5.0, D-161); read: `[A-Za-z0-9_-]{1,32}` (D-21, D-29) | Stable task ID, unique within the Flint folder: lists, notes, archive and Trash (D-29) | Today, reminders, undo, CLI |
| `priority` | `low` / `medium` / `high` (absent = none) | Priority. Same value names as Obsidian Tasks (which also has `lowest`/`highest`; Flint reads those as `low`/`high`). | TASK-03 |
| `reminder` | written: `YYYY-MM-DDTHH:MM` (local time); read: also `YYYY-MM-DD` and `…:SS` (D-29). A date-only value means 10:00 (D-69; 09:00 before, Q-02). | Reminder time | REM-01 |
| `muted` | `true`, any letter case (absent = the reminder is on) (D-66) | The reminder is turned off: kept, shown faint, never fired | REM-12 |
| `pinned` | `true`, any letter case (absent = not pinned). **D-85:** `today:: true` (the earlier name) is read as `pinned` and written as `pinned` when Flint next writes that line | Pinned (the Today view in M6) | TODAY-01 |
| `completion` | written: `YYYY-MM-DDTHH:MM`; read: also `YYYY-MM-DD` (what Dataview and Obsidian Tasks write) and `…:SS` (**Proposed**) | Completion timestamp (completed tasks only) | TASK-06 |

The app never shows fields as text; it renders them as the stripe, bell, pin, and so on (unknown fields are kept but not shown). The capture shorthand (`!h ##list @15:00`, CAP-03) is input syntax only and is never written to disk.

### Parsing and writing rules
- **Tolerant reader (D-21):**
  - **Flint's own fields** (`priority`, `reminder`, `muted`, `pinned` (read also as `today`, D-85), `completion`, `id`) are recognised anywhere in the line, in `[]` or `()`, with or without a space after `::`, **only when the value is valid** for that key (see Fields).
  - **Unknown fields** are recognised only in the trailing run of fields at the end of the line, and only with whitespace after `::` (`[due:: 2026-11-02]`). Anywhere else, `[…::…]` and `(…::…)` are title text: `check [Vec::new] behaviour` keeps its text, visible and in place.
  - Nothing inside an inline code span is ever a field.
  - A trailing Obsidian block ID (`^a1b2`) at the very end of the line doesn't break the trailing run (D-29).
- **Canonical writer (D-21, D-66):** `[]` fields at the end of the line in the order `reminder`, `muted`, `pinned`, `completion`, `priority`, `id`, then unknown fields in their original order, then the block ID if there is one. Values of fields that didn't change keep their raw text, so `[priority:: highest]` is not rewritten as `high` (D-29).
- **Only touch what changed.** Lines Flint didn't modify are written back byte-for-byte. Non-task content (headings, paragraphs, plain bullets, blank lines, HTML comments) is preserved exactly and stays in place (D-22). Parsing and serializing an untouched file returns it byte-for-byte, including one with missing IDs: repair only happens as part of a save caused by an edit.
- **Missing IDs** (lines added by hand or by the CLI) are assigned on Flint's next save of that file. Until then the task has a provisional in-memory ID that stays stable across re-parses (D-29).
- **Duplicate IDs** (e.g. a line copy-pasted in a text editor): within a file, the first keeps the ID and later ones get new IDs; across files, the older file (by creation time, then path) keeps them (D-23, **Proposed**).
- **Invalid values** (e.g. `[priority:: urgent]`, a malformed date): not a field. The text stays in the title, visible, never silently dropped or hidden; the task has no priority / no reminder (D-21).
- **Repeated Flint fields (D-29):** the first valid occurrence of a key is the field; later ones stay visible as title text. When Flint rewrites such a line it escapes them (`\[priority:: low]`) so they can't turn into the field; in general a written line is checked to read back as the same task, with the least escaping needed. **D-153:** a title whose escaping needs more than 16 passes (about 16 layers of nested field-like text) instead gets every bracket with `::` after it escaped, in one pass; it reads back and renders the same.
- **Checkbox states (D-29):** `[ ]` is open, `[x]`/`[X]` is completed. A task completed outside Flint (`[x]` without `completion`) gets `completion` on the next save of that file. A `completion` field on an open task is ignored and kept until Flint changes that task's completion state. Items with other status characters (Obsidian Tasks' `[-]`, `[/]`, …) are not Flint tasks: they are non-task content, shown read-only and never modified.
- **List markers (D-29):** `- [ ]`, `* [ ]` and `+ [ ]` items are tasks (the marker is kept as written). Numbered `1. [ ]` items and plain bullets without a checkbox are non-task content (D-22). Lines inside fenced code blocks or HTML comments are never tasks.
- **Format version:** `flint: 1` in frontmatter. A file with a higher version than the app understands is opened read-only with a notice. So is a file whose `mode` is neither `tasks` nor `note` (D-29); a missing `mode` means note (D-23).
- **Required tests (M1):** round-trip tests (`serialize(parse(file)) === file` for untouched files), property-based/fuzz tests over random titles (including `::`, `#`, brackets, backticks and non-Latin text), fields, bodies and line endings, and fixtures of hand-edited, VS Code-edited and Obsidian-edited files (tabs, block IDs, Obsidian Tasks fields, CRLF, BOM).

### Task IDs
- **Why IDs are mandatory:** Today holds references, reminders point at tasks, undo restores tasks, and the CLI edits files the app has open. All of that breaks if tasks are identified by line position.
- Stored as the `id` field (not Obsidian's `^block` syntax, so there is one convention for all metadata).

### Body and subtasks
- **Untitled tasks (D-45):** a task line may be empty apart from its checkbox and fields (`- [ ] [priority:: high] [id:: k3f9]`) when its body says what the task is, e.g. a captured stack trace or JSON (fenced) or only a screenshot. This is valid and round-trips byte-for-byte; Flint never writes a generated title. Where a short label is needed (reminder toasts, Today reminder cards, search results) it is made when shown (`taskLabel`: `JSON · died_at`, `Stack trace · TypeError: …`, `Screenshot`). Lists show such a task as a collapsed code row (kind, line count and a one-line peek), expandable.
- A **task body** (TASK-05) is the indented, non-list-item content directly under a task (standard markdown list-item continuation), including fenced code blocks and media links.
- A **subtask** (TASK-04) is an indented `- [ ]` item directly under a top-level task. Only one level is valid; content indented under a subtask, including deeper list items, is that subtask's body (**Proposed**).
- **Indentation (D-29):** read as tabs, 2 spaces or 4 spaces. Flint writes 4 spaces, or tabs if the file already indents with tabs.

### Order
- **Line order is the manual order.** Dragging or Alt+↑/↓ rewrites line order (TASK-01). Temporary sort by priority never touches the file (TASK-08).
- **Non-task content stays in place (D-22).** Moving a task moves only its block (line, body, subtasks), placed next to the target task; non-task blocks never move as a side effect.
- **New tasks "at the top"** go just before the first task, not above a heading or paragraph the file starts with (D-22).
- Active tasks first, then a `## Completed` heading followed by completed tasks (most recently completed first, **Proposed**). The Completed section starts at the first level-2 heading whose text is "Completed" (any letter case); Flint appends one when the first task is completed (D-29).
- Open or completed comes from the checkbox, not the position: a task checked by hand above the heading shows as completed, and its line only moves when Flint changes that task (D-29).

### Bookkeeping in `.flint/meta.json` and `.flint/today.json`
- Rule: **everything that matters lives in the markdown line; side files hold only bookkeeping that is harmless to lose.**
- **D-185 (AGENT-01):** `meta.json` entries (tasks and notes) may also hold `createdBy` and `touchedBy`, the name of the AI agent that created or last changed the item (written only for agent changes; an edit by the user removes `touchedBy`). Optional, so older Flint versions keep them (unknown keys are kept).
- `meta.json`, per task ID: `created`, `lastTouched` (any edit, move, priority change, completion), and **D-85** `captured` (when it came from the capture popup, for Recently captured); per note ID its `created` (first sighting). `lastTouched` must be recorded from v1 so stale-task fading (TASK-13, Later) needs no migration. Missing entries are created on first sight. For completed tasks also `completedAfter`: the ID of the task that preceded it when it was completed, so un-checking can return it to its previous position (TASK-06, **Proposed**).
- `today.json`: the manual order of Today. Today membership itself is the `pinned` field in the line (D-85), so losing this file only loses the order. **D-90 (Proposed format):** `{ "flint": 1, "order": [task IDs], "pinnedOn": { task ID: "YYYY-MM-DD" }, "answered": "YYYY-MM-DD" | null }`: the order, the day each task was pinned (for the rollover prompt; a pin first seen counts as pinned that day) and the day the prompt was last answered; unknown keys are kept.
- `focus.json` (D-170): Focus's sprint, the one place a task's membership is kept (never in its line, so the format doesn't change). **Proposed format:** `{ "flint": 1, "tasks": [{ "id": task ID, "estimate": 1, "count": 0 }] }` in the sprint's order; a task no longer found (deleted, its list gone) isn't shown but stays in the file, so undoing the delete brings it back into Focus; **Clear finished** drops it (D-171); unknown keys are kept. Losing it empties the sprint and its counts, never a task. Per PC: not synced (like `today.json`).

### Sidebar groups in `.flint/sidebar.json` (LIST-05, LIST-06, D-73, Proposed format)
- One file for the sidebar's groups and its manual order, kept in the Flint folder so it travels with the lists. Groups are not folders: the list files stay flat (D-23).
- Shape: `{ "flint": 1, "items": [ { "group": "g-k3f9", "name": "Work", "lists": ["unicorn", "standup"] }, { "list": "errands" } ] }`. `items` is the one manual order of groups and ungrouped lists together, so a group can sit between lists (D-74); `lists` is the order inside a group. Under a non-manual sort the groups keep these positions (LIST-06). Lists are named by their frontmatter `id`, or by file name for a file without a Flint header (D-23).
- Tolerant reader: unknown IDs are skipped, a list that isn't mentioned shows ungrouped at the end, unknown keys are kept. Written atomically (DATA-01).
- Losing the file loses only the grouping and the manual order, never a list (the bookkeeping rule above). Which groups are collapsed and the sort choice are machine UI state in `ui-state.json`.

---

## 4. Note file format

```markdown
---
flint: 1
id: n4d8
mode: note
---
# Sprint planning 29 Oct

- Discussed staging DNS
- [ ] Davit: check VPN gateway logs
```

- Free-form markdown. Checkboxes in notes are plain markdown checkboxes; they become tasks only via conversion (LIST-04).
- **Numbered lists (D-142):** as in 1.0.1 and CommonMark: a numbered line right after a paragraph line stays part of that paragraph unless a blank line separates them (only `1.` interrupts a paragraph). Flint doesn't renumber lists itself (CodeMirror's Enter continues a list and numbers the items after it), and Tab / Shift+Tab indent by two spaces. D-141's parser extension, renumbering and nesting (grill Q4, Q6, Q7) were built for the first 1.1.0 preview and taken out after Davit's test.
- **Line endings (D-141, Proposed; built in 1.1.0):** the note editor keeps a note's line endings: a note written with `\r\n` stays so after edits; one that mixes them gets its dominant one on the first edit, as task lists do.
- **Tables (NOTE-10, D-141, grill Q10; the model built for 1.2.0):** where a row has no edge pipe, an emptied first or last cell, or a first cell that starts like a block (`* `, `- `, `# `, `1. `…), gets that edge pipe written too, so the table keeps its shape (**Proposed**). a cell edit changes only that cell's bytes, its padding kept (an empty cell gets one space on each side of the new text); `|` in a cell is written `\|`, pasted line breaks become spaces; a short row grows only up to the edited cell, and cells beyond the header's count are kept untouched; new rows copy the row above's padding, always with both edge pipes (an empty first or last cell needs them: `  |  ` would read as no cells; D-144, **Proposed**), a new column gets an empty header and `---`; the line endings are kept. Flint never re-pads or re-aligns a table by itself; **Align table** (right-click menu, palette) does it deliberately for the whole table, in one undo step. **D-144 (Proposed):** a table ends at a blank line (GFM's "lazy" rows), so where an edit in the note editor (Source mode too) would make a line without a pipe a new row, or join it onto the last row, Flint writes that blank line before it in the same change (in a quote, a `>` line); Insert ▸ Table leaves one before the text after it. A row's prefix is its indentation and, in a quote, the quote's marks: a quoted table's cells start after the `> `, and its new rows copy it. Flint's parser stays GFM's: a file with a line right under a table shows it as a row, as GitHub does.
- Converting a task list to a note keeps the `[key:: value]` fields on checklist lines so converting back is lossless (LIST-04). While a list is a note, those fields are inert (no Today membership, no reminders) and their IDs stay reserved (D-29).
- A `.md` file without Flint frontmatter is a note (D-23). When Flint adds its header on the first save caused by an edit, it inserts `flint`, `id` and `mode` into the existing frontmatter block (or creates one) without changing the other keys.

---

## 5. Attachments (MEDIA-01…04)

- Stored in `attachments/` with unique file names (e.g. `2026-10-29-153012-k3f9.png`).
- Referenced with **relative** markdown links (`![](attachments/…png)`), so moving the folder never breaks them.
- **D-84 (MEDIA-03):** a file over 25 MB is not copied: it is linked where it is, with a `file:///` link (**Proposed**), and shows a **Linked** badge with **Copy into Flint**. Linked files are outside the Flint folder, so snapshots, export and sync don't carry them; a moved or deleted original shows **File not found**.
- Large-file warning above a threshold (MEDIA-03).
- **Orphan cleanup:** when content leaves Trash permanently, any attachment not referenced by a list, the archive, or Trash is deleted (MEDIA-04).

---

## 6. Data safety mechanics

### Atomic writes (DATA-01)
- Write to a temporary file **in the same directory** (same volume), flush to disk, then rename over the original.
- Windows specifics: antivirus, the search indexer or OneDrive can briefly lock files; retry the rename with short backoff instead of failing.
- A crash or power loss mid-save leaves either the old or the new file, never a corrupted one.
- **Re-read before writing (D-29):** if the file changed on disk since Flint last read it, Flint re-parses it and re-applies its pending operations by task ID, then writes. A CLI or Claude write is never overwritten by a stale in-memory copy.
- **Unreadable files (D-24, Proposed):** a list that is cloud-only (OneDrive Files On-Demand) or locked shows that plainly on the list, never as an empty list.

### Changing the Flint folder (DATA-07, D-104)
- **Move:** every file in the Flint folder (lists, notes, `attachments/`, `.flint/` except its `tmp/` scratch) is copied to the new folder, never over an existing file, and each copy is checked against the original (size and SHA-256) before `settings.json`'s `flintFolder` changes; on any failure the copies are removed and nothing changes. The old folder is left as it was, as a backup.
- **Start fresh:** the new folder gets a new Inbox at the next start (as a first start does); **Open:** the folder's own lists are used as they are. Either way the old folder isn't touched.
- Snapshots (`%LOCALAPPDATA%\Flint\snapshots`) are of whichever folder is in use; older ones stay until they expire. Flint restarts to switch.

### Quick notes (NOTE-08, D-99)
- A quick note is an ordinary note file at the folder's top level, named after when it was made (`Quick note 2026-11-04 1530.md`; `(2)` added for a second one in the same minute), with `quick: true` in its header next to `flint`, `id` and `mode: note`. Plain markdown, readable in Obsidian; snapshots and export carry it like any note.
- Flint lists it under Quick notes (not among Lists or groups) while the flag is there. Keep as a note (or a move to a group) removes the flag. An empty untitled quick note (nothing after its header) is deleted for good when it is left.
- **D-102:** the flag has two values: `quick: true` (untitled, still its time-based name) and `quick: 2026-11-04` (given a title that day). A title renames the file and sets the day (one undo step); at the next day change (and at start-up) Flint removes the flag of quick notes titled on an earlier day, so they become normal notes. A reader that doesn't know the day form treats any `quick` line as an unknown header field and keeps it.

### Trash (DATA-02)
- Deleted lists move to `.flint/trash/` with their deletion time. Deleted tasks are stored there with their original list ID and deletion time so they can be restored in place.
- **Layout (Proposed, M4 step 4, D-50):** plain markdown, readable and restorable by hand until the Trash screen (M7). A deleted list or note is its file, moved there as `<YYYY-MM-DD-HHmmss>-<name>.md`. A deleted task is `<YYYY-MM-DD-HHmmss>-task-<id>.md`: a header with `trashed` (the deletion time), `list` (the list ID) and `listName`, then the task block as it was, subtasks and body included. The task file is written before the task leaves its list, so it is never only in memory. IDs in the trash stay taken (D-29). Undo in the main window removes the trash file again or moves the list back.
- Items older than 30 days are purged (then MEDIA-04 runs).
- **D-97 (0.4.30):** the Trash view reads these files as they are (a task's header says when and from where; a list's or note's deletion time is its name's stamp). Restore removes the file (undo writes it back); Delete now and Empty Trash delete it for good; the expiry runs at start-up and at each day change. **Orphan cleanup (MEDIA-04)** runs at start-up only: an attachment in `attachments/` that no markdown file in the Flint folder mentions (lists, notes, `.flint/archive/`, `.flint/trash/`; its file name as written or URL-encoded) and that is over a day old is deleted.

### Undo (DATA-03)
- An in-app operation history (per session) covers text edits and structural operations: delete, move, reorder, priority, completion, pin, conversion (TASK-17 too), bulk actions, multi-line paste.

### Snapshots (DATA-04)
- Periodic zipped copies of the Flint folder (excluding nothing; it's small) in `%LOCALAPPDATA%\Flint\snapshots`, taken only when something changed. Restore from settings. Retention: Q-05 (**Proposed:** hourly for 48 h, then daily for 30 days).
- **D-84:** snapshots store each attachment once (an unchanged attachment, large ones especially, is never zipped again); linked files (MEDIA-03) are never in a snapshot.
- **D-97 (0.4.32):** not zips but a manifest per snapshot (`<YYYY-MM-DD-HHmmss>.json`: path → content hash) and each content once, gzipped, under `blobs/<first two hex>/<sha-256>`; taken a minute after start-up and hourly when something changed; pruned as Q-05 says; `.git` and temp files left out. Restoring (one list or note, or everything) takes a fresh snapshot first and is one undo step.

### Export (DATA-05)
- One click → a zip of the entire Flint folder, saved where the user chooses.
- **D-97 (0.4.32):** the tray's Export Flint folder…; a standard zip (deflate, UTF-8 names) with the folder inside named `Flint`; `.git` and temp files left out; written to `<name>.part` and renamed when complete.

### File watcher (DATA-06)
- Watch the Flint folder recursively; debounce bursts.
- Ignore Flint's own writes (track what was just written).
- On an external change: re-parse the file and update the UI **without losing cursor position or selection**.
- If the user is editing a task that also changed on disk: merge by task ID; if the same task changed in both places, keep the disk version and keep the user's version as an undo step (**Proposed**). Autosave keeps this window tiny.

### Encoding
- UTF-8, `LF` line endings for files Flint creates; preserve the existing line endings of files it edits, per line (D-29). New lines use the file's most common line ending.
- Preserve a UTF-8 BOM and the presence or absence of a final newline. A file that isn't valid UTF-8 opens read-only with a notice (D-29).

---

## 7. Google Drive sync (SYNC-01, 1.5.0, D-161)

The local Flint folder stays the source of truth; Drive holds a second copy that each PC merges with. Behaviour and wording are in 02 SYNC-01; this section is the data.

### In Drive
```
My Drive/Flint/                 ← found by its Drive ID, so renaming or moving it changes nothing; development builds use "Flint (development)"
  Inbox.md                      ← a synced list or note: the same file, the same name as on disk (byte for byte as the PC that wrote it last has it)
  Groceries.md
  attachments/                  ← attachments inside the Flint folder that a synced list or note links
  .flint-sync/
    groups.json                 ← synced groups: { "flint": 1, "groups": [ { "id": "g-k3f9", "name": "Personal", "lists": ["l7c2", "n4d8"] } ] }
    items.json                  ← per synced list or note (by list ID): its file's Drive ID; per task ID `created` and `lastTouched`; the linked files of its lines: { "<file:/// target>": { "device": "DAVIT-LAPTOP", "size": 1932735283 } }
    removed.json                ← what left Drive and why: { "<list ID>": { "how": "deleted" | "unsynced", "at": "<ISO time>", "device": "DAVIT-LAPTOP" } }, kept 90 days (Proposed)
    compat.json                 ← SYNC-02 (D-166): { "flint": 1, "sync": 1, "raisedBy": null | { "device", "app", "version" }, "devices": { "<device name>": { "app": "Flint" | "Flint for Android", "version": "1.6.0", "sync": 1, "seen": "<ISO time>" } } }
```
- **D-185 (AGENT-01, AGENT-06), as built:** `items.json`'s per-task times also carry `cb` (the agent that created it) and `tb` (the one that changed it last) when set: `cb` from the side that saw the task first, `tb` from the side with the later change (none there, the user changed it last: none); and a top-level `agents: { "<list, note or group ID>": { "hidden": true | false, "at": "<ISO time>" } }` for synced items only, merged by the later `at` (one map for lists, notes and groups rather than an entry in `groups.json`, Proposed). New optional fields: the sync version stays 1 (SYNC-02).
- **Sync version (SYNC-02, D-166):** every run reads `compat.json` first. A `sync` higher than this app supports stops the run before anything else is read or written. Missing, it is created with `sync: 1` (Drive folders from 1.5.x). Each run updates its own `devices` entry. Unknown keys anywhere in the `.flint-sync` files are kept when a file is rewritten (a round-trip test), so a field added later never breaks an older app. A synced file whose frontmatter `flint:` is higher than this app reads (§3) is never merged or written by this app; it downloads as it is and stays read-only.
- Only files Flint created are visible to it (`drive.file`); a file added to the folder by hand in Drive is not seen. Each file's Drive `appProperties` carry `flintId` (the list ID, or the attachment's file name), so Flint never matches by name alone.
- **Deletes** move files to Drive's own trash (Google keeps them 30 days), never deleted for good, and are recorded in `removed.json`: `deleted` means "to Trash on every PC", `unsynced` means "each PC keeps its copy and stops syncing it". A file that disappears from Drive without a record (removed in Drive itself) counts as `unsynced`.
- `.flint-sync/*.json` files are written whole with Drive's `If-Match`-style revision check (the file's `headRevisionId` read before; a changed one means read, merge, write again), so two PCs never overwrite each other's bookkeeping (Proposed). **D-190 Q9:** Drive has no real conditional write (the check comes right before the write), so after every write of a synced file or bookkeeping file Flint lists its revisions; if the one before its own isn't the one it read, another PC's write was replaced: that revision is downloaded, merged in and written again.

### On each PC (app data, never in the Flint folder)
```
%APPDATA%\Flint\sync\
  account.bin                   ← the refresh token and account e-mail, encrypted with Electron safeStorage (DPAPI)
  account.microsoft             ← the same for OneDrive, instead of it (D-197)
  state.json                    ← the Drive folder ID, the mode (everything | chosen), the chosen items (list and group IDs), the items stopped on this PC, the Drive-side IDs and revisions last seen, the last sync time and status; while merged lists are being written here, each one’s text before, the text written over it and Drive’s copy that went into it (`landing`)
  base\<list ID>.md             ← what each synced list or note here was last made from (the last synced version, or Drive's copy just merged into it): the base of the three-way merge
```
- Losing `base\` turns the next merge into a first meeting (02 SYNC-01: union by ID, both versions kept), never into lost data. Losing `state.json` is like a new connection. Snapshots, Trash, the archive, `today.json`'s order, the sidebar's order and `ui-state.json` stay per PC.
- **Device name:** the Windows computer name (`os.hostname()`), upper case, used in conflict callouts and for linked files.

### In OneDrive, and from one place to the other (D-197; as built on `next`, the screens still to come)

- **One place at a time:** Google Drive or OneDrive; `state.json` says which (`provider`), and with it which sign-in is read: `account.bin` (Google's) or `account.microsoft`. Writing `state.json` is the moment a PC switches.
- **OneDrive:** the app's own folder, `Apps/Flint` (a development build: a folder in it), laid out as in Drive. A list's ID is in its file's description (`Flint list: <id>`), or, for one cut off before that was set, in its text. A name is taken once per folder: a second "Trip" is "Trip 1". A revision is the content's tag (cTag). A file in the recycle bin can't be read: a list deleted elsewhere and edited here is taken out of it first, and then merged like any other.
- **Moving (`move.ts`):** (1) this PC syncs the old place to the end; (2) a new place nobody uses, or one left before, is claimed (`compat.json`: `filling`), what was written there too late to be taken along the last time is brought along, and the rest goes to its trash; (3) every file is copied and checked, texts by reading them back; (4) the old place's `compat.json` gets `moved` (the move's ID, provider, account, folder, device, time) and sync version 2, so that older Flints pause; (5) what others wrote until then is copied too; (6) the new place gets `.flint-sync/moved.json` (what was copied, at which revision and hash) and is open; (7) this PC takes its merge bases over and goes on there. Cancelled or failed before (4), nothing has changed; stopped after it, the move is finished at the next start, or by another PC that goes along after an hour; a claim whose move was given up before (4) is cleared by whoever has waited there for an hour without seeing it stir (the PC that made it: at once), and one that was left after (4) opens after a day. **A place other PCs sync with is only added to**, and only after the mark (4): it gets the lists and attachments it lacks, nothing there is changed or removed, and what differs is merged by each PC's own sync. A place whose move isn't finished is never emptied either (its lists may be there only); left for an hour, its mark goes and it is in use again. Two PCs that move their lists to each other's place at the same time: one of the two marks goes, the same for everyone. How long ago another PC did something is judged by the provider's clock: each PC notes how far its own is off when it writes (`ahead` in `state.json`).
- **The others pause** and go along when asked. Each keeps its merge bases; a list it wrote at the old place after it was copied gets what was copied as its base, so its edit isn't taken for a deletion; where it can't be told whether it was ahead or behind, both texts are kept; one it made too late goes up as new.

### Merge rules (core, `packages/core/src/sync/`)
- **Task lists:** three-way by task ID (D-161 Q4); the rules are in 02 SYNC-01. The result is written by the canonical writer, so lines nobody changed stay byte for byte. A **title conflict** keeps the other title as the body's first line: `Other version (DAVIT-LAPTOP): <title>` (indented as body text).
- **Notes, bodies and non-task content:** a line-based three-way merge (diff3). **Lines both sides added at one place are both kept, with no callout (Davit, 11 and 23 Dec 2026):** what is on Drive first, then this PC's, as this PC is the only one merging those two copies (a write lands only over the copy it read; also after a refused write, and in a space). The one exception is a nested line: it stays under its own parent, so it comes before any line of the other block that is indented less ("  - detail" added under "- B" here, "- C" added after it there: the detail stays under B). The same block added on both sides is there once. **So is a line both blocks begin with,** when each side added exactly one copy of it; both only when the two sides took out the same copies of the base's, or none (the same line moved to one place on two PCs); so too when what one side added repeats the end of what the other changed right above it, or the start of what it changed right below. Otherwise both copies stay, so there are never fewer than either side has ("- call Bob" moved here, another one added there: two). A line in common further into the blocks stays in both. **Changes at different lines combine also when they touch:** a line edited here, one added right under it there. Kept as a callout: lines added right under a line the other side took out, or under a parent that became another item, not more than half of its words left (a finished or corrected word counts as left): their place is gone (a blank line taken out doesn't count); a first meeting (no base: a line both changed reads as two added); a code fence among the changed lines (they could move into or out of code); an agent's undo (never over a later change, D-185). **Writes made side by side** and merged back by several devices at once (§9; also while this PC can't tell whether its last write is in Drive's file) are the other case: there the two blocks are ordered by their text and the stricter rules of 11 Dec hold (a callout when the blocks share a line or a change touches them), for everything merged in that run, so every device builds the same. Where both sides changed the same lines, this PC's lines stay and the other side's follow as a callout:
  ```markdown
  > [!conflict] Also changed on DAVIT-LAPTOP, 10 Nov 14:02 (the 1 line above is WORK-PC's)
  > Leave Saturday morning instead. The drive is about three hours.
  ```
  The parenthesis says how many lines right above the callout are this PC's version and whose they are, so **Use … / Keep mine / Keep both** know exactly what to replace on any PC (Proposed, found while building: without it the other PC couldn't tell where this PC's version starts); when this PC deleted the lines it reads `(WORK-PC deleted these lines)`. An empty other side reads `> (deleted these lines)`. Inside a fenced code block the callout goes after the fence (a callout inside code would be code) and reads `(WORK-PC's version is in the code block above)`; Use … is then not offered (Keep mine / Keep both are). The format is plain markdown; Flint recognises `> [!conflict]` callouts (case-insensitive) for the card, the chip and the popover, and **Use … / Keep mine / Keep both** edit the text (02 SYNC-01).
- **All lists here first, then their bases, then Drive:** the merged lists of a run are written on this PC, every one of them, before Drive's copies that went into them become their bases, and nothing goes up before that. So a task moved between two lists with an edit is never known here from one list and missing in the other. An upload cut off after it (offline, a full Drive, Flint closed) leaves this PC's own lines as the only change since.
- **A run that stops while it writes them** (Flint closed, a list another program holds) leaves a note in `state.json` (`landing`, all lists of the run together), and the next run finishes it before it asks Drive. **What was written is told by the text, never guessed:** a list equal to the text noted, or holding every line of it in order with no line back that it took out (blank ones don't count), was written; one equal to the text before wasn't, and is written now (also when it was deleted since). A list that was deleted here and is back as it was (Undo, a restore from Trash) isn't taken for written: it was made from its last synced text, and is merged from that. In any other text, what was to be written is merged as any change, together with every other list changed here since, as a task may have been moved: what clashes gets the callout, nothing is taken for deleted. A list changed here while the run read Drive is merged the same way, but as an arrival (nothing of it can be there yet): lines both added stay without a callout. **A list stopped on this PC or moved to another space meanwhile** isn't written; then no base moves, and the lists already written for that merge go back to what they were, as a task on its way to it is nowhere else (what was typed in them since is kept: the way back is merged, all lists at once, noted before it is written and finished by the next run if Flint is closed; a task whose own list left too stays where it is). A list being typed in, or held by another program, is waited for: the others are written meanwhile, no base moves and nothing goes up. **A list that gets a task is written before the one that loses it, and that one waits if the first can't be written (of two that swap tasks, the first has both for a moment):** wherever a run stops, the task is in a list on this PC, maybe in two, never only in the note. A list a newer Flint wrote is never merged: no base moves then. **An old note does nothing:** it counts only while each list's base is the one noted or Drive's copy noted with it, in the same Drive folder; Flint 1.9.1 and older leave it out when they save. What remains: closed in the moment a list was written, and what arrived in it edited before the next start, both versions stand in a callout.
- **A list deleted on one PC and edited on another** comes back (02 SYNC-01), with what this PC hadn't seen of it: its last copy in Drive (in Drive's trash, readable until it is deleted for good) is merged in like any change; in a space, the newest version in the file's history that has it (found in a few steps, not by reading them all). A task that is in another list there by now stays in that one. When that copy is gone, the edited list comes back as it is here; while Drive only refuses to give it, that list (in a space: the round) waits, five times at most. `removed.json` names the deleted file (`file`), as the list may have been put back and deleted again since. **What this PC's last write replaced (§9, the write gap) comes back with it:** when a sync stopped before that was merged back, the file's versions are asked for in the trash too. Google documents that a trashed file can be accessed until it is deleted for good, and says nothing of its versions: when Drive refuses them, the list waits a few runs (nothing else does), then comes back without them. **A list deleted here** likewise goes to Drive's trash only once it is known what this PC's last write to it replaced: while Drive's version list lags or refuses, the delete waits, 20 runs at most; another PC's replaced edit then brings the list back (the edit wins).
- **First meeting** (no base): task lists merge as a union by task ID (a task on both sides with different content is two tasks, the incoming one re-IDed; the same content is one); notes with different text keep both (this PC's text, then the other as a callout).
- **Clocks:** a `lastTouched` from Drive later than the upload's server time (Drive's `modifiedTime`) is taken as that time; a local one later than now as now.
- **Frontmatter:** keys merge one by one (Flint's `flint`, `id`, `mode`, `quick` and unknown keys alike), the later change winning; a mode change (LIST-04) on one side converts the merged result.

### Task IDs (D-161 Q2)
- From 1.5.0 Flint writes new task IDs with **6 characters** (`[a-z0-9]{6}`, still within 04 §3's 4–6), so independent PCs rarely pick the same one; existing IDs stay. A collision found while merging re-IDs the incoming task (its Today order and reminders bookkeeping follow it).

### Lessons kept from the folder-sync idea
- Folder-sync services (OneDrive) can't merge concurrent edits and create unnoticed conflict copies (`Inbox-DESKTOP-7QK2M1B.md`); that is why Flint syncs through Drive's API itself and never writes conflict copies. Keeping all app and UI state outside the synced data (already the v1 design) still applies.

## 8. Flint for Android (D-165, Proposed)

- **The Flint folder** is in the app's private storage (`<files dir>/Flint/`), with the layout of §2: the same list and note files, `attachments/`, `.flint/` (meta, today, sidebar, trash). The same core writes them, so the format, IDs, Trash (30 days) and quick notes are identical.
- **Atomic writes (DATA-01):** a temp file in the same folder, flushed, then renamed over the old one, as on the PC; a file the parser doesn't understand is never rewritten.
- **App state** (the last tab, drafts, sync's `state.json`, `base/` and the account) lives beside it in the app's private storage, never in the Flint folder; the account in Android's encrypted storage (Keystore).
- **Android's automatic backup is off** (`allowBackup="false"`, no backup rules): nothing reaches Google unless the user syncs it.
- **Uninstalling deletes all of it** (Android's rule for private storage). First use and Settings say so; Export and sync are the ways to keep a copy.
- **Export (MOB-12):** copies the Flint folder (without temp files) into a folder the user picks with Android's picker, as plain files; a one-off copy, so Android's slower document access doesn't matter.
- **No snapshots** on the phone in the first version (DATA-04 stays a PC feature; Proposed). Synced items have their PCs' snapshots and Drive's history.

## 9. Spaces (SPACE-*, D-189; Proposed unless D-189 records it)

### On disk
```
<Flint folder>/                 ← the personal space, as §2 (Inbox, its lists, attachments/, .flint/)
  Spaces/
    Home/                       ← a shared space: the layout of a Flint folder, one level (Davit's decision 4)
      Groceries.md
      Flat repairs.md
      attachments/
      .flint/
        space.json              ← { "flint": 1, "id": "s-k3f9", "name": "Home" }: what makes this folder a space
        sidebar.json            ← this space's groups and manual order (§3's format)
        meta.json, archive/, trash/   ← as §2, for this space's lists
```
- **A folder is a space only with `.flint/space.json`.** A `Spaces` folder the user already had, or a subfolder of it without that file, is never read as a space (it stays outside Flint, as any subfolder does, D-23). Inside a space folder D-23's rules hold: its top-level `*.md` files are its lists and notes; no folders inside a space.
- The folder is named after the space (sanitized for Windows like list files) and renamed with it; Flint finds a space by its `id`, never by the folder's name.
- **Yours, in the personal space's `.flint/`:** `today.json` (Today's order and pin days, across spaces) and `focus.json` (the sprint, across spaces) keep task IDs from any space. There is no Inbox in a shared space.
- **Task IDs** stay unique across the whole Flint folder, spaces included (D-29's rule); joining or merging a space whose IDs collide with yours re-IDs the incoming tasks as D-161 Q2 does. A list moved between spaces keeps its ID and its tasks' IDs.
- Snapshots (DATA-04), Export (DATA-05) and changing the Flint folder (DATA-07) carry `Spaces/` with the rest. The file watcher watches it like the top level.

### Personal fields in shared lists (SPACE-09, Davit's decision 3)
- **In your local file** a shared list's task lines carry **your** `pinned`, `reminder` and `muted` fields as any list does (§3), so Today, reminders, Obsidian and agents see them as usual.
- **The shared copy never has them.** Before a shared list goes up, those three fields are taken out of every line (the canonical writer's order otherwise unchanged); the space's merge base (below) is a shared copy too. After a merge, **your** fields are put back on the merged lines by task ID (a task that is gone loses them; a new task from someone else has none). Every other field, known or unknown, is shared.
- Converting a shared list to a note and back, and moving it out of the space, keep your fields in your file. Moving a list **into** a shared space uploads it without them.
- **Your other devices get them through your own file, never through the space's (D-190 Q10, changed by Q14):** for a space that syncs (Your devices or With people), your fields on its tasks are kept in **the Drive of the account that space syncs with**, as `<Space name>.flintmine` in your own "Flint spaces" folder, never shared: `{ "flint": 1, "space": "<space id>", "tasks": { "<task ID>": { "pinned": { "value": true, "at": "<ISO time of the change>" }, "reminder": { "value": "2026-03-10T15:00", "at": "…" }, "muted": { "value": false, "at": "…" }, "gone": "<ISO time>", "seen": "<ISO time>" } } }` (**a time per field, D-190 Q22**: changes to different fields on two devices both survive; a field set to none is kept with its time so the clear travels; per field the later `at` wins, D-161 Q4's clock rule: a time later than the file's upload counts as the upload; `gone`: since when a device found the task missing from the space, `seen`: when one found it back; `gone` counts only when later than `seen`, and per copy each takes the later time); your devices find it like the space's files (made by your Flint, so `drive.file` sees it on every device of that account; as built, by its mark `flintMine: <space id>`, never by its name, the oldest when two were made at once, type `application/vnd.flintnotes.space-mine`, Proposed; a device that finds another file than the one it last applied records your fields there afresh, so none is lost); an entry whose task hasn't arrived yet waits for it, and one for a task gone from the space is dropped 90 days after the last device noticed it missing (Proposed; the drop is applied to every merged file, so a copy that still holds the entry can't bring it back). An On this PC space keeps them in its local files only. Other members never download them. The same split applies to a Your devices space, so it can take people in later without a change of format.
- **A file-format change in all but name:** a review round (CLAUDE.md) and round-trip and fuzz tests over the split (strip, merge, re-apply) are part of the work: a task's shared part must never change by being stripped and re-applied, and your fields must never reach the shared copy.
- **Settled while building S2 (Proposed; core's `@flint/core/spaces`, `personal.ts` and `mine-file.ts`; D-190 Q22):** only **tasks with an ID** are split, by that ID (a second task with the same ID has a provisional key); a task list is saved by Flint first, so all its tasks have one, and a line without one (a checkbox typed into a note, one nested deeper than a subtask, a quoted or numbered one) is text, shared as written. Your fields are **taken out of and put into the line's own text** (before Flint's `completion`, `priority` or `id` as written, else at the end), so the rest of a line stays exactly as its writer wrote it and pinning someone else's task never rewrites their line; only when that wouldn't read back as the same task is the line written canonically. A task without your fields keeps its line exactly (a tab before a field stays a tab); `today`, `pinned`'s earlier name, is yours too and cut the same way; a field's text inside a code span is title, never cut; at most 4 places are tried per field, so no line makes the split slow (D-146; past that the line is written canonically). A shared copy that itself carries such fields (another member's Flint) loses them before yours go on: on a task with an ID, and in a task list also on one without (there it is a real task whose pin or reminder would act on your PC). A field Flint can't read (`[reminder:: tomorrow]`) isn't a field but title text, shared as the title is. **`.flintmine`:** each entry's fields in the order `pinned`, `reminder`, `muted`, then `gone`, tasks by ID; `reminder` in Flint's form (seconds kept when not zero), a day alone kept as a day and written back as written, so it keeps meaning 10:00, never midnight; at the same time the value that sorts later wins, so every device merges to the same file whatever order copies arrive in; a change is stamped no earlier than just after the one it replaces; times must be ISO with an offset, and a time later than a copy's upload counts as the upload (always the provider's upload time, also for the device's own last copy, never its clock: a device whose clock runs ahead would otherwise keep winning with its old change; one whose clock runs behind loses only a change made within its lag of another device's, as last-change-wins does); a newer Flint's file is never overwritten, and neither is one that can't be read at all (cut short: the space needs attention); another space's isn't read; a malformed entry, field or ID is left out. **On a device, each round:** record the local state against the file last applied, merge that with the provider's copy, drop what has been gone for 90 days, apply the result to the local files; that file is uploaded (so a set and a clear between two rounds is no change).

### The space's file with its provider (Davit's decision 2)
- **Two files per space (D-190 Q8)** in the creator's account, in a "Flint spaces" folder of their Drive (OneDrive the same): **`<Space name>.flintspace`** (MIME type `application/vnd.flintnotes.space`, so Google's picker can show only Flint spaces with `mimetypes`) and **`<Space name>.flintfiles`** (`application/vnd.flintnotes.space-files`). With `drive.file` the files picked when joining are all a member's Flint can ever open (picking a folder doesn't give its files, and files added later stay invisible), which is why a space is a fixed pair of files made with the space and picked together.
- **`.flintspace`, the text (Proposed format):** a zip of the space's list and note files (shared copies, above) with `space.json` (also naming its `.flintfiles` file's ID) and the space's sync bookkeeping in the shape of §7's `.flint-sync` files: `items.json` (per task, and per list or note, `created`, `lastTouched`, who created it and who changed it last: the member ID (`cp`, `tp`) and, for an agent's change, the agent's name (`cb`, `tb`, D-185), D-190 Q12), `groups.json`, `removed.json` (§7's records, plus `"how": "unshared"` with the member who moved a list or note out, D-190 Q15: the others keep their copies, not syncing), `compat.json` (SYNC-02's sync version; its `devices` keyed by device, each also with the person's display name), and `people.json` (each member's display name and address as the provider reports them, for "With Sam" and conflict callouts). Small and written often.
- **`.flintfiles`, the attachments (Proposed format):** a zip of the attachments the space's lists and notes link, `index.json` listing each attachment by its file name with the SHA-256 of its bytes, its size and who added it (`{ "flint": 1, "files": { "<name>": { "hash", "size", "addedBy" } } }`, as built after S2's review: two names with the same bytes both stay), the bytes stored once per content as an entry named by that hash; two members adding pictures at once merge as a union, never a conflict; an attachment no list links any more is dropped at the next attachments write. Written only when attachments change; several new ones in one run go up together. **At most 100 MB** in all (D-190 Q8): past that a new picture or file stays on the PC that added it, with MEDIA-03's look ("only on ALEX-PC", Copy into Flint), until there is room.
- **Written whole** with the provider's revision check (Drive's `headRevisionId`, OneDrive's eTag with `If-Match`): read, merge, write again when someone else wrote meanwhile (§7's rule). An unchanged file (same checksum) is never downloaded. Merged per file by §7's rules against the space's own merge base.
- **The write gap (D-190 Q9):** Drive has no conditional write (the revision is checked, then the file written), so after every write Flint lists the file's revisions; if the revision before its own isn't the one it merged against, another member's write was replaced: Flint downloads that revision (kept 30 days), merges it in and writes again. OneDrive gets the same check: its `If-Match` refuses most such writes (412: read, merge, write again) but accepted both in 8 of 70 races (R-S4, 06 §8). **Which revision is this device's own is found by its content** when more than one followed, never by the provider's answer, which once named the other's. **Writes made side by side don't know each other,** so a line one of them lacks isn't a line it deleted: such a revision is first brought up to date (merged with what this device had read, against the newest revision at least two minutes older than all of them) and then merged like any other change (Proposed). One that landed on this device's own write at the same moment is merged at once too, so no edit waits for the other device. A write stays in the device's journal until a check finds nothing left to merge back. **Personal sync's files (§7) have the same check** (lists, notes, `groups.json`, `items.json`, `removed.json`; since 22 Dec 2026): what a write replaced waits in `state.json` (`replaced`; `writes` for one not checked yet) and is merged back right after, in the same sync.
- **Untrusted content (D-190 Q11):** both files come from other people's Flint and are checked before anything is written: entry names (no `..`, no absolute paths, no folders but `attachments/`, only list, note and attachment names, made safe for Windows like list files), the unpacked size (at most 100 MB of attachments and 20 MB of text, Proposed) and the number of entries (at most 10,000, Proposed). A file failing a check isn't applied at all; local files stay as they are and the space needs attention ("Home's file couldn't be read safely"). Attachments written from a space get a `Zone.Identifier` stream (`ZoneId=3`, Mark-of-the-Web). **Settled in the Q11 review round (25 Nov 2026, Proposed):** names also never look like an 8.3 short name (`GROCER~1.md` is another file's second name on most Windows drives), another device name (`CONIN$`, `CONOUT$`, `COM0`, `LPT0`), nor hold zero-width or bidirectional characters or look-alikes of `/`, `\`, `:` and `.`; two names are one when Windows would see them as one (case by upper and lower case, so the Greek final sigma counts; Unicode composition); an attachment is never a type Flint never attaches (D-84) nor one Explorer reads just by showing the folder (`.library-ms`, `.search-ms`, `.searchConnector-ms`, `.url`, `.website`, `desktop.ini`: a remote icon path there can send the Windows sign-in without a click); who added it is plain text. The zip reader refuses a deflated entry larger than what it holds, entries sharing or overlapping bytes, and a local header naming another entry than the directory, so no archive is slow to read; the writers refuse what the readers would. The hash of attachments is the platform's in the app (core's pure SHA-256 takes seconds on 100 MB).
- **Conflict callouts name the person:** `> [!conflict] Also changed by Nino on NINO-LAPTOP, 10 Mar 09:52 (the 1 line above is ALEX-PC's)`; the card reads "Also changed by Nino" and its button "Use Nino's" (SPACE-08; the device on hover). As built (11 Dec 2026): who wrote the other copy is its last writer in its `compat.json` (each device enters itself, with its member, before it writes), named as `people.json` has them (the address when it has no name), at that copy's upload time; Flint's callout reader takes the person part as optional, so personal sync's callouts read as before. (A Flint before 1.8 wouldn't recognise a callout with a person, but spaces need 1.8 on every member.)

### On each PC (app data, never in the Flint folder)
```
%APPDATA%\Flint\
  accounts\<account id>.bin      ← each connected account's refresh token and address, safeStorage (several, Davit's decision 5); as built (S3a, Proposed): personal sync's account stays in sync\account.bin (moving it could sign you out) and is listed first, every other account is a file here
  spaces\<space id>\state.json   ← the provider and account, the space file's ID and last revision, whose Drive it is in, the last sync time and status, removed or left
  spaces\<space id>\base\        ← the last synced shared copies: the space's merge base (with the attachments index last synced); as built, `base\space.flintspace`
  spaces\<space id>\files.json   ← the `.flintfiles` as last synced: its revision, its attachments' names, those left out for room or not writable here at that revision, a write whose gap check didn't run (Proposed, S2)
  spaces\<space id>\mine-pending.json ← a `.flintmine` write whose gap check didn't run (Q9's journal; Proposed, S2)
  spaces\<space id>\mine.json    ← your `.flintmine` as last applied to the space's files (SPACE-09; Proposed, S2)
  spaces\<space id>\round.json   ← the sync round's own state: your fields on tasks (`carried`: from before the lists are put in place, as a task on its way to another list is in no file here for a moment, until the round's end, then only those it couldn't place yet; used only for a task no list here holds, so a pin cleared stays cleared), renames left half done, a write whose gap check didn't run (Proposed, S2); until a round's base is written, the base it started from (its hash), the lists it sent and the merged ones it is putting in place (`stage`). A round that stops leaves it: with that same base, the next round takes what was sent as the base, and a merged list where it was surely written (§7's rule); of any other list the base stays what was sent, so what arrived comes again (a line may then be there twice, never lost). A list sent as deleted and here again (a restore) has its base from before the round, so what the others wrote in it isn't undone by the old copy. With any other base it does nothing, and Flint 1.9.1 leaves it out. A list another program holds keeps its base and waits for the next round, which goes on with the lists after it and says at its end what went wrong
  spaces\<space id>\meta\        ← the space's bookkeeping files as last merged, until each is made from the space's own files (Proposed, S2)
```
- The upload of a list just moved into a shared space waits until its undo toast is gone (SPACE-07): the move is held in `state.json` as pending and dropped by Undo.
- **`state.json` as built (S2, Proposed):** `{ "flint": 1, "provider", "account", "fileId", "mineId" }` (the provider, the account's address, the `.flintspace`'s ID there, your `.flintmine`'s once found), and `"filesId"` (the space's `.flintfiles`, as `space.json` names it), unknown keys kept; a space without one is On this PC. The last sync time and status are the running app's for now (S3's card shows them).
- **When a space syncs (Davit, 11 Dec 2026, after the spaces preview; supersedes personal sync's 5 s and 3 minutes here):** a second after a change here (not restarted by the next ones, so typing goes up as it goes); when Drive's change feed (one call per connected account, saying which of Flint's files changed) about every 3 s while a Flint window is in front, every 30 s behind other windows, every 3 minutes once the PC has been idle 5 minutes, and at once when a Flint window comes to the front; a change there starts the round it needs (OneDrive the same, 05 §5); every 3 minutes as a fallback; on waking and when the network is back; one round at a time per space, one more queued behind it. A **quick round** sends only the space's text; your `.flintmine` and the attachments go at most every 30 s, and at once when your pins, reminders or mutes or the attachments linked change here, or the feed says those files changed. A round with nothing new uploads nothing: a device's `compat.json` entry is refreshed only when it changes or once a day (the preview: every member's Flint uploaded every round). A conflict callout names who last changed that list (or one of its tasks) on the other side, from its `items.json`, on that person's device, not the copy's last uploader. Offline: again after 2 s, doubling up to 3 minutes. A problem never changes local files; it becomes the space's status in plain words: "Sign in again", "Google Drive is full", "Home's file couldn't be read safely", "Two files in Home are the same list (a copy made outside Flint)", "Update Flint to keep syncing" (a newer Flint's `.flintmine`), or a file busy here (the next round in 5 s).
- **The space's sync version (SYNC-02 for spaces, S2, as built):** each round enters this device in the space's `compat.json` (`devices`: app, version, sync version, `seen`); copies are merged per device (the later `seen`) with the higher `sync` and whoever raised it, never one side's whole file; a space file at a higher sync version than this Flint handles is never merged or written (checked before the merge: "Update Flint to keep syncing"; the regular rounds keep checking). **The space's groups (as built):** `groups.json` is made from the space's sidebar on each device and put back into it (every group in a space is shared); merged three ways by group ID with personal sync's rules (deleted on one side and unchanged on the other: gone, its lists stay; a rename taken, both renamed: this side's; members: what either added minus what either removed; a list moved into two groups stays in the first); names from other people plain text, IDs in Flint's form. **Who created and changed what (D-190 Q12, as built, Proposed details):** `items.json` is `{ "flint": 1, "items": { "<list ID>": { "c", "t", "cp", "tp", "cb", "tb", "tasks": { "<task ID>": { … } } } } }`: created and last changed (ms), the member who created it and who changed it last (`cp`, `tp`: their account's address; `people.json` names them), the agent for an agent's change (`cb`, `tb`, D-185). Made from the space's own `.flint/meta.json` on each device (its entries gain `createdPerson` and `touchedPerson`; a change made here clears the last person, as it clears the agent); in the merge, anything whose time is later here than in the base was changed by this member; copies merge per entry (the earlier created with its creator, the later change with its person); only lists and tasks the merged space holds are kept, each task under the list it is in now. Put in place before the round's lists are written, so a task arriving already has its times and its arrival is never taken for a change here, and even when the bookkeeping changed here meanwhile (merged by time, nothing of it is lost). **Names (as built):** `people.json` is `{ "flint": 1, "people": { "<address>": { "name", "owner", "at" } } }`: each device writes what the provider reports of the space's members (asked at most hourly; a provider that won't say leaves the last names), copies merge per address (the later `at`), and a member who left keeps their name, so "Created by Sam" still reads: **someone the provider no longer lists is marked `"left": true`** as of that ask (S3c, Proposed; a later ask that lists them again clears it), so the space's people, its kind and Share again's invite count only its members. **After the S3 review (11 Dec 2026):** another copy's `people.json` and `removed.json` times are no later than its upload time (a far-future time would win every merge), and over 10,000 records `removed.json` keeps the newest; whose Drive holds the files is asked of the provider, not read from `people.json` (anyone in the space writes it). A space's sync state in app data starts afresh (`base`, `meta` but `removed.json`, `round.json`, `mine.json`, `files.json`, `unsharing.json`) when you leave it, when a new folder joins it, and when an ended copy joins other files than it ended with. **Spaces left on this PC (S3c, Proposed):** `spaces-left.json` in app data (`{ "left": [<space ID>…] }`): never offered here again from your other devices' `.flintmine` files; joining one by its link takes it off. A space whose files are gone is never offered. **Taken out of a space (D-190 Q15, S3c, as built):** `removed.json` is `{ "flint": 1, "removed": { "<list ID>": { "how": "unshared", "at": <ms>, "by": "<address>" } } }`, merged per list ID (the later record), kept for good (a member back after months never brings the list back); a list it records is dropped from the merged space whatever was edited meanwhile, and each member who holds it keeps their copy: the file stays in the space's folder and leaves the space's sync, never in Trash (detached even when it changed during the round). In app data, per space: `unsharing.json` (lists moved out here, by ID with the time, until the next round records them; one back by Undo is forgotten) and `detached.json` (lists another member took out, kept here: who and when; a record goes once its list leaves the folder; kept through Share again). A list moved into a space it was taken out of gets new list and task IDs (Davit, 11 Dec 2026); a detached file holding the name a new list of the space needs moves aside as "<name> (not shared)".
- **The attachments round (S2, Proposed), after the text and your fields:** only attachments the space's lists link take part. Each round asks the file's revision (one small request, when anything is linked); when it changed since this device last synced it, the file is read and its index is what this device knows. One linked here that the file doesn't hold goes up (by name: Flint never rewrites an attachment), merged as a union by name; with nothing new here nothing is written. Attachments here are checked by size; their bytes are read only to go up. An attachment is dropped only by a device that knew it and whose lists no longer link it, so one another member added a moment ago, whose list hasn't arrived yet, is never dropped. Past 100 MB this device's new ones wait, largest first (chosen before anything is packed, so a large batch never stops the round), and stay on this PC until there is room: they aren't offered again until the file changes or this device has something of its own to drop. One missing here is written from the file under its name, never over a file of that name in any case (or Unicode form), marked as from the internet before it is put in place; one that can't be written isn't fetched again until the file changes. Where hard links don't work (exFAT, FAT32, some network shares), new files are copied in with the same refusal of a taken name.
- **The round on this PC (S2, Proposed):** each write to a space's folder runs in the workspace's queue with the check that allows it, so none of Flint's own writes lands in between; it is atomic, and the workspace reads it as another program's edit (open views and the editor keep their place). A new list is written whole and then linked in under its name, which fails if the name was taken meanwhile; a rename checks the name is free (a change of case only renames in place); a list the merge dropped goes through Flint's own delete (the space's Trash, Undo-able); a note being typed in with nothing saved waits for the next round. A list file that can't be read, or reads empty (another program writing it), stops the round before anything goes up: read as deleted, it would be deleted for everyone. A `space.json` from another member may rename the space, never change its ID.
- Losing `base\` turns the next merge into a first meeting (§7), never lost data; losing `state.json` is like joining again (the join link or Join with an invite link).
