# 0283: Back up configuration before every update (#283)

**What was built.** Before the installed app installs an update, main copies `night-shift.db` to `<home>/update-backups/night-shift-v<version>-<YYYYMMDD>-<HHMMSS>.db` (running version, UTC; `-2`, `-3` on a same-second clash) and keeps the 10 newest. New `src/main/update-backup.ts` (plain Node, no `electron`): `backupFileName`, `parseBackupName`, `pruneUpdateBackups`, `writeUpdateBackup`, `UPDATE_BACKUPS_KEPT = 10`. The copy opens its own `DatabaseSync` with `busy_timeout` 5000, runs `VACUUM INTO` a `.tmp` file, then renames it. `files.updateBackups` in `src/shared/home.ts`. `UpdateController` gets a `backup()` dependency, a `backedUp` flag and `takeBackup()` (logs `update backup saved`/`failed`, never throws); `start()` backs up before `beforeInstall`/`quitAndInstall` (Update Now, startup prompt, idle `tryInstall`), and a new `beforeQuit()` backs up in `ready` or `error` with `downloaded`, called first in `index.ts`'s `before-quit` so it runs before electron-updater's install on `quit`. Docs: USER-GUIDE "Backups before an update" with manual restore steps, Settings → App sentence; SPEC updater paragraph and home file list. Tests: `test/update-backup.test.ts`, new cases in `test/update-state.test.ts`.

**Decisions taken** (the intent's open questions went unanswered, so these are assumed defaults for review):
- Back up only `night-shift.db`: every project, pipeline, connection, preset and setting is in it. `VACUUM INTO` gives one consistent, compacted snapshot while the host keeps its WAL connection open.
- `.tmp` then rename, so a half-written copy never looks like a backup; prune only after a successful copy, so repeated failures never delete good backups.
- Order by the stamp in the name (then suffix), not mtime, so copied folders keep their order; files that don't match the pattern are never counted or deleted (stray `night-shift-v*.db.tmp` are).
- A failed backup is logged and the update still installs; `backedUp` stays false so a later attempt retries, and one successful backup covers Update Now plus the quit it causes.
- Synchronous on main, so nothing slips between backup and installer; a short freeze just before quitting is acceptable.
- Separate `update-backups/` folder, because `backups/` holds per-project Git worktrees named by project id. Keep count is a constant, not a setting.

**Alternatives turned down:**
- Including `secrets.json`: encrypted for this Windows user and untouched by updates. `modules/`, logs, transcripts, workspaces and other home files are rebuilt or not configuration.
- Blocking the update on a failed backup; a restore button, Settings page or `ns` command (restore is documented manual steps).
- Turning off install on quit instead of backing up in `before-quit`; copying in the host with an async `start()` (the follow-up if the freeze matters).
- Backups for headless/dev builds or installs outside the app (manual setup, `winget`, `/S`): none of them go through the updater.

**Notes:** The build step couldn't run `npm ci`, `npm run typecheck` or `npm test` (npm/npx were denied), so nothing is verified by typecheck or tests yet. Plan step 5, the packaged-app check that `node:sqlite` loads in Electron main, was not done. The line added to `src/main/updater.ts`'s doc comment landed mid-sentence ("Development … builds never update").
