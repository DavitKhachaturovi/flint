# Handoff: where Flint stands and what comes next (22 Dec 2026)

For the next working session (Claude or Davit). Read `CLAUDE.md` and `docs/README.md` first; this page only says where things stand and what to do next. The spec is `docs/` as always; the decisions are in `docs/07-decision-log.md` (spaces: D-189 and D-190, sync: D-161).

## 1. The 1.9.0 release: done (22 Dec 2026)

**Released:** `main` at `7d505bc`, tag `v1.9.0` on it, the release run passed and GitHub Releases has the installer. What follows is kept as the record of how it went and what to do if a release run's audit stops again.

1.9.0 is **spaces with Google**: spaces On this PC, Your devices and With people, sharing through Google Drive, joining by invite link, Space settings (Remove, Leave, agents' permission), moving a list out of a shared space, sync within seconds (Drive's change feed, also for personal sync), and the note merge's option B. Release notes: `docs/release-notes.md`; What's new: `docs/whats-new.md`.

What happened:

1. The version was bumped (`7ae0313`), a Vite security fix made `5bcafa4` the release commit, CI passed, `main` was fast-forwarded to it, and Davit tagged `v1.9.0` on it.
2. The release run (`release.yml`) stopped at its own `npm audit`: a **high advisory in `plist`** (GHSA-rwwr-mcmf-whxp) was published hours after CI had passed. **Nothing was published.**
3. Davit chose a **time-limited exception** (build tooling only, like tar): `scripts/audit.mjs` excuses it until 31 Jan 2027 (D-30). That commit is on `next` together with this page.

To finish:

1. Wait for CI on `next`'s newest commit (the plist exception) to pass: `gh run list --branch next --workflow CI --limit 1`.
2. With Davit's OK, fast-forward `main` to it: `git push origin <commit>:refs/heads/main` (only a fast-forward; check with `git merge-base --is-ancestor origin/main <commit>`).
3. **Davit** moves the tag (tags are his, never pushed by Claude):
   ```
   git tag -d v1.9.0
   git push origin :refs/tags/v1.9.0
   git tag -a v1.9.0 <commit> -m "Flint 1.9.0"
   git push origin v1.9.0
   ```
4. Check the release run passed and the release exists: `gh run list --workflow release.yml --limit 1`, `gh release view v1.9.0` (assets: `Flint-Setup-1.9.0.exe`, its `.blockmap`, `latest.yml`).
5. Update `docs/06`'s **State** line: 1.9.0 released (date, commit).
6. The local installer for Davit is built with `npm run dist`'s four steps (npm isn't in `node_modules`; run from `apps/desktop`): `node ../cli/scripts/build-sea.mjs`, `node ../../node_modules/electron-vite/bin/electron-vite.js build`, `node ../../node_modules/electron-builder/cli.js --win nsis --x64 --publish never`, `node scripts/check-fuses.mjs`. If the release commit changes again, rebuild `dist-installer/Flint-Setup-1.9.0.exe` from it.

New advisories can appear between CI and the tag (twice this release). If the release run's audit fails again: read the advisory, check who uses the package (`npm ls <package>`), fix it by `overrides` when a fixed version at least 7 days old fits, otherwise ask Davit about a time-limited exception (D-30).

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

## 3. Open items to raise with Davit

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
