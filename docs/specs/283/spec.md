---
issue: 283
type: Feature
risk: medium
files_touched:
  - src/main/update-backup.ts
  - src/main/update-state.ts
  - src/main/index.ts
  - src/shared/home.ts
  - test/update-backup.test.ts
  - test/update-state.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #283: Automatically back up configuration and pipelines before every update

## Goal

Before the installed app installs an update, it saves a copy of its database (every project,
pipeline, connection, preset and setting) as one file named with the version that is running now,
in `<home>/update-backups/`. Only the 10 newest backups are kept. A user whose update went wrong
can put the old version back: reinstall it and restore the matching backup.

The owner hasn't answered the intent's open questions. The answers assumed here are listed in
`intent.md` and should be confirmed in review.

## Scope

- A new module, `src/main/update-backup.ts`. It uses plain Node only (`node:fs`, `node:path`,
  `node:sqlite`) and never imports `electron`, so tests can run it. It names, writes and prunes
  backups.
- `src/shared/home.ts`: `files.updateBackups(home)` → `<home>/update-backups`.
- `src/main/update-state.ts`: a new `backup()` dependency, called before every install, plus a
  `beforeQuit()` method for install on quit.
- `src/main/index.ts`: supply `backup` and call `updates?.beforeQuit()` in the `before-quit`
  handler.
- Docs: `docs/USER-GUIDE.md` (the Update Now text and Settings → App › Starting and updates) and
  `docs/SPEC.md` (the updater paragraph and the home folder's file list).

## Non-goals

- A restore button, a Settings page or an `ns` command. Restoring is documented manual steps.
- Backing up `secrets.json`, `modules/`, `transcripts/`, `workspaces/`, `logs/`,
  `window-state.json`, `update.json` or `install-token`. Configuration and pipelines are all in
  `night-shift.db`. `secrets.json` is encrypted for this Windows user and updates leave it alone.
  The rest is either rebuilt, downloaded again, or not configuration.
- Updates that don't go through the app: running a newer setup by hand, `winget upgrade`, or a
  silent install (`/S`). The installer runs no backup.
- Headless (`--headless`) and development builds. Neither has an updater.
- Turning `autoInstallOnAppQuit` off. Install on quit keeps working as documented and gets a
  backup too.
- Encryption or compression of backups.

## Behaviour

### Where and what

- Folder: `<home>/update-backups/`, created when it's missing. It is separate from
  `<home>/backups/<projectId>/`, the per-project Git worktrees, so it can't clash with a project
  id.
- One file per backup: `night-shift-v<version>-<YYYYMMDD>-<HHMMSS>.db`, using the running app's
  version (`app.getVersion()`) and the UTC time, e.g. `night-shift-v2.0.10-20261215-232343.db`.
  Any character in the version outside `[0-9A-Za-z.+-]` becomes `_`. If that name already exists
  (two backups in the same second), `-2`, `-3`… is added before `.db`.
- The file is a complete SQLite database made with `VACUUM INTO`. It reads one consistent snapshot
  while the engine (in the host process) keeps its own connection open in WAL mode, so nothing has
  to stop first. Main opens its own `DatabaseSync` on `night-shift.db` (not read-only, so the
  test setup's WAL pragma works), sets `PRAGMA busy_timeout = 5000`, runs
  `VACUUM INTO '<dir>/<name>.tmp'`, closes the connection, then renames `.tmp` to the final name.
  A backup that fails partway therefore never looks like a real one.

### `src/main/update-backup.ts`

- `backupFileName(version: string, now: Date): string`: the name above, without any `-n` suffix.
- `parseBackupName(name: string): { version: string; stamp: string } | null`: matches
  `^night-shift-v(.+)-(\d{8}-\d{6})(?:-(\d+))?\.db$`; anything else is null.
- `pruneUpdateBackups(dir: string, keep = 10): string[]`: lists the files whose names parse,
  sorts them newest first by `stamp`, then the `-n` suffix (higher is newer), then name, and deletes
  everything after the first `keep`. It returns the deleted names. It never touches files whose
  names don't parse, except leftover `night-shift-v*.db.tmp` files, which it deletes. Ordering
  uses the name, not mtime, so copying the folder somewhere keeps the order.
- `writeUpdateBackup(home: string, version: string, now = new Date()): string`: synchronous. It
  throws if `night-shift.db` is missing or the copy fails, and deletes its own `.tmp` file when
  that happens. On success it calls `pruneUpdateBackups` and returns the new file's full path. It
  prunes only after a successful copy, so a run of failures never deletes good backups.
- The keep count is a constant, `UPDATE_BACKUPS_KEPT = 10`. It isn't a setting.

### When a backup is taken (`UpdateController`)

- `UpdateDeps` gets `backup(): string`, which returns the path written. In `index.ts` it is
  `() => writeUpdateBackup(home, app.getVersion())`.
- A private `takeBackup()` calls `d.backup()` in a try/catch. On success it logs
  `update backup saved: <path>` and sets `backedUp = true`. On failure it logs
  `update backup failed: <first line of the error>` and carries on. `backedUp` stays false, so a
  later install attempt in the same run tries again.
- `start(version)` (Update Now, the startup prompt's **Update now**, `tryInstall` while idle, and a
  download started by Update Now): it returns early if the phase is already `installing`, as
  today. Then it calls `takeBackup()` when `!backedUp`, then `d.beforeInstall()`, sets
  `installing`, and calls `quitAndInstall`. Everything stays synchronous, so nothing can slip in
  between the backup and the installer.
- `beforeQuit()`, new and public: when the phase is `ready`, or `error` with `downloaded: true` (a
  downloaded update that electron-updater will install on quit), and `!backedUp`, it calls
  `takeBackup()`. In any other phase it does nothing. That includes `installing`, where `start()`
  already took the backup.
- `index.ts`'s `app.on("before-quit")` calls `updates?.beforeQuit()` first, before it saves the
  window state and posts `shutdown` to the host. electron-updater installs on Electron's `quit`
  event (`ElectronAppAdapter.onQuit` → `app.once("quit")`), which fires after `before-quit`, so
  the backup is on disk before the installer starts.
- So one install writes one backup: Update Now writes it in `start()`, and the quit that
  `quitAndInstall` triggers finds the phase `installing` (and `backedUp` true) and skips. Every
  backup counts toward the 10, including a second one for the same version after a restart.

### Logging

- Lines go through the existing `log` dependency (`[update] …` on the console), like other updater
  messages. No notification or dialog is shown.

## Edge cases

- **No database** (a first run that never got that far): `writeUpdateBackup` throws, the failure is
  logged, and the update goes ahead.
- **Disk full, or the folder isn't writable:** `VACUUM INTO` or the rename throws. The `.tmp` file
  is removed, the failure is logged, the update goes ahead, and nothing is pruned.
- **Engine busy writing:** WAL lets the snapshot read run alongside the writer. A checkpoint that
  holds a lock waits up to `busy_timeout` (5 s); past that it fails, which is logged and doesn't
  block the update.
- **Engine not running** (the host crashed): the file is read directly, so the backup still works.
- **Large database:** `VACUUM INTO` blocks main while it copies (a frozen window for a moment,
  just before the app quits anyway). Ten copies take ten times the database's size on disk.
- **Two installs in one run** (the first failed with `error` and `downloaded: true`, then Update
  Now again): the first backup succeeded, so `backedUp` is true and no second backup is written.
  If the first backup failed, the retry tries again.
- **Windows shutdown or sign-out with an update waiting:** Electron doesn't emit `before-quit` on
  a session end, so no backup is taken. electron-updater's install on quit uses the same quit
  events, so the install is normally skipped too, and the next quit takes the backup.
- **Version with odd characters** (a pre-release like `2.1.0-beta.1`): kept as is; only characters
  outside `[0-9A-Za-z.+-]` are replaced.
- **Files a user put in the folder:** files that don't match the name pattern are never deleted
  or counted.
- **Clock set back:** ordering uses the timestamp in the name, so a backup made with an earlier
  clock might be pruned first. That's acceptable.

## Restoring (documented, not built)

1. Quit Night Shift. If an update is waiting it installs on quit, so restore after it finishes, or
   first turn **Update automatically** off and restore before the update is downloaded.
2. To go back to an older version, install that version's `Night-Shift-Setup.exe` from the
   project's Releases page. Pick the backup whose file name has the same version.
3. In the Night Shift folder (`%LOCALAPPDATA%\night-shift`), move `night-shift.db` aside and delete
   `night-shift.db-wal` and `night-shift.db-shm` if they are there.
4. Copy the backup from `update-backups` into the folder and rename it `night-shift.db`.
5. Start Night Shift. Work done since the backup is gone. Secrets and connections' sign-ins stay
   as they are now. To stop the newer version installing again straight away, turn **Update
   automatically** off in Settings → App; Night Shift still offers the update with **Update Now**.

## Docs

- `docs/USER-GUIDE.md`, Update Now text (after "Only the installed app updates…"): a new
  paragraph, "Backups before an update". Before any update installs (Update Now, the startup
  prompt, an automatic install, or on quit), Night Shift saves a copy of its database, which holds
  every project, pipeline, connection and setting, as
  `update-backups\night-shift-v<version>-<date>-<time>.db` in its folder. `<version>` is the
  version you were running. It keeps the 10 newest. Secrets (`secrets.json`) aren't copied. If a
  backup fails, it is logged and the update still installs. Then the restore steps above, as a
  numbered list.
- `docs/USER-GUIDE.md`, Settings → App › Starting and updates: "installs the next time Night Shift
  quits" becomes "installs the next time Night Shift quits, after a backup (see Update Now)",
  linked to the Update Now anchor.
- `docs/SPEC.md`, the updater paragraph: the `backup` dependency, `beforeQuit()`, the file name,
  `VACUUM INTO` → `.tmp` → rename, prune to 10 by the name's stamp, the `backedUp` guard, and
  failures being logged without blocking. Home file list: add
  `update-backups/` (database copies taken before each update, 10 newest; main only).
- No new UI, so there is no `design.md`. `test/user-guide.test.ts` needs nothing new. Run
  `test/doc-links.test.ts` for the new anchor link.

## Tests

`test/update-backup.test.ts` (new; a temporary home with a real `node:sqlite` database, which works
under the `test/setup.ts` mock):

- `backupFileName("2.0.10", new Date(Date.UTC(2026, 11, 15, 23, 23, 43)))` is
  `night-shift-v2.0.10-20261215-232343.db`, and a version with `/` or a space gets `_`.
- `parseBackupName` accepts names with and without `-n`, and rejects `notes.txt`,
  `night-shift.db` and `night-shift-v2.0.10.db`.
- `writeUpdateBackup` creates `update-backups/`, writes a file whose name contains the version,
  opens as SQLite with the source's rows (insert a row while a second connection holds the source
  open in WAL mode), and leaves no `.tmp` file.
- Two backups in the same second get distinct names (`-2`).
- Keeps the 10 newest: seed 12 matching files with different stamps plus `readme.txt`, write one
  backup, and check that exactly the 10 newest matching files are left (the new one among them),
  that `readme.txt` is untouched, and that a stray `.db.tmp` is gone.
- A missing `night-shift.db` throws, and the existing backups are not pruned.

`test/update-state.test.ts` (extend the fake deps with `backup`, recording call order):

- Update Now on `ready`: `backup` is called once, before `beforeInstall` and `quitAndInstall`.
- `tryInstall` while idle and the startup prompt's **Update now** also back up before
  `quitAndInstall`.
- `backup` throwing: the failure is logged, `quitAndInstall` is still called, and the phase is
  `installing`.
- `beforeQuit()` on `ready` backs up once, a second call doesn't back up again, and after
  `start()` it does nothing.
- `beforeQuit()` on `none`, `available` and `downloading` does nothing. On `error` with
  `downloaded: true` it backs up.
- After a failed backup, a later `beforeQuit()` tries again.

## Risks

- **Main blocks during the copy.** `VACUUM INTO` is synchronous on main. For a big database the
  window freezes for a few seconds just before quitting. Acceptable, because the app is about to
  restart. If it shows up as a problem, the follow-up is to move the copy to the host and make
  `start()` async.
- **`node:sqlite` in Electron main.** Today only the host and core import it. Electron 45's Node 24
  ships it unflagged, so it should load. The import goes inside `writeUpdateBackup` (a top-level
  import is fine too). If it fails, every backup logs a failure and updates are unaffected.
  Check it in the packaged app (plan step 5).
- **Disk use:** ten full copies of the database. It can be large (runs, logs and transcripts in
  tables). `VACUUM INTO` compacts the copy. The guide states the folder so people can clear it.
- **Restore is manual and needs care** (the WAL and SHM files). If the steps are wrong, a restored
  database could be mixed with a newer WAL. The guide spells out deleting them.
- **The owner's open questions are unanswered.** The defaults in `intent.md` may change (for
  example, adding `secrets.json` or blocking on failure). Each is a small change to this design.
