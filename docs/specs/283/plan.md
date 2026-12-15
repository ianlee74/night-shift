# Plan for #283: Automatically back up configuration and pipelines before every update

1. **Home path.** In `src/shared/home.ts`, add `updateBackups: (home) => path.join(home, "update-backups")`
   to `files`.
   *Check:* `npm run typecheck`.

2. **Backup module.** Create `src/main/update-backup.ts`. Use plain Node only and never import
   `electron`. It holds `UPDATE_BACKUPS_KEPT = 10`, `backupFileName`, `parseBackupName`,
   `pruneUpdateBackups` and `writeUpdateBackup`, as described in `spec.md` › Behaviour
   (`VACUUM INTO` a `.tmp` file, then rename, with `busy_timeout` 5000; a `-n` suffix on a clash;
   prune only after a successful copy, ordered by the name's stamp).
   Write `test/update-backup.test.ts` with the cases in `spec.md` › Tests.
   *Check:* `npx vitest run test/update-backup.test.ts`.

3. **Controller.** In `src/main/update-state.ts`:
   - Add `backup(): string` to `UpdateDeps`.
   - Add a private `backedUp` flag and a private `takeBackup()`, which logs `update backup saved: …`
     or `update backup failed: …` and never throws.
   - In `start()`, after the `installing` early return, call `takeBackup()` when `!backedUp`, then
     do what it does today.
   - Add a public `beforeQuit()`. It backs up only in `ready`, or `error` with `downloaded`.
   - Extend `test/update-state.test.ts`: add `backup` to the fake deps and add the order,
     failure and `beforeQuit` cases from `spec.md` › Tests.
   *Check:* `npx vitest run test/update-state.test.ts`, then `npm run typecheck`. Every existing
   deps object must now have `backup`.

4. **Wiring.** In `src/main/index.ts`:
   - Import `writeUpdateBackup`.
   - Pass `backup: () => writeUpdateBackup(home, app.getVersion())` to `startUpdater`.
   - Make `updates?.beforeQuit()` the first line of `app.on("before-quit")`.
   - Update the doc comment in `src/main/updater.ts` to mention the backup before installing.
   *Check:* `npm run typecheck`. `npm run dev` still starts and quits normally (dev has no
   updater, so `updates` is null).

5. **Packaged check (manual).** Build the installer (`npm run dist` or the project's usual
   packaging script). Install an older build, let it find a newer release, and use Update Now.
   Then confirm the following:
   - `%LOCALAPPDATA%\night-shift\update-backups\night-shift-v<old>-….db` exists and opens in
     SQLite, which proves `node:sqlite` loads in Electron main.
   - The log shows `update backup saved`.
   - Repeat with **Update automatically** on and quit while the update is `ready`: one backup is
     written, then the install runs.
   If no release is available to update to, record that this check wasn't done.

6. **Docs.**
   - `docs/USER-GUIDE.md`: add the "Backups before an update" paragraph and the restore steps
     after the Update Now text, and the Settings → App sentence change (`spec.md` › Docs).
   - `docs/SPEC.md`: update the updater paragraph and add `update-backups/` to the home folder's
     file list.
   *Check:* `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

7. **Full run.** Run `npm run typecheck` and `npm test`, then commit.
