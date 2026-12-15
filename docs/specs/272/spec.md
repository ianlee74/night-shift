---
issue: 272
type: Feature
risk: medium
files_touched:
  - src/shared/update.ts
  - src/main/update-state.ts
  - src/main/updater.ts
  - src/main/index.ts
  - src/shared/home.ts
  - src/preload/index.ts
  - src/renderer/env.d.ts
  - src/renderer/pages/Settings.tsx
  - test/update-state.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
  - docs/RELEASING.md
---

# Spec for #272: Release update notification

## Goal

Make app updates easy to notice and act on. The installed app checks for a release 5 s after it
starts, not 30 s. **Settings → App → Starting and updates** gets a **Check for updates** button
that reports the result. If Night Shift quit while a newer version was waiting, the next startup
asks **Update now** or **Later**. The title bar's **Update Now** (issue #66) stays as it is.

The answers to the intent's open questions are assumed defaults; see `intent.md`.

## Scope

- First background check at 5 s after startup (was 30 s). The 6-hour check and the 5-minute idle
  install don't change.
- A manual check (`ns:update` op `check`) that returns a result: up to date, available, error, or
  unavailable (no updater).
- A **Check for updates** button and the current version in Settings → App → Starting and updates.
- Remembering a found version across restarts (main-side file `update.json` in the Night Shift home
  folder), and a startup prompt when the remembered version is newer than the running one.
- **Later** remembers the declined version: no prompt again until a newer version is found.
- Docs: `docs/USER-GUIDE.md`, `docs/SPEC.md` (including `update.json` in the home folder's file
  list, about line 931), `docs/RELEASING.md` (test-feed check), and the comment
  at the top of `src/main/updater.ts`.

## Non-goals

- No change to how updates download or install (`electron-updater`, the GitHub feed,
  `quitAndInstall(true, true)`).
- No change to `autoInstallOnAppQuit` (stays `true`). With **Update automatically** on, a
  downloaded update still installs silently on quit; with it off nothing downloads until the user
  chooses, so there's nothing to install on quit.
- No updater in development builds (`app.isPackaged` false) or in headless mode. Unchanged.
- No new `ns` command or host command. The pending/declined versions aren't settings the user
  edits; they live in main.
- No change to the title bar button's look, label or placement (it is already left of the
  Assistant toggle and window buttons).
- No release notes or changelog in the prompt.

## Behaviour

### Types (`src/shared/update.ts`)

Add:

```ts
/** The result of a check started from Settings. */
export type CheckResult =
  | { result: "up-to-date"; current: string }
  | { result: "available"; version: string }
  | { result: "error"; message: string }
  | { result: "unavailable" }; // development build, headless, or no updater
```

`UpdateState` doesn't change. A manual check's result goes back to the caller only, so the title
bar never shows a check error.

### Remembered versions

A small JSON file, `update.json` in the Night Shift home folder (path from `files.update(home)` in
`src/shared/home.ts`, next to `window-state.json`): `{ "pending"?: string, "declined"?: string }`.
Read and written by main only, with the same "never fail over this" handling as the window-state
file (a missing or broken file reads as `{}`; a failed write is ignored).

The controller gets it through new injected deps, so tests need no file or Electron:

```ts
interface UpdateDeps {
  // ...existing
  /** The running app's version (app.getVersion()). */
  current: string;
  /** The versions remembered across restarts. */
  memory: { get(): UpdateMemory; set(m: UpdateMemory): void };
  /** The startup prompt: true for Update now. `running` is listed in it when not empty. */
  ask(version: string, running: RunningStep[]): Promise<boolean>;
}
type UpdateMemory = { pending?: string; declined?: string };
```

`enabled()` changes to `Promise<boolean | null>`: `null` when the `update.settings` call fails (the
host is down or not answering). Today a failed call counts as on, which could start a download with
**Update automatically** off. `check()` skips on `null` (below) and `tryInstall()` treats `null` as
off.

"Newer" means `compareVersions(a, b) > 0` from `src/shared/release.ts`, and **false** when either
version isn't a plain `X.Y.Z` (it throws on those: catch it). So a `-dev` build never prompts.

- **On construction (startup):** read the memory. If `pending` is set and not newer than
  `current`, drop it (the update installed, for example on quit). If `declined` is not newer than
  `current`, drop it. Write back only if something changed. Then `promptDue = pending is set`
  (it is newer than `current`).
- **On `update-available` (version V):** as today, plus: if `V !== memory.pending`, set
  `pending = V`. This happens whether **Update automatically** is on or off.
- **On `update-not-available`:** drop `pending` (the release was withdrawn or already installed).
  `declined` stays.

### Startup prompt

On the first `update-available` of this run (version V), the prompt shows if all of these hold:

- `promptDue` was true at startup (the app quit last time with an update it hadn't installed);
- V is newer than `declined` (or nothing is declined);
- the prompt hasn't shown this run;
- the phase is `available` or `downloading` without `installAfter` (not already installing).

The controller then reads `running()` and calls `ask(V, running)`. The prompt is a single dialog
(see `design.md`). It lists running steps when resumed steps are already running, so **Update now**
counts as the confirm and no second dialog follows.

- **Update now:** the same path as the title bar's **Update Now** after its confirm. It sets
  `downloading` with `installAfter: true` (keeping the percent if a background download already
  started), downloads, then `quitAndInstall`. If the download already finished (`ready`), it
  installs right away. To share this, split `install()` into the confirm and a private
  `installConfirmed()`.
- **Later:** set `declined = V`. The title bar still shows **Update Now** for V. No prompt for V
  again; a newer version found in this run or a later one sets a new `pending`, and the next startup
  asks about it.
- If the prompt's answer arrives after the phase moved on (for example the user pressed **Update
  Now** in the title bar meanwhile, so it's `installing`), the answer is ignored.

Main's `ask` waits until the window is visible and not minimized before it opens the dialog. At
sign-in, `--hidden` shows the window inactive and minimizes it (`ready-to-show` in
`src/main/index.ts`), so the prompt waits for the window's first `restore` (or `show`/`focus` while
not minimized), not over the desktop. If the window is already up, it opens at once, parented to the
window.

### Checks

`check(o?: { manual?: boolean }): Promise<CheckResult>`:

1. Phase `downloading`, `ready`, `installing`, or `error` with `downloaded`: don't call the feed;
   return `{ result: "available", version }`.
2. A check already in flight (background or manual): return the same promise. Never two
   `checkForUpdates()` at once.
3. `enabled()` returns `null`: background, log `update check skipped: the engine isn't ready` and
   return `{ result: "error", message: "The engine isn't ready yet." }` (not published); manual,
   the same result, which Settings shows.
4. Otherwise set `autoDownload` from `enabled()` and call `checkForUpdates()`. The result comes from
   the events fired during this check, not from the promise's return value:
   - `update-available` → `{ result: "available", version }` (after the existing `onAvailable`);
   - `update-not-available` → `{ result: "up-to-date", current }`;
   - `error` → `{ result: "error", message }` (first line, as today). A background error is still
     only logged and never reaches `UpdateState` or the title bar.
   - The promise settles with none of these (electron-updater returned `null`: updater inactive)
     → `{ result: "unavailable" }`. A rejection with no `error` event → `{ result: "error" }` with
     its message.

`startUpdater` (`src/main/updater.ts`): first check at `setTimeout(check, 5_000)`. If that check
returns the "engine isn't ready" error, try again 30 s later (once per skipped attempt, until a
check runs). The 6-hour check and 5-minute `tryInstall` timers stay. A development build still
returns `null` before any of this.

### Wiring

- `src/main/index.ts`: `ns:update` accepts `check`. It returns `updates?.check({ manual: true }) ??
  { result: "unavailable" }`, with the same sender check as `state` and `install`. New deps:
  `current: app.getVersion()`, `memory` (`update.json`), `ask` (the dialog in `design.md`, waiting
  for the window to be shown). `enabled` returns `null` when the `update.settings` call fails.
- `src/preload/index.ts` and `src/renderer/env.d.ts`: `update(op: "state" | "install" | "check")`.
  `check` resolves to `CheckResult`. `ns.update` stays optional in the renderer type.
- `src/renderer/pages/Settings.tsx`, `Running()`: the button, the version and the result line (see
  `design.md`). The version comes from the `status` prop (`AppStatus.version`), passed down from
  `Settings`. With no `ns.update` (no desktop bridge), the click shows the "unavailable" text.

### Unchanged

- The title bar **Update Now**: shown while an update is available, downloads if needed
  (**Updating… n%**), confirms when steps run, installs and restarts, tooltip on failure.
- **Update automatically** and its `update.settings` / `update.set` host commands.
- Headless mode: `startUpdater` is never called; `ns:update` returns `none` / `unavailable`.

## Edge cases

- **Auto on, update downloaded, user quits:** it installs on quit as today. Next startup runs V,
  `pending` (V) isn't newer than current, so it's dropped and there's no prompt.
- **Auto on, user quits mid-download:** next startup, `pending` is newer, the 5 s check finds V and
  starts the background download, and the prompt shows. **Update now** turns that download into
  install-after.
- **Auto off, user quits with Update Now showing:** next startup prompts once the 5 s check
  confirms V (or a newer version) still exists.
- **The release was withdrawn:** the check gets `update-not-available`. `pending` is dropped and
  there's no prompt.
- **No network at startup:** the check errors and there's no prompt this run. `pending` is kept;
  the prompt can show on the 6-hour check or at the next startup.
- **Later with Update automatically on:** the background download carries on. As today, the
  update then installs once nothing is running (the 5-minute idle install) or on quit. **Later**
  only stops the prompt.
- **Declined V, then V+1 is published:** `declined = V`, the check finds V+1, and the next startup
  prompts for V+1 (or this run already shows **Update Now** for it).
- **The user installed by hand** (a winget or manual installer of the same or a newer version):
  current ≥ `pending`, so it's dropped. No prompt.
- **Steps running at startup:** a single prompt lists them; **Update now** stops them and they
  resume after the restart, as with the title bar.
- **Started at sign-in minimized:** no dialog until the user restores the window. The title bar shows
  **Update Now** in the meantime.
- **Manual check during a background check:** both get the same result.
- **Manual check while downloading or ready:** returns "available" right away; no feed call.
- **Development build / no bridge:** the button reports **Updates work only in the installed app.**
- **A broken `update.json`:** reads as `{}`. No prompt this time; the next found version is
  remembered.
- **A non-plain version** (a `-dev` build, or a prerelease tag on the feed): never "newer", so
  never prompts and `pending` is dropped at startup.

## Tests that prove it

Unit tests in `test/update-state.test.ts` (extend `setup()` with `current`, an in-memory `memory`,
an `ask` mock, and `update-not-available`):

1. `check()` returns `up-to-date` when the feed fires `update-not-available`.
2. `check()` returns `available` with the version on `update-available`, and `error` with the
   message on `error`. Neither the error nor a background error is published to `UpdateState`.
3. `check()` returns `unavailable` when `checkForUpdates` resolves with no event.
4. `check()` in `downloading` / `ready` returns `available` without calling the feed (the existing
   "skips checks" test keeps passing).
5. Two overlapping `check()` calls make one `checkForUpdates()` call and get the same result.
6. `enabled()` returning `null`: no feed call, the "isn't ready" error, and `autoDownload` untouched.
7. `update-available` writes `pending` (auto on and auto off). `update-not-available` drops it.
8. Startup: a `pending` that isn't newer than `current`, and a `declined` that isn't newer, are
   dropped. A non-plain version is treated as not newer.
9. Prompt: `pending` newer at startup → the first `update-available` calls `ask` once with the
   version and the running steps; a second `update-available` doesn't ask again.
10. No prompt when `pending` was empty at startup, or when the found version isn't newer than
    `declined`.
11. Prompt **Update now** with auto off: downloads with `installAfter`, then `quitAndInstall` on
    `update-downloaded`. `confirm` isn't called even with running steps.
12. Prompt **Update now** while a background download runs (auto on): it becomes `installAfter`
    with the percent kept, and installs when the download finishes.
13. Prompt **Later** sets `declined`; the state stays `available` (the title bar keeps
    **Update Now**).
14. An answer that arrives after `installing` started does nothing.

`test/user-guide.test.ts` and `test/doc-links.test.ts` must keep passing. Run `npm run typecheck`
and `npm test`.

Manual, in the installed app with the test feed (`docs/RELEASING.md`): **Check for updates** shows
up to date, then available after publishing a newer test version. Quit with **Update automatically**
off, start again and get the prompt within a few seconds; **Later** stops it from coming back;
**Update now** installs and relaunches.

## Risks

- **Silent install on quit stays** when **Update automatically** is on. The issue's wording ("prompt
  on next startup") could be read as wanting the prompt in every case. This spec keeps the
  current, documented behaviour (an assumed default). The owner can overrule it on the PR; switching
  would mean setting `autoInstallOnAppQuit` from the toggle.
- **Host down:** `enabled()` reads a host setting. `callHost` fails only when the host process is
  missing (`startHost()` runs before `startUpdater`), so the risk is small. The `null` path keeps a
  dead host from turning on a download the user switched off, at the cost of a retry timer.
- **Event-based check results:** they rely on electron-updater 6.8.11 firing `update-available`,
  `update-not-available` or `error` during `checkForUpdates()`. A check that fires none falls back
  to `unavailable`, never hangs.
- **Prompt and title bar race:** both lead into the same controller path, which already ignores a
  second install while `installing` or `installAfter`.
- **Untestable in CI:** the dialog, window-shown wait and file I/O are in main and Electron-only.
  The decisions are in `UpdateController` behind deps so they are unit-tested; the rest needs the
  manual test-feed run.
