# Plan for #272: Release update notification

Build in this order. After each step run `npm run typecheck`. Run `npm test` after steps 2, 6 and 7.

1. **Types and the file path.**
   - `src/shared/update.ts`: add `CheckResult`.
   - `src/shared/home.ts`: add `update: (home) => path.join(home, "update.json")` next to
     `windowState`.
   - Check: typecheck passes.

2. **Controller: check results.** `src/main/update-state.ts`
   - Listen to `update-not-available`. `check(o?)` returns `Promise<CheckResult>`, dedupes an
     in-flight check, returns `available` in the busy phases, and takes its result from the events
     fired during the check (`unavailable` when none fire). `enabled()` may return `null`: skip and
     return the "engine isn't ready" error.
   - Keep background errors log-only.
   - `test/update-state.test.ts`: tests 1–6 from `spec.md`; update `setup()` (`current`, `memory`,
     `ask`, `update-not-available`).
   - Check: `npx vitest run test/update-state.test.ts`.

3. **Controller: remembered versions and the startup prompt.** `src/main/update-state.ts`
   - Deps `current`, `memory`, `ask`. On construction, drop the stale `pending` and `declined` and set
     `promptDue`. Write `pending` on `update-available` and drop it on `update-not-available`.
     A safe `newer(a, b)` wraps `compareVersions` from `src/shared/release.ts`.
   - Split `install()` into the confirm and a private `installConfirmed()`. Run the prompt on the
     first qualifying `update-available`: **Update now** → `installConfirmed()`, **Later** →
     `declined`. Ignore an answer that comes after `installing`.
   - Tests 7–14.
   - Check: `npx vitest run test/update-state.test.ts`; the existing tests pass unchanged except
     for `setup()`.

4. **Updater timers.** `src/main/updater.ts`
   - First check at 5 s; if it returns the "engine isn't ready" error, retry after 30 s.
     `autoInstallOnAppQuit` stays `true`. Rewrite the top comment: 5 s first check, manual
     check, remembered version and startup prompt.
   - Check: typecheck.

5. **Main wiring.** `src/main/index.ts`
   - `ns:update` handles `check` (same sender check). Pass `current: app.getVersion()`, `memory`
     (read and write `files.update(home)`, with errors ignored like `window-state`), and `ask`
     (the dialog from `design.md`: when the window is minimized or not visible, as after a `--hidden`
     sign-in start, it waits for `restore`/`show`; it is parented to `win`, and lists running steps
     with `runningList`). `enabled` returns `null` when the host call fails, and `tryInstall`
     treats `null` as off.
   - Headless still returns before `startUpdater`.
   - Check: typecheck. Run `npm run dev` and confirm `ns:update` `check` returns `unavailable`
     (development build).

6. **Preload, renderer type, Settings.**
   - `src/preload/index.ts`: the `op` union gets `"check"`, and the doc comment is updated.
   - `src/renderer/env.d.ts`: `update?(op: "state" | "install" | "check")`, typed so `check` gives
     `CheckResult`. An overload or a union return the caller narrows both work.
   - `src/renderer/pages/Settings.tsx`: pass `status` into `Running()`. Add the version line, the
     **Check for updates** button and the result line, per `design.md`.
   - Check: typecheck. In `npm run dev`, Settings → App shows the version, and the button shows
     **Checking…** and then the development-build message.

7. **Docs.**
   - `docs/USER-GUIDE.md`: the title bar paragraph (about line 177) and Settings → Starting and
     updates (about line 2796), using the text in `design.md`.
   - `docs/SPEC.md`: `update.json` in the home folder's file list (about line 931); the `ns:update` ops (about line 818: `state` / `install` / `check`) and the
     updater paragraph (about line 1037: 5 s first check, the `check` result, `update.json`
     pending/declined, the startup prompt, silent install on quit only when a download finished).
   - `docs/RELEASING.md` step 4 (about line 215): also press **Check for updates**, and quit and
     restart to see the startup prompt.
   - Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`, then the full
     `npm run typecheck` and `npm test`.

8. **Manual check in the installed app** (test feed, `docs/RELEASING.md`). Up to date →
   available; quitting with **Update automatically** off → the prompt on the next startup within
   seconds; **Later** doesn't come back for that version; **Update now** installs and relaunches.
   Sign-in start (`--hidden`) shows the prompt only when the window is restored.
