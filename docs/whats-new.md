# What's new in Flint

What the app shows in its **What's new** card after an update (APP-15, D-117). Newest first. Each version gets 2–5 highlights in plain language: what's new and how to use it (e.g. "Mini mode for calls: Ctrl+Alt+Space"). No decision numbers, tests or file names; those stay in [`release-notes.md`](release-notes.md), the detailed log. Written with every version bump.

## 1.17.0 (2 Jan 2027)

- **A new walkthrough:** five short steps with what you might not expect of Flint, such as writing from any app, shorthand and mini mode. Then you pick what else interests you: sync, sharing, AI agents, the Focus timer, locked notes or the keyboard. To see it, open Settings → About → **Replay walkthrough**.
- **Mini mode's tab:** the walkthrough lets you try it. Rest the mouse on the small Flint at the edge of your screen to peek, and click it to keep it open.
- **Lists with any name after `##`:** picking "R&D", "Alex's list" or a name with an emoji now puts the task in that list, with nothing of the name left in its title.
- **A hotkey another app already uses:** the walkthrough says so and opens quick capture for you. Choose other keys in Settings → Capture.

## 1.16.0 (1 Jan 2027)

- **Rename a space:** in Space settings, or press Ctrl+K and type "rename". Everyone in it sees the new name.
- **Keep a space that ended:** if someone stops sharing a space with you, **Keep as my own space** makes your copy a space of yours, on this PC. You can sync it to your devices or invite people to it later. **Leave** offers the same.
- **Invites from your phone:** with Flint for Android 1.5.0 you can make, share and join spaces on the phone too.
- **Join with an invite link** no longer fills in a link you already used.
- **Safer shared spaces:** joining a space again after you were removed can't delete anything for the others any more, and a very long list name no longer stops the space's sync. A letter you delete and type again is always saved.

Please ask the people in your shared spaces to update too.

## 1.15.0 (31 Dec 2026)

- **Spaces on your phone:** Flint for Android 1.4.0 shows your spaces too, your own and the ones shared with you. Make, share and join them here on the PC.
- **Moving a list to another space:** its old copy on your other devices now goes to the Trash by itself, once the list has arrived. A copy with something the moved list doesn't have stays.
- **Straight to the newest version:** when an update is ready, Settings → About has **Check for updates** next to **Restart now**, and Flint keeps looking by itself. You no longer install one version just to get the next.

Update Flint on all your devices: an older one keeps the old copy of a moved list.

## 1.14.0 (30 Dec 2026)

- **OneDrive with a work or school account:** your own lists now sync through it, if your organisation allows Flint. Before, sync stopped and said "Offline". A space for your own devices works too; people outside your organisation can't be invited to it, and Flint now says so.
- **Pictures that arrive late:** a synced note's text can come before its picture. The picture now shows by itself, without opening the note again.
- **When your lists move:** if another device switches your lists to Google Drive or OneDrive, Flint tells you here, with **Switch this PC too…** right in the message.
- **OneDrive on your phone:** Flint for Android 1.3.0 syncs your lists through OneDrive as well.

## 1.13.0 (30 Dec 2026)

- **Lock a note:** right-click a note and choose **Lock**. Only its title shows until you unlock it with Windows Hello, and it locks again as soon as you leave it. It is hidden, not encrypted: the file itself can still be read outside Flint, so don't keep passwords in it.
- **Roll over an overdue task:** each one has a **Roll over** button that moves it to the next time its hour comes, today or tomorrow. **Roll over all** does it for every one.
- **Dragging in the sidebar:** a list right below a group now goes into it with a small pull up, and a group's last list comes out with a small pull down.
- **A calmer cloud:** the sync icon keeps still while you type.

Update all your devices before you lock a note: an older Flint, on a PC or a phone, doesn't know about locks and still shows it.

## 1.12.4 (29 Dec 2026)

- **Undo in Triage:** Ctrl+Z after Keep now only goes back to the card you kept. Before, it also took back the change before it without showing you.
- **Shared spaces:** a rare way to lose words or a tick is fixed, when a deleted list was restored right after Flint had been closed. If Flint can't tell which of two versions of a task is right, it keeps both, so you may now and then see a task twice.
- **Fields that end with a backslash,** such as a folder path you typed into a task, stay fields when Flint saves the task.

Please ask the people in your shared spaces to update too.

## 1.12.3 (29 Dec 2026)

- **Moving your Flint folder is safe, even if something interrupts it:** what you write during the move comes along. If your PC shuts down halfway, Flint finishes the move at the next start or goes back to your old folder, and tells you.
- **Shared spaces:** if someone deletes a list and brings it back with Undo while another person is typing in it, both keep their changes. Everyone in the space should update for this.
- **Sync after an interruption:** what you type right after Flint was closed in the middle of a sync is kept.
- **Switching between Google Drive and OneDrive:** a PC no longer misses that your lists have moved because two PCs had started syncing at the same moment.

## 1.12.2 (29 Dec 2026)

- **Nothing unsaved without a word:** if a list or note can't be saved, because the disk is full or another program is holding the file, Flint now says so, keeps what you typed and saves it as soon as it can. If you quit before that and text could be lost, it asks first.
- **Source mode says so:** if a note suddenly shows its raw text instead of pictures and formatting, a line at the top now says Source mode is on, with **Turn off** beside it.
- **Pictures in mini mode:** click one in the Note tab to see it large in the main window. Pictures you can open now have Flint's own zoom cursor.
- **Hidden from agents, without gaps:** a list you hide, or add to a hidden group, is hidden on your other PCs before it arrives there.
- **Less syncing in shared spaces:** after someone reordered a group, two devices could keep syncing over and over. Now each device keeps its own order.

Please update all your PCs, and ask the people in your shared spaces to update too: the last two only work fully once everyone has this version.

## 1.12.1 (28 Dec 2026)

- **Your groups stay:** a PC set to **Only what I choose** could remove your groups from all your PCs. It no longer does. Your lists were never affected. If a group is gone, make it again and move its lists into it.
- **New tasks stay in sight:** a task you added on one PC, while another PC completed the one next to it, could end up under **Completed**. Now it stays where you put it. To bring back one that is already there, tick it and untick it.
- **Less syncing:** two PCs no longer sync over and over after you reorder the lists in a group.
- **Hidden from agents:** a list you hid could become readable for AI agents: on a PC that got it for the first time, or on all your PCs if the hidden group it was in got removed. Both are fixed. If you use this, please check on each PC that everything you want hidden still is.

Please update every PC that syncs with you, first of all one set to **Only what I choose**.

## 1.12.0 (28 Dec 2026)

- **Much faster sync:** setting up sync on a PC takes about a third of the time it did, and everyday changes reach your other PCs sooner. If your Google Drive or OneDrive is full, Flint now says which lists are waiting. They stay safe on your PC and sync by themselves once there's room.
- **Capture straight into a note:** press **Ctrl+J** in quick capture, or click its note button. What you type goes into today's latest quick note; click the note's name to pick another.
- **More for tasks and notes:** fold a task's subtasks with the new button in its row. Right-click a note for **Export as PDF…**, right-click a picture for **Delete image**, and right-click a task, list or note for **Copy ID**, which AI agents can use to find it.
- **What you type stays:** clicking another task or list saves what you were typing, and a window with text in it no longer closes when you click beside it. Letters no longer get lost when a change arrives while you type in a table. Several rare ways sync could lose an edit are fixed too.
- **Small things:** Completed stays folded after a restart, a new PC no longer rings for reminders that passed before you connected it, wide pictures show in full, and quick capture appears without a flicker.

## 1.11.0 (25 Dec 2026)

- **Your own lists on OneDrive:** they can now sync through OneDrive instead of Google Drive. In Settings → **Sync & accounts**, choose **Start syncing…** and pick where. Flint then asks Microsoft for one folder of its own, not for your other files.
- **Switch whenever you like:** next to **Where**, choose **Switch to OneDrive…**, or back to Google Drive. Flint copies your lists and checks that they arrived. Your old files stay where they are.
- **Your other PCs come along:** after a switch they pause and offer **Switch this PC too…**. What you changed on them in the meantime comes with you.
- **Fewer lost edits:** Flint now also keeps your changes when it closes or loses its connection while a list is being deleted, brought back or synced.

Update every PC that syncs with you before you switch. One that still has an older Flint stops syncing after a switch and asks for the update.

## 1.10.0 (24 Dec 2026)

- **Spaces on OneDrive:** a space can now live in your OneDrive as well as in Google Drive. Choose **New space…**, then **Your devices** or **With people**, and pick **Microsoft OneDrive**. Your own lists, outside spaces, still sync through Google Drive.
- **Your spaces follow you:** a space you make for **Your devices** now appears on your other PCs by itself. That includes spaces you already have, so some may show up right after this update. Don't want one on a PC? In Settings → Spaces, choose **Leave…**, then **Remove from this PC only**.
- **Two PCs in one note:** lines you add on both stay in order, and changes to different lines no longer end up in a conflict box. You still get one when both change the same line.
- **Fewer lost edits:** Flint now keeps your changes in many rare cases where one could disappear: a lost connection or a closed Flint in the middle of a sync, a task moved on one PC while you edit it on another, or a list deleted on one PC and changed on another.
- **Sync & accounts in one place:** Settings now shows what syncs, with which account, and what each account is used for. **Stop syncing** keeps your account for your spaces, and **Disconnect** only affects this PC.

Update every PC that syncs with you, and ask the people in your shared spaces to update too: each Flint looks after its own changes. Spaces on OneDrive need 1.10 on every PC.

## 1.9.1 (23 Dec 2026)

- **Safer sync between your PCs:** when two of your PCs saved the same list or note at the same moment, one of the changes could disappear. Flint now checks after every save to Google Drive and puts back anything it overwrote, even if your connection drops or you close Flint halfway.
- **Safer shared spaces:** when several people change a space in the same second, everyone's changes stay, also when one of them goes offline right after. A task someone has just added no longer risks showing up twice.
- **Groups stay put:** a group you had just made could vanish if another PC synced at that moment. It doesn't any more.
- **Quick from the start:** right after you connected Google Drive, changes from your other PCs could take a few minutes to show until you restarted Flint. Now they arrive within seconds straight away.
- **Adding your first Google account** from Settings → Accounts or New space works. It used to stop with “The sign-in didn’t finish”.

Update every PC that syncs with your Google Drive, and ask the people in your shared spaces to update too: each Flint looks after its own saves.

## 1.9.0 (21 Dec 2026)

- **Spaces:** keep work, home and side projects apart. Press **Ctrl+Shift+S** (or click the name above your lists) and choose **New space…**. A space can stay on this PC, sync to your own devices, or be shared with people. Today and search show every space, and Inbox stays yours, above the line.
- **Share a space:** choose **With people** and type their e-mail addresses. Flint shares it through your Google Drive, then you send the invite from Gmail or copy its link. They click the link, pick the space in Google's window, and they're in. Pins, reminders and mutes stay each person's own.
- **Changes arrive in seconds:** what you type goes up about a second later and shows for the others within a few seconds while Flint is open, in shared spaces and in your Google Drive sync alike. Two people adding lines at the end of the same note no longer get a conflict.
- **Space settings:** click the people under a space's name to see who's in it, then **Space settings…** to remove someone, leave the space, or let AI agents change it (a space you share is read-only for agents until you allow it). Moving a list out of a shared space leaves the others their own copy.
- **Small things:** pressing Enter in a list no longer leaves a blank line before the new item.

## 1.8.0 (13 Nov 2026)

- **Let AI agents work with Flint:** turn on **Settings → AI agents** and Claude, Cursor, VS Code and other AI apps can find, read, add and change your tasks and notes for you: "add a task to Backend to fix the login loop, remind me tomorrow at 9". It's off until you turn it on, and you can make it read-only.
- **One click to connect:** **Add to Claude Desktop**, **Add to Cursor** and **Add to VS Code** set it up; for Claude Code, copy the command shown. Flint also installs a skill that teaches Claude how Flint works, and a `flint` command for the terminal (try `flint --help`).
- **You stay in charge:** every change an agent makes shows in **Recent agent changes**, where **Undo** puts it back (keeping anything you changed since). Right-click a list, note or group and choose **Hidden from agents** to keep it private from them.
- **Your notes, your call:** Flint itself sends nothing anywhere; what an agent reads goes to that agent's AI provider. Agents only reach Flint on your PC, and only while this is on.
- **Shortcuts in one place:** press **?** to see every shortcut, and click one of the four hotkeys that work anywhere in Windows to change it.
- **Small things:** typing `##List` while editing a task now moves it there when you save (making the list if it's new), and Settings opens where you left it.

## 1.7.0 (11 Nov 2026)

- **Mini mode tucks into the edge of your screen:** press the new arrow button in mini mode's header (or **Ctrl+M**) and it slides away, leaving half of the Flint icon at the edge of your screen.
- **Peek without leaving what you're doing:** rest the mouse on the icon and mini mode slides out; move away and it slides back a second later. Whatever you were typing keeps the keyboard. Click the icon, or anywhere on mini mode while it peeks, to open it properly; it then stays until you tuck it away again.
- **Put it where it suits you:** drag the icon up or down the edge, or across to the other side of the screen. Near the top or bottom it snaps into place.
- **It tells you things quietly:** a white dot means a reminder is waiting, and during a Focus session a thin line round the icon fills up as it goes. Not acting on a reminder now? The X on its card puts it away; the task stays overdue on Today. And reminders that come while your PC is locked now wait until you unlock it, instead of disappearing.
- **There when Flint starts:** the icon waits at the edge every time Flint starts. Turn that or the hover off in Settings → Mini mode. **Ctrl+Alt+Space** still opens mini mode, and closes it back to the edge.

## 1.6.0 (11 Nov 2026)

- **Focus, a Pomodoro timer:** open **Focus** under Inbox. Press **Start** (or **Shift+Space**) for a 25-minute focus session, then take a short break; a long break comes after every fourth. The timer card turns white while you focus, and a sound and a notification tell you when a session ends.
- **Send tasks to Focus:** select a task in any list and press **F** (or right-click → Send to Focus). Your Focus list is only for what you're doing now; the tasks stay in their own lists. The top task is the one you're working on; **Shift+F** puts another one on top.
- **Plan your sessions:** each task shows "1/4", sessions done out of the ones you expect it to take. Hover it and use − and + to change that, and see when you'll finish under the list.
- **Your own timings:** the gear on the Focus page changes the lengths, the alarm sound, auto start and more.
- **Focus in mini mode:** click mini mode's list tab and choose **Focus** for a small timer next to your call; the tab shows the time left while you look at another tab. Today's pinned tasks are now under **Pinned**.

## 1.5.1 (11 Nov 2026)

- **A calmer sidebar:** synced lists and notes no longer each show a cloud. A cloud with "!" appears only on one that has a sync conflict to sort out. To see whether a list syncs, open it: its header says "Synced · just now".
- **Reminders at the same time stay on their hour:** on Today's timeline, reminders less than an hour apart share one row with a "+1" (or more). Click it to see the others and open one. Reminders an hour apart always get rows of their own.
- **Overdue reminders look overdue:** on the timeline, a reminder whose time has passed but whose task isn't done is no longer crossed out as if it were done. It fades like other past reminders and shows a white dot; only finished tasks are crossed out.
- **Long list names fit:** a reminder card shows a long list name on one line, shortened with "…"; hover it to see the full name.

## 1.5.0 (10 Nov 2026)

- **Sync with Google Drive:** keep lists and notes in step across your PCs, through your own Google Drive. Open Settings → Sync and choose **Connect Google Drive**, sign in in your browser, then pick **Everything** or **Only what I choose**.
- **Choose what syncs:** right-click a list, note or group and choose **Sync with Google Drive** (a group syncs everything in it). Synced items show a small cloud; the cloud button beside Lists shows how sync is doing and has **Sync now**. Right-click a synced list and choose **Open in Google Drive** to see it on the web.
- **Nothing gets lost:** changes from two PCs are combined task by task. If the same lines of a note changed on both, both versions are kept and a card lets you pick one or keep both.
- **Private by design:** only what you choose goes to a "Flint" folder in your own Drive, as plain markdown. Flint has no server, and everything still works offline.

## 1.4.0 (10 Nov 2026)

- **Send selected text to mini mode's note:** select text in any app and press **Ctrl+Alt+X**. It lands at the end of the note in mini mode's Note tab; code comes in as a code block. If mini mode was hidden, it opens ready to type; if it was already on screen, you stay where you were. Change the keys in Settings → Capture & hotkeys.
- **Mini mode shows any list:** click the Inbox tab again (or its small arrow) to pick another task list. The tab takes the list's name, adding and completing tasks work the same, and mini mode remembers your choice.

## 1.3.1 (10 Nov 2026)

- **Backslashes in tables stay as you typed them:** a Windows path or a backslash before a | in a table cell no longer gains extra backslashes each time the cell is saved. If a cell already shows doubled backslashes, remove the extra ones once.
- **Lists edited by other programs are safer:** while another program is writing a list, Flint shows it read-only for a moment instead of a blank page, and never writes over that program's work.
- **Smoother pasting from Excel:** a very large cell pastes into a table without slowing down.

## 1.3.0 (9 Nov 2026)

- **Give a task to Claude:** right-click a task (or select it and press **G**) and choose **Give to Claude**. Claude Code opens in the Claude app with the task's title, notes and subtasks ready in its message box, for you to review and send.
- **Each list remembers its project folder:** press **Shift+Enter** in the card, or right-click a list and choose **Claude folder**. Folders you used recently are offered too.
- **See the size first:** the card shows how long the task is and roughly how many tokens. A very long task goes to your clipboard instead; paste it into Claude with Ctrl+V.
- **Still private:** Flint only hands the task to the Claude app on your computer. Nothing leaves your machine unless you send it from Claude.

## 1.2.1 (9 Nov 2026)

- **Typing in tables is reliable:** keys you type right after clicking a cell, or after moving into a table with Backspace or the arrow keys, always go into that cell.
- **No slowdown on unusual titles:** a very long task title full of bracketed text no longer makes Flint pause when you save or change it.

## 1.2.0 (9 Nov 2026)

- **Tables in your notes:** a markdown table now shows as a real table. Click a cell to edit it; Tab, Enter and the arrow keys move between cells, and Esc leaves the table.
- **Grow or shrink a table by dragging:** hover a table and drag the small + beside its right or bottom edge to add or remove columns and rows. Right-click a table for Add row, Delete column, Align table and more.
- **Work with several cells:** drag across cells (or Shift+click, Shift+arrows) to select them; Ctrl+C copies them, Delete clears them, and pasting from a spreadsheet fills them.
- **Go to the list you just added to:** when a task you add from Inbox goes to another list with ##list, the toast now has Go to, which opens that list with the task selected.
- **Sharper icons:** the taskbar and tray icons keep their detail at small sizes.

## 1.1.1 (8 Nov 2026)

- **No more freezes on long pastes:** pasting a very long line (a log line, minified JSON) into the capture popup or a list no longer makes Flint stop responding.
- **Ctrl+K shows what it found in a note:** pick a line from a note and the words you searched for light up as they do in Ctrl+F, then fade; typing ends it.
- **Undo stays in your note:** Ctrl+Z in a note undoes only what you did there, never a change made to the file elsewhere, and a note opened again in mini mode never brings back another note's text.

## 1.1.0 (8 Nov 2026)

- **Notes stay tidy while you write:** bullets, checkboxes, headings and pictures no longer turn into raw markdown just because the cursor is on their line. To edit one, press ← right after it (or → right before it), or right-click a picture and choose **Edit markdown**.
- **Source mode:** press **Ctrl+Shift+E** (or right-click → Source mode, or Ctrl+K) to see a note's raw markdown; press it again to go back. Flint remembers it per note.
- **Checklists in notes look like your tasks:** the same checkbox as the task list, and a ticked item is dimmed and struck through.
- **Ctrl+E** makes the selected word inline `code`. List numbers now look like the rest of the text.

## 1.0.1 (8 Nov 2026)

- **Smoother updates:** after Restart now, Flint steps out of the way at once and a notification tells you it reopens by itself in about a minute.

## 1.0.0 (8 Nov 2026)

- **Flint 1.0:** the first public release. Flint is open source now, at github.com/DavitKhachaturovi/flint.
- **Updates come by themselves:** a new version downloads in the background, and a small note offers Restart now or Later. Turn it off in Settings → About.
- **Everything so far, in one place:** quick capture over any app (Ctrl+Shift+Space), mini mode for calls (Ctrl+Alt+Space), your clipboard history beside your tasks (Ctrl+Shift+H), and Ctrl+K for every list, task and command.

## 0.9.3 (8 Nov 2026)

- **Safer quitting:** if you quit or restart for an update right after closing the capture popup, Flint first finishes saving your draft.

## 0.9.2 (8 Nov 2026)

- **Fix:** Flint always quits cleanly now, also right after you close the capture popup or restart for an update.

## 0.9.1 (7 Nov 2026)

- **Flint updates itself:** new versions download in the background and install when you restart Flint. When one is ready, a small note offers Restart now or Later.
- **Your choice:** Settings → About shows what's happening and has Check for updates; turn off "Check for updates automatically" and Flint only checks when you ask.

## 0.9.0 (7 Nov 2026)

- **Flint is open source:** it is now a personal project under the MIT licence, with its home on GitHub. Nothing changes in how you use it.

## 0.8.30 (7 Nov 2026)

- **Fix:** a list another program is still saving opens properly once its tasks arrive.

## 0.8.29 (7 Nov 2026)

- **Smoother all round:** pinning a task with P pops the pin, the / menu in notes fades in and out, and Settings panels and Trash ease away instead of vanishing.

## 0.8.28 (7 Nov 2026)

- **Privacy, in one line:** Settings → About now starts with it: your notes never leave your machine.

## 0.8.27 (7 Nov 2026)

- **Fixes:** the sidebar highlight lands on the right row after you delete a quick note, and an empty quick note you go back to stays put.

## 0.8.26 (7 Nov 2026)

- **Tidier attachments folder:** pasted pictures no longer leave a stray folder next to them.

## 0.8.25 (7 Nov 2026)

- **Back where you were:** a list you open again returns to where you left it, also on a slower PC.

## 0.8.24 (7 Nov 2026)

- **Pictures too:** pictures you copied show in the Clipboard section. Click one to paste it into a note.
- **Delete and Clear all:** right-click an item to delete it (from Win+V too, with Undo), or use Clear all next to the eye.
- **Copy without duplicates:** Copy now works like picking an item in Win+V.

## 0.8.23 (7 Nov 2026)

- **Your clipboard history, in Flint:** the side panel's Clipboard section lists what you copied (Windows' Win+V history). Click an item to paste it where your cursor is; right-click to make it a task or copy it again.
- **Safe for screen sharing:** items show as blank bars until you rest the pointer on the section. The eye button shows them always.
- **From the keyboard:** Ctrl+Shift+H opens Paste from clipboard history… Enter pastes, Shift+Enter makes a task, Ctrl+C copies.
- **Settings → Clipboard** turns it off or shows contents always.

## 0.8.22 (7 Nov 2026)

- **Getting ready for clipboard history:** press Ctrl+K and run "Check clipboard history" to see whether Flint can read Windows' clipboard history (the Win+V list). Flint only reads it; it never changes or records your clipboard.

## 0.8.21 (7 Nov 2026)

- **What's new** sits comfortably in the middle of the window.

## 0.8.20 (7 Nov 2026)

- **What's new stands out:** the app dims behind this card until you press Got it.
- **The tour stays out of your way:** its card moves aside when a quick note opens, so you can see what you type.
- **Tips:** up to two a session, never back to back.

## 0.8.19 (7 Nov 2026)

- **Pickers:** type to narrow a list and press Enter: it always takes the top match.

## 0.8.18 (7 Nov 2026)

- **Tips:** now and then Flint suggests a quicker way to do what you just did, in a small card in the corner. Turn them off with "Don't show tips", or bring them back in Settings → About → Reset tips.

## 0.8.17 (7 Nov 2026)

- **Pin from the row:** hover a task and click the faint pin to put it on Today.
- **Any note in mini mode:** in mini's Note tab, ⋯ → "Open a note…" finds any note or quick note.
- **The tour, smoother:** it stays in view while you try the capture popup, and a quick note only counts once you've written something in it.

## 0.8.16 (6 Nov 2026)

- **A short tour:** eight steps through capturing, shorthand, lists, Today, reminders, the palette and mini mode. Replay it any time from Settings → General, or Ctrl+K → "Replay walkthrough".
- **Mini mode for calls:** Ctrl+Alt+Space opens a small Flint that stays on top and is hidden when you share your screen.
- **Sort your Inbox:** press T in Inbox and go through it one task at a time: M moves, Space completes, P pins, R sets a reminder.
- **Everything from the keyboard:** Ctrl+K finds any list, task or command; press ? to see every shortcut.
- **Settings in one place:** your Flint folder, hotkeys, reminders, link patterns, snapshots and the interface size.
