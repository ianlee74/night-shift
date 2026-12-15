# 0272: Release update notification (#272)

**What was built.** Built on the #66 updater (title-bar **Update Now**, 6-hour checks, **Update automatically**). `startUpdater` (`src/main/updater.ts`) makes its first check at 5 s, not 30 s, and tries again every 30 s while the engine can't say whether updates are on. `UpdateController.check()` (`src/main/update-state.ts`) returns a `CheckResult` (`src/shared/update.ts`): up-to-date, available, error or unavailable. The result comes from the updater events fired during the check. Overlapping checks share one feed call, and nothing is checked while a download or install is under way. `ns:update` gains a `check` op (preload, `env.d.ts`). **Settings → App → Starting and updates** shows the version, a **Check for updates** button and a result line. Main remembers `{pending, declined}` in `update.json` (`files.update`) and drops versions that aren't newer at startup. If a version was still pending at startup, the first update found this run shows a native **Update Night Shift?** prompt (**Update now** / **Later**). It lists running steps, so one dialog acts as the confirm, and after a `--hidden` sign-in start it waits until the window is restored. `install()` was split into the confirm and `installConfirmed()`, which the prompt shares. Docs: USER-GUIDE (title bar, Settings), SPEC, RELEASING step 4. Tests: 14 new cases in `test/update-state.test.ts`.

**Decisions taken** (the owner left the intent's open questions unanswered, so these are the assumed defaults):
- "A few seconds" means 5 s. The 6-hour check and the 5-minute idle install are unchanged.
- With **Update automatically** on, a downloaded update still installs silently on quit (`autoInstallOnAppQuit` stays `true`). The startup prompt only covers updates that weren't installed.
- With auto-update off, the found version (not a download) is remembered and asked about at the next startup.
- **Later** is once per version: it stores `declined`, and only a newer version asks again. **Update Now** stays in the title bar, and with auto on the background download and idle install carry on.
- `enabled()` returns `null` when the host call fails. A check is then skipped with "The engine isn't ready yet.", and `tryInstall` treats it as off, so a dead host can't start a download the user turned off (before this, a failed call counted as on).
- "Newer" uses `compareVersions` and is false for non-plain versions, so `-dev` builds and prerelease tags never prompt. `update-not-available` drops `pending` (the release was withdrawn).
- A manual check's error goes only to Settings, never to `UpdateState` or the title bar.
- A prompt answer that arrives after an install has started is ignored.

**Alternatives turned down:**
- Prompting on every startup after **Later**: too nagging. It is once per version instead.
- Prompting on the next start even when auto-update installed on quit: it would change current, documented behaviour. The owner can overrule this on the PR by setting `autoInstallOnAppQuit` from the toggle.
- Storing pending/declined as host settings or adding an `ns` command: they aren't user settings, so they live in main.
- Taking the check result from `checkForUpdates()`'s return value: events are more reliable. A check that fires no event returns `unavailable` and never hangs.
- Release notes in the prompt, or any change to the title-bar button: out of scope.

**Notes:** `npm run typecheck` and `npm test` passed (1541 passed, 6 skipped). The dev-mode and installed-app checks against the test feed (plan steps 5, 6 and 8) weren't run, because the build session couldn't run the app. The dialog, the window wait and the file I/O are Electron-only. They are covered only by those manual checks.
