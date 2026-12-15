# Intent for #272: Release update notification

The intent comment on ianlee74/night-shift#272, as agreed. The owner has not answered the open
questions on the issue, so the answers below are the **assumed defaults** from the assessment. The
owner can overrule them on the pull request.

## Summary

Build on the existing updater. Check for a release a few seconds after startup instead of after
30 s. Add a **Check for updates** button in Settings. When the user quits without pressing
**Update Now**, ask on the next startup whether to update.

## Type and rationale

Feature. Issue #66 (closed) already shipped the title-bar **Update Now** button, background checks
every 6 h, the **Update automatically** toggle, the confirm shown when steps are running, and
install-and-restart. This issue asks for new behaviour on top of that, not a fix.

## Problem or goal

Today:

- `startUpdater` makes its first check 30 s after startup. The issue wants "a few seconds".
- The user can't start a check themselves. Settings only has the **Update automatically** toggle.
- On quit, `autoInstallOnAppQuit = true` installs a downloaded update silently. When auto-update
  is off, nothing is downloaded, so nothing happens and the next startup says nothing.

The goal:

- Check soon after startup, then keep checking periodically.
- Keep showing **Update Now** in the title bar, left of the other icons; pressing it shuts down,
  updates and restarts. This mostly exists already.
- If the app quit while an update was pending, ask on the next startup whether to update now.
- Add a Settings button that checks for an update immediately.

## Affected areas (file paths)

- `src/main/updater.ts`: timers and `autoInstallOnAppQuit`
- `src/main/update-state.ts`: `UpdateController`, `check()`
- `src/main/index.ts`: updater wiring, dialogs, startup
- `src/preload/index.ts`: `ns:update` ops (`state`/`install`)
- `src/renderer/env.d.ts`: the renderer's type for `ns.update` (added by the spec)
- `src/host/desktop.ts`: `update.settings` / `update.set` commands (read only; the spec keeps the
  remembered versions in main instead)
- `src/shared/home.ts`: the path of the remembered-versions file (added by the spec)
- `src/renderer/pages/Settings.tsx`: the "Starting and updates" section
- `src/renderer/TitleBar.tsx`: `UpdateNow` (no change expected)
- `src/shared/update.ts`: `UpdateState`
- `test/update-state.test.ts`
- `docs/USER-GUIDE.md` (title bar section around line 177; Settings, Starting and updates, around
  line 2796), `docs/SPEC.md` (updater paragraph around line 1037) and `docs/RELEASING.md` (test-feed
  check, added by the spec)

## Open questions and the answers used (assumed defaults)

| Question | Answer used |
| --- | --- |
| With auto-update on, should a downloaded update still install silently on quit? | **Yes.** Keep `autoInstallOnAppQuit = true` when **Update automatically** is on. That is current, documented behaviour; the next startup is already on the new version, so there is nothing to ask. If that quit install didn't happen (quit before the download finished, or the installer failed), the startup prompt covers it. |
| With auto-update off, should a pending version be remembered? | **Yes.** Remember the version that was found (not a download) and ask at the next startup. |
| If the user declines the startup prompt, ask every startup or once per version? | **Once per version.** **Later** remembers that version; the prompt comes back only when a newer version is found. The title bar's **Update Now** still shows as today. |
| How exact is "a few seconds"? | **5 s** after startup. |
| Where does the Settings button go? | Next to **Update automatically** in **Settings → App → Starting and updates**, with the current version beside it. |

## Acceptance hints

- The first check runs within a few seconds of startup in the installed app. Development builds
  still never update.
- Settings has a check button that reports the result: up to date, update available, or error.
- A pending update the user didn't install leads to a startup prompt (update now or later).
  Saying yes installs and restarts.
- The existing **Update Now** behaviour and the confirm while steps run still work.
- Headless mode still has no updater.
- `update-state` tests cover the manual check and the pending-update flag. The guide and SPEC are
  updated.
