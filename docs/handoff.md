# Handoff: where Flint stands and what comes next (22 Dec 2026)

For the next working session (Claude or Davit). Read `CLAUDE.md` and `docs/README.md` first; this page only says where things stand and what to do next. The spec is `docs/` as always; the decisions are in `docs/07-decision-log.md` (spaces: D-189 and D-190, sync: D-161).

## 1. 1.9.1: waiting for Davit's test on two PCs

1.9.1 is a data-safety release (writes at the same moment, personal sync and spaces): `docs/release-notes.md`, D-190 Q9, 04 §7 and §9. **The release commit is `7deb361`** (branch `release-1.9.1`): `08d98de`, which CI passed, plus what Davit's test found (23 Dec 2026): an account connected or signed in again while Flint runs was unknown to spaces and the change feed until a restart (`SyncService`'s `onAccount`), and the first Google account couldn't be added in Settings → Accounts or New space (the network guard). None of S5 is in it. CI runs on it through a pull request (`ci.yml` runs on `next` and pull requests only); the branch is merged into `next`. Davit tests on one laptop with two copies (`apps/desktop/dist-installer/try-on-one-laptop`, git-ignored).

When Davit says it is good (and CI is green on `7deb361`):

1. With his OK, fast-forward `main` to exactly that commit: `git push origin 7deb361:refs/heads/main` (check `git merge-base --is-ancestor origin/main 7deb361`); the pull request then closes as merged.
2. **Davit** tags it: `git tag -a v1.9.1 7deb361 -m "Flint 1.9.1"`, then `git push origin v1.9.1`.
3. Check the release run and `gh release view v1.9.1`; update `docs/06`'s **State** line.

If he finds a problem: fix it on `next`, and since S5 is there too, it goes onto `release-1.9.1` alone, as this one did.

A release run's own audit can stop on an advisory published since CI passed (it did for 1.9.0): read it, see who uses the package (`npm ls`), fix by `overrides` when a version at least 7 days old fits, else ask Davit about a time-limited exception (D-30). A fresh worktree needs `npm ci`, `npm run install-electron` (in `apps/desktop`) and a copy of `apps/desktop/.env.local` before it can build.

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

1. **The try on real OneDrive with Davit's two Microsoft accounts:** make a space, invite, join, change on both sides, remove, leave; also the three hands-on points in `docs/06` §8 (S5).
2. **The change feed is built (23 Dec 2026, on fakes; `sync/onedrive-feed.ts`),** to be seen in the same try: others' changes in a few seconds, on both sides (watch the log for `change feed`).
3. **Not known yet:** whether a work account can open a shared space with `Files.ReadWrite` alone once its administrator has approved Flint (Microsoft lists that as enough for personal accounts); the approval screen says the invite works after it.

## 3. Open items to raise with Davit

- **Electron deprecates `safeStorage`'s synchronous calls** (`encryptString`, `decryptString`, `isEncryptionAvailable`; a warning in the terminal): move to the asynchronous ones before the Electron version that removes them.

- **Note merging, from Davit’s test on two copies (23 Dec 2026), to decide:** (1) lines both sides added at one place are put in alphabetical order (`bothInserted`, so every device agrees), which reads as lines reordered; (2) one line in common in what both added turns the whole of it into a callout; (3) a line added right under one the other side is editing is a callout, though they are different lines. Proposed: what is already in Drive first, then what comes after it (the sort only for writes made side by side); shared lines matched one by one; (3) combined. Risky (the merge): tests first, fuzz, a review round.
- **Disconnect and Google (23 Dec 2026), to decide:** since `onAccount` (`7deb361`) the revoke request is blocked when no other Google account is connected (`blocked network request` in the log). Reports say revoking one token ends the user’s sign-in on every PC with Flint (not in Google’s own documentation as far as found), so forgetting the sign-in on this PC only may be the better behaviour; 02 and the privacy page say it revokes.


- **The note merge's older weakness** (`docs/06` §0): beside repeated or blank lines, the second PC merging the first one's upload can show a line twice (never a loss; in personal sync too). A fix would make the merge notice that the other copy already holds this side's change. Davit wanted to discuss before anything is built.
- **Conflicts when two people type into one line at the same moment** are accepted for now (Davit, 21 Dec 2026): tune once real use shows how often.
- **Performance:** switching to a 1,000-task list measures 258–335 ms p95 locally against the 200 ms hard limit (`performance.spec.ts:338`); on CI the check is advisory and has measured 196–374 ms for months. For the next performance pass (Davit: features first).
- **Flaky tests** (`docs/06` §0): `onboarding.spec.ts:101` (the pin's pop, line 201) has now failed four times on CI and is first in the next flaky batch; `smoke.spec.ts:3542` once.
- **Audit exceptions expire on 31 Jan 2027** (tar and plist): before then, check whether electron-builder (and expo) moved to tar 8 and plist 5, and drop the exceptions.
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
