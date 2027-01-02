# Handoff: where Flint stands and what comes next (22 Dec 2026)

For the next working session (Claude or Davit). Read `CLAUDE.md` and `docs/README.md` first; this page only says where things stand and what to do next. The spec is `docs/` as always; the decisions are in `docs/07-decision-log.md` (spaces: D-189 and D-190, sync: D-161).

## 0f. 1.17.0 and Flint for Android 1.7.0: released (2 Jan 2027)

The walkthrough anew (D-233: APP-10, MOB-12, mockups 29 and 30), tried by Davit on a PC and a Samsung, and lists like `R&D` after `##` on the desktop (D-232), not tried by hand. Both from one commit (`5f56b0d`, tags `v1.17.0` and `android-v1.7.0`; the published files were checked). Next: Google Play (D-226).

## 0e. Home screen widgets and quick capture on the phone: Flint for Android 1.6.0, released (1 Jan 2027)

D-230 (MOB-22, MOB-23, mockups 26 and 28), in Flint for Android 1.6.0 (phone only; the desktop stays at 1.16.0; `eeff9d4`, tag `android-v1.6.0`; the published file was checked). Tried on the emulator (Android 17): all five widgets, ticking with Flint stopped, a tick taken back, tasks opened after Android had stopped Flint, writing over the lock screen with the switch on and off, the tile, hidden texts, midnight; then the writing window with chips and menus, which the write bar moves down into, and the fixes of its review. Tried by Davit on a Samsung (One UI 9): the widgets, the bar's movement, the side button's list, the tile on the locked phone. Samsung asks for an unlock at the side button and the lock screen's corners, and no app can change that. **Not tried:** a tick on two devices with a real account. **Lists like `R&D` with `##` on the desktop:** fixed on `next` (D-232), not released. The privacy page says what widgets and the lock screen show. **Next:** Google Play (D-226).

## 0d. 1.16.0 and Flint for Android 1.5.0: released (1 Jan 2027)

Both from one commit (`bc6e24f`, tags `v1.16.0` and `android-v1.5.0`; the published files were checked). Spaces made, shared, joined, renamed and left on the phone (D-227, D-228, D-229), and a space that ended kept as your own on both. Tried by Davit with real Google and Microsoft accounts, except renaming and the small fixes of D-229. Next: home-screen widgets and a button for a quick note (their own session), then Google Play (D-226).

## 0c. 1.15.0 and Flint for Android 1.4.0: released (31 Dec 2026)

Both from one commit (`928cc50`, tags `v1.15.0` and `android-v1.4.0`; the published files were checked): spaces on the phone, moved lists that take their old copies along (D-224), and updates that don't wait for each other (D-225). Tried by Davit on their phone and a test copy on the PC. **Not tried with real people:** two of them changing one list of a space at once. The website finds the phone's releases by "Flint-Android", which only their own text has. **Next on the phone:** joining from a link, then making, sharing and leaving a space; the Play Store. **For the next version:** the editor's unsaved letter (06 §0), the security updates of 31 Dec (D-30).

## 0b. 1.14.0 and Flint for Android 1.3.0: released (30 Dec 2026)

Both from one commit: work accounts in OneDrive, late pictures and the messages around a move (D-222), OneDrive on the phone and one client for both apps (D-223). Tried by Davit on a real work account (PC) and on their phone. `main` and both tags are at `52a7e75`; the published files were checked. Next: shared spaces on the phone, for Google Drive and OneDrive at once, starting with questions for Davit.

## 0a. 1.13.0 and Flint for Android 1.2.0: released (30 Dec 2026)

Both from one commit: locked notes (D-216), Roll over (D-220), the sidebar's drag (D-221) and the still sync cloud (D-215). Tried by Davit on the PC and the phone. Both tags are on `3e260f7`. Not tried by Davit yet: the white ring as the last list leaves its group.

## 0. 1.12.4: released (29 Dec 2026)

`main` and `v1.12.4` are at `6594382`: undo in triage (D-214), old and unseen copies of a task in a space (D-211), fields that end with a backslash (D-210), Google Drive's client in core.

**Next:** Flint for Android 1.0.0, released by its own tag (`android-v…`), prepared by its own session. Nothing is under way for the desktop app; what is known and rare is in docs/06 §0.

## 0-0. 1.12.3: released (29 Dec 2026)

`main` and `v1.12.3` are at `f5f5826`: moving the Flint folder (D-209; tried by Davit in a test copy), a list brought back by Undo in a space (D-208), the rest of D-202, node-forge 1.5.0 (D-30).

**Next:** Flint for Android goes on with its own sync (A3), Google Drive first, in its separate development folder; Davit's real lists only with Davit's OK. Nothing is under way for the desktop app; what is known and rare is in docs/06 §0.

## 0-1. 1.12.2: released (29 Dec 2026)

`main` and `v1.12.2` were at `13b8471`: saves that fail (D-201), Source mode (D-203), Hidden from agents (D-204), pictures in mini mode and the zoom cursor (D-205), a space's groups (D-206), IDs of six characters (D-207).

## 0a. 1.12.1: released (28 Dec 2026)

`main` and `v1.12.1` were at `0641dcc`: urgent sync faults only (D-202), from the branch `release-1.12.1` with a pull request for its CI, as 1.9.1.

## 0b. 1.11.0: released (25 Dec 2026)

`main` and `v1.11.0` were at `fa4c4e2`: your own lists through Google Drive or OneDrive, with switching (D-197). Left to try on real accounts: a OneDrive space shared with another person; a work or school account.

## 0a. 1.10.0: released (25 Dec 2026)

`main` and `v1.10.0` are at `4f9b369`. Left to try on real accounts: a OneDrive space shared with another person; a deleted list on Google Drive (04 §7). **Next:** your own lists through OneDrive too (D-197: decided and drawn, mockup 19; the client, the narrow sign-in, moving and following are built and tested on stand-ins, 04 §7; the screens are built (`SyncAccounts.tsx`, `SyncPlaces.tsx`), three reviews' findings fixed, tried by Davit on real accounts (25 Dec 2026); next the last review of the add-only rule, then the next version; the privacy page's wording for it needs Davit's OK); Flint for Android goes on in its own session (06 §7). Smaller, agreed for later: 06 §3 and §0's "Later".

## 1. 1.9.1: released (23 Dec 2026)

`main` and `v1.9.1` are at `7deb361`; GitHub Releases has the installer. It came from a branch, `release-1.9.1`, because `next` already had S5: `ci.yml` runs on `next` and pull requests only, so a release branch gets its CI through a pull request to `main`, which closes by itself when `main` is fast-forwarded. The branch is merged into `next`.

**Testing on one laptop:** two copies with their own names and data, `apps/desktop/dist-installer/try-on-one-laptop` in the worktree where they were made (git-ignored; `boot.cjs` sets the PC's name, `FLINT_DATA_DIR` its data). One laptop can't show different clocks or one PC asleep.

A release run's own audit can stop on an advisory published since CI passed (it did for 1.9.0): run `npm run audit` before tagging; read the advisory, see who uses the package (`npm ls`), fix by `overrides` when a version at least 7 days old fits, else ask Davit about a time-limited exception (D-30). A fresh worktree needs `npm ci`, `npm run install-electron` (in `apps/desktop`) and a copy of `apps/desktop/.env.local` before it can build.

## 2. Next: S5, OneDrive

The plan is in `docs/06` §8 (R-S4 and S5) and D-190 Q17. In short:

- **Audience (Q17, decided):** personal Microsoft accounts. A work or school account gets a plain message that its admin has to approve Flint, with Microsoft's admin-consent link ready to copy and send.
- **R-S4 is done but for the work account's message (22 Dec 2026, results in `docs/06` §8);** the app is registered (D-190 Q27). **Built first (22 Dec 2026):** the check after writing hardened for spaces (`write-safely.ts`) and added to personal sync (`sync/engine.ts`, `sync/replaced.ts`), 04 §9. **The OneDrive store is built** (`apps/desktop/src/main/sync/microsoft.ts`, `onedrive.ts`, `spaces/onedrive-store.ts`), not wired yet: 06 §8, S5; its versions are listed newest first (the store must reverse them) and the newest is read as the file itself (check the tag again after reading). What R-S4 was: a hands-on check with Davit at the keyboard: a free Azure account (Microsoft Entra tenant), an app registration (multitenant and personal accounts, "Mobile and desktop applications" with `http://localhost`, public client flows on, delegated `Files.ReadWrite`, `Files.ReadWrite.All`, `offline_access`), then a test with two personal Microsoft accounts (share and open a file) and one work account (to see the consent message).
- **Then the provider**, plugging into what spaces already have:
  - `SpaceStore` (packages/core/src/spaces/store.ts) for OneDrive: Microsoft Graph files, `eTag` as the revision, `If-Match` on writes **with the check after writing kept** (Microsoft doesn't promise `If-Match` on uploads, `docs/06` §8), sharing and members through Graph's permissions.
  - The sign-in (OAuth with PKCE on `http://localhost`, like Google's in `apps/desktop/src/main/sync/oauth.ts`), several accounts per provider (`apps/desktop/src/main/spaces/accounts.ts` stores Google accounts today).
  - The change feed (`apps/desktop/src/main/sync/change-feed.ts`): Graph's delta query for the account's own drive instead of Drive's `changes.list`; for a space in someone else's drive probably the two files' tags instead (`docs/06` §8); the same pace (3 s in front, 30 s behind, 3 min idle).
  - Joining: the join link's `m=` parameter (the sharing link, already reserved in `packages/core/src/spaces/join-link.ts`), the join page `site/join/`.
  - The UI: the provider choice in New space and Settings → Accounts; mockup 18 already draws OneDrive's states ("Join · OneDrive" and the Settings rows). **The app has no OneDrive UI yet**; mockup 18's states are the design.
- Grill Davit (one question at a time, CLAUDE.md) on anything the docs don't settle before building; draw missing states in the mockup first if any.

**Wired below the screens (22 Dec 2026):** an account is a provider and an address, told apart by `accountKey` (`spaces/accounts.ts`; a Google account's key is its address, as before); the hub, the service and `index.ts` choose the store by it; Microsoft's replaced refresh token is saved at each renewal; the network guard lets sync's session reach Microsoft only while a Microsoft account is connected; problems name the right provider. 

**The screens are built (23 Dec 2026):** adding a Microsoft account (Settings → Accounts, New space, Ctrl+K), joining on OneDrive (`spaces/onedrive-join.ts`, mockup 18's `joinmswait`, `joinnoaccess`, `joinwork`, `joinok`), New space, Invite and Sync to your devices on OneDrive, the provider named everywhere (`shared/providers.ts`). Tested on fakes only (`e2e/spaces.spec.ts`, S5).

**What is left:**

0. **Works on real OneDrive (Davit, 24 Dec 2026, one personal account in two copies):** a Your devices space made on one arrives on the other by itself, and tasks go both ways within seconds. The space itself took 57 s after start; every space there was asked about one after another, now all at once, and a look over 5 s is logged. Still to try: with people (below).
1. **The try on real OneDrive with Davit's two Microsoft accounts:** make a space, invite, join, change on both sides, remove, leave; also the three hands-on points in `docs/06` §8 (S5).
2. **The change feed is built (23 Dec 2026, on fakes; `sync/onedrive-feed.ts`),** to be seen in the same try: others' changes in a few seconds, on both sides (watch the log for `change feed`).
3. **A work account (30 Dec 2026, D-222; `docs/06` §8):** your own lists and a space for your devices work; sharing with a personal account doesn't. **Not known yet:** two people in one organisation, and what a colleague without administrator rights sees, before and after an administrator approves Flint. The approval link covers your own lists only, not spaces.

## 3. Open items to raise with Davit

- **Starting again after Stop syncing is a first meeting:** a task whose title was changed on this PC while stopped comes back twice (the old and the new one), as after Disconnect since 1.5.0; nothing is lost. Now that stopping is a button of its own it may happen more. Keeping the merge bases while stopped would avoid it, but a list deleted while stopped must then not be deleted in Drive on the restart: to decide with Davit.

- **A task moved on one PC and edited on the other, the mover's sync cut off:** it can be there twice afterwards, the old and the edited one (nothing is lost). Uploading the list that gets the task first would avoid most of it, but then Drive has the task in two lists for a moment, which the merge keeps apart on purpose (a list copied in Explorer, D-23).
- **Your own lists through OneDrive:** personal sync is Google Drive only (Davit expected it with Microsoft, 24 Dec 2026). D-190 notes that OneDrive's App Folder would fit; it needs a `Drive` for Graph (`packages/core/src/sync/drive.ts`). To decide.
- **Versions of a file in Drive's trash:** the fix of 24 Dec 2026 reads them to bring back an edit that a write had replaced (04 §7). Google doesn't document whether that works; when Drive refuses, Flint goes on without them. To check once on a real account: write a list twice, trash the file in Drive, then ask `revisions.list` and `revisions.get?alt=media`.
- **A task moved and edited in the same moment, its write replaced and the list deleted:** the edit can still be lost (`docs/06` §0). A fix has to merge the replaced version together with the list the task went to.
- **A delete undone while another PC syncs** can still win: the list is in Trash on every PC (in 1.9.1 too; once in thousands of random runs; nothing is lost).
- **A list deleted, Flint closed during that sync, the list restored, and a task moved from it by hand** to the list where another PC just moved and edited that task: this PC's older copy wins (its last synced text went with the list; once in about 9,000 random runs, seed 1974946423).
- **After a round in a space that failed half-way,** once in thousands of random runs: a line is there twice, or an indented line stands under its neighbour (nothing lost; `space-sync.test.ts`, `FLINT_FUZZ_RUNS=10000`, seeds -1569941568 and 4711). The cut-off random tests use one seed on every push (`packages/core/test/same-runs.ts`); `npm run fuzz` tries new ones.


- **The note merge's older weakness** (`docs/06` §0): beside repeated or blank lines, the second PC merging the first one's upload can show a line twice (never a loss; in personal sync too). A fix would make the merge notice that the other copy already holds this side's change. Davit wanted to discuss before anything is built.
- **Conflicts when two people type into one line at the same moment** are accepted for now (Davit, 21 Dec 2026): tune once real use shows how often.
- **Performance:** switching to a 1,000-task list measures 258–335 ms p95 locally against the 200 ms hard limit (`performance.spec.ts:338`); on CI the check is advisory and has measured 196–374 ms for months. For the next performance pass (Davit: features first).
- **Flaky tests** (`docs/06` §0): `onboarding.spec.ts:101` (the pin's pop, line 201) has now failed four times on CI and is first in the next flaky batch; `smoke.spec.ts:3542` once.
- **No audit exceptions are left** (tar and plist, D-30, 31 Dec 2026). To raise in `package.json` `overrides` once 7 days old: `minimatch` to 11.0.25 (from 2 Jan 2027), `tar` to 8.2.2 (from 3 Jan). Drop the `tar` and `node-gyp` overrides when electron-builder 27 is stable and used.
- **S4, the phone**, stays paused (D-190 Q16).

## 4. Where spaces live in the code

- Core (`packages/core/src/spaces/`): `space-sync.ts` (a space's round), `space-merge.ts` (the whole-space merge), `write-safely.ts` (Drive's write gap), `mine-round.ts` / `mine-file.ts` (each person's pins), `files-round.ts` / `files-archive.ts` (attachments), `space-removed.ts` (lists taken out), `space-people.ts`, `space-items.ts`, `space-groups.ts`, `space-compat.ts`, `store.ts` + `fake-store.ts` (the provider interface and the test fake).
- The note merge: `packages/core/src/sync/text-merge.ts` (option B is `bothInserted`).
- App (`apps/desktop/src/main/spaces/`): `hub.ts` (making, joining, inviting, leaving), `service.ts` (rounds, timers, quick rounds), `local-space.ts` (the space's folder as the round sees it), `space-data.ts` (app-data state per space), `google-store.ts`, `accounts.ts`; `apps/desktop/src/main/sync/change-feed.ts`; the agents' permission per space in `apps/desktop/src/main/agents/` (`spaces.ts`, `api.ts`).
- Window: `apps/desktop/src/renderer/main-window/SpaceShare.tsx` (dialogs, card, notices), `Spaces.tsx`, `Settings.tsx` (Spaces, Accounts).
- Tests: core's `*.test.ts` beside each file (several fuzzed: run with `FLINT_FUZZ_RUNS=10000` as CI does), `apps/desktop/src/main/spaces/*.test.ts`, end to end `apps/desktop/e2e/spaces.spec.ts` and `sync.spec.ts` on the fake Drive (test hooks in `apps/desktop/src/main/shell.ts`: `seedSpace`, `spacesNow`, `endSpace`, `unshareList`, `editList`).

## 5. Working notes

- Tools run through `node` (no `npx`; npm isn't in `node_modules`): `node node_modules/vitest/vitest.mjs run --project unit <paths>`, `node node_modules/typescript/bin/tsc -p apps/desktop/tsconfig.json`, `node node_modules/eslint/bin/eslint.js <files>`, `node node_modules/prettier/bin/prettier.cjs --check <files>`; end to end from `apps/desktop`: build with `node ../../node_modules/electron-vite/bin/electron-vite.js build`, then `node ../../node_modules/@playwright/test/cli.js test e2e/<spec>`. Timing tests (`*.timing.test.ts`) run alone (`--project timing --no-file-parallelism`).
- The shell prints an fnm error on every command; it is noise. Chain commands with `;`.
- One local end-to-end run at a time; full runs are CI's (sharded). Push work to `next` after the local checks; wait for a push's CI run before the next push.
- Risky changes (data, the file format, security) get a review round by a separate agent given the code, not conclusions; every finding gets a test that fails before the fix.
- Previews: installers go to `apps/desktop/dist-installer/`; a preview built without a bump is renamed (`Flint-Setup-<version>-spaces-preview-N.exe`) after moving the release's files aside and back (`_release-<version>/` holds them meanwhile).
