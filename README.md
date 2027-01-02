<p align="center"><img src="assets/icon/flint-icon-512.svg" width="112" height="112" alt="Flint logo: a knapped flint leaf on a dark tile"></p>

<h1 align="center">Flint</h1>

A fast, keyboard-first place for the tasks and notes that pop up while you work. Built for developers on Windows, with a companion app for Android.

## Why Flint exists

I built Flint for myself. I wanted one app that does both a real task list (like Microsoft To Do) and a real markdown editor for notes, and that fits the way I work as a developer: capturing things mid-call without breaking focus, pasting code and stack traces, linking work items, sharing my screen without leaking anything, and never losing data. Every feature and design choice here is what turned out most comfortable and efficient for me in daily use. If you work the same way, it might suit you too.

> **How this was made:** Flint was written entirely by [Claude Code](https://claude.com/claude-code), Anthropic's AI coding agent. I designed it, made the decisions, and tested every build by hand on my own machine, sending feedback round after round. The design docs and the full decision log are in [`docs/`](docs/).

![Flint: a task list with the side panel showing the selected task, its notes, a stack trace and the clipboard history](docs/readme/flint.png)

## What makes it different

- **Capture from anywhere.** `Ctrl+Shift+Space` opens a tiny popup over any app; type and press Enter. `Ctrl+Shift+X` captures the text you've selected, in a browser, Teams or a terminal. `Ctrl+J` in the popup puts it into a note instead of a list.
- **Shorthand while you type.** `!h` sets priority, `@15:00` a reminder, `##work` a list, shown live as chips.
- **Made for code.** Paste JSON, a stack trace or code and it becomes a code block with quiet grayscale highlighting. Screenshots paste straight in.
- **Mini mode for calls.** `Ctrl+Alt+Space` opens a small always-on-top window with Today, any task list (Inbox by default) and a note; `Ctrl+Alt+X` sends the text you've selected in any app to that note. Tuck it into the edge of the screen and it peeks out when you rest the mouse there. It's left out of screen shares, and so is the capture popup.
- **Your clipboard history, beside your tasks.** Windows' clipboard history (Win+V) in the side panel, one click to insert into whatever you're typing in Flint. Its contents stay hidden until you hover, so screen shares don't leak what you copied.
- **Short links you define by example.** Paste one link and type how it should look (`AB#1234`, `PROJ-42`); Flint works out the pattern and links it everywhere, both ways.
- **Plain markdown files.** Every list and note is a `.md` file in a folder you choose, readable in Obsidian (Dataview-compatible fields) or any editor. No Flint account, no lock-in.
- **Sync through your own Google Drive or OneDrive.** Keep chosen lists, notes and groups (or everything) in step across your PCs and your phone, and switch between the two whenever you like: plain `.md` files in a Flint folder of your own, merged task by task, and where two devices changed the same lines of a note both versions are kept for you to pick. OneDrive works with a work or school account too, if your organisation allows Flint. There's no Flint server, and for this Flint can't open your other files there.
- **Spaces, private or shared.** Keep work, home and side projects apart (`Ctrl+Shift+S` switches). A space stays on one device, syncs to your own devices, or is shared with people through your Google Drive or OneDrive: they click the link in your invite, and changes show within seconds while Flint is open. Pins and reminders stay each person's own.
- **On your phone too.** Flint for Android has quick capture, Today, your lists and notes with the same editor, and reminders. Its home screen widgets let you tick tasks off and write new ones without opening it, and with its Quick Settings tile you can write one while the phone is locked. It syncs what you choose through your own Google Drive or OneDrive, and other apps can share to it. Your spaces are there too: make, share and join them on either one.
- **Locked notes.** Lock a note and only its title shows until Windows Hello, or your phone's screen lock, opens it; it locks again when you leave it. It hides the note and doesn't encrypt the file, so don't keep passwords in it.
- **Works with AI agents.** Turn it on in Settings → AI agents and Claude, Cursor, VS Code and other MCP apps can find, read, add and change your tasks and notes; for scripts there's the `flint` command, and for Claude a skill that teaches it how Flint works. It's off by default, can be read-only, any list can be hidden, and you can undo what an agent changed.
- **Today, pins and real reminders.** Pin tasks from any list into Today; reminders arrive as Windows notifications, also during Do Not Disturb (with Windows' default settings).
- **Inbox triage.** Sort a pile of captures one task at a time with single keys.
- **Focus timer.** Press `F` to send tasks to Focus and work through them in 25-minute sessions, also from mini mode.
- **Hard to lose anything.** Automatic snapshots with a task-by-task compare and restore, plus a 30-day Trash.
- **Keyboard everywhere.** `Ctrl+K` finds any list, task or command; `?` shows every shortcut and lets you change the ones that work anywhere in Windows.

## Install

Download the latest `Flint-Setup-x.y.z.exe` from [Releases](https://github.com/DavitKhachaturovi/flint/releases) (Windows 11 x64; Windows 10 should work but isn't tested). It installs for you only, with no admin rights. The installer isn't code-signed yet, so Windows SmartScreen will warn you: choose **More info → Run anyway**. Flint updates itself from GitHub Releases afterwards (you can turn that off in Settings → About).

**Android 12 or newer:** open [Flint for Android](https://github.com/DavitKhachaturovi/flint/releases?q=%22Flint-Android%22&expanded=true) on your phone, download `Flint-Android-x.y.z.apk` and open it. Android asks once whether your browser may install apps. It isn't in the Play Store yet, so new versions are installed the same way, over the old one; Flint's Settings say when there is one.

## Privacy

Your notes stay on your device unless you choose otherwise, and Flint has no server of its own:

- **Sync:** only what you choose goes to your own Google Drive or OneDrive.
- **Shared spaces:** a space's lists, notes and attachments are kept in the Google Drive or OneDrive of the person who made it. Everyone in it can read, change and delete them.
- **AI agents:** what an agent reads from Flint goes to that agent's AI provider, not through Flint.

All three are off until you turn them on. Flint sends no telemetry, and otherwise only contacts GitHub to check for updates, which you can turn off. The full policy: [flintnotes.app/privacy](https://flintnotes.app/privacy/).

## Development

Windows x64 and **Node.js 24.22.1 or newer on the 24.x line** (the version is in `.node-version`; npm 11 comes with it). Installs refuse other Node versions and any package published less than 7 days ago (`.npmrc`).

```sh
npm ci                                       # dependencies, exactly as locked
npm run install-electron -w @flint/desktop   # Electron's binary (npm ci doesn't run its install script)
npm run dev                                  # Flint in development (its own identity; never updates)

npm test                                     # unit tests (Vitest)
npm run typecheck
npm run lint
npm run format:check
npm run e2e                                  # build, then the Electron end-to-end tests (Playwright)

npm run dist -w @flint/desktop               # the installer: apps/desktop/dist-installer/Flint-Setup-<version>.exe
```

The end-to-end tests keep their windows off-screen and never touch your clipboard; the capture popup's tests bring it to the front for a moment, as the hotkey does, so avoid typing while they run. `docs/` is the spec (start with [`docs/README.md`](docs/README.md)); [`CLAUDE.md`](CLAUDE.md) has the working rules. Releases are built by GitHub Actions: the desktop's from a `v*` tag, the phone's from an `android-v*` tag.

## License

MIT © 2026 Davit Khachaturovi (see [LICENSE](LICENSE)). Bundled fonts (Onest, FiraGO, Geist Mono) are under the SIL Open Font License.
