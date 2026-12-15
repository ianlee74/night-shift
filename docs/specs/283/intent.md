# Intent for #283: Automatically back up configuration and pipelines before every update

Source: the owner's intent comment on ianlee74/night-shift#283. Its open questions have no answers
in the thread yet. The defaults below are this spec's assumptions; the owner should review them in
the pull request.

## Summary

Before Night Shift installs an update, it automatically saves a backup of all configuration and
pipelines for the version that is running now. The backup's file name includes that version
number, and only the 10 newest backups are kept. The point is to make rolling back possible.

## Type

Feature. Nothing like this exists today. The only backups are the per-project Git backup
(`src/core/backup.ts`), which the owner turns on per project, and the manual project zip export.
Neither runs before an update.

## Problem

An update can migrate or change the database (`night-shift.db`) and saved files. If the new
version is broken, there's no snapshot of the old version's settings to go back to.

## Acceptance

- Every way an update installs (Update Now, the startup prompt, automatic install while idle, and
  install on quit) writes one backup before the installer runs.
- The file name has the current version in it, e.g. `night-shift-v2.0.10-20261215-232343.db`.
- Only the 10 newest backups are kept; older ones are deleted.
- A failed backup is logged.
- The user guide says where backups are and how to restore from one.

## Open questions and the defaults this spec assumes (not yet confirmed by the owner)

| Question | Assumed answer |
| --- | --- |
| What goes in a backup? | A consistent copy of `night-shift.db`, made with SQLite's `VACUUM INTO`. Every project, pipeline, connection, preset and app setting lives in that database, so one file is the whole configuration. The other home files are not included (see below). |
| Include `secrets.json`? | No. It is encrypted for this Windows user, updates don't change it, and restoring the database leaves the current one in place. The guide says so. |
| Where are backups stored? | `<home>/update-backups/`, a new folder. Not `<home>/backups/`, which holds per-project Git worktrees named by project id. |
| Does a failed backup block the update? | No. It is logged (`[update] update backup failed: …`) and the update goes ahead. |
| Is restoring part of this issue? | No button or `ns` command. The guide documents manual restore steps. |
| Does the same version backed up twice count toward the 10? | Yes. Every backup counts. Within one run of the app, a backup that succeeded isn't repeated for the same install (Update Now followed by the quit it causes). |
| Headless/CLI setups? | Out of scope: they never update themselves. Development builds never update either. |
| Install on quit? | Stays on. The backup is taken in `before-quit` while a downloaded update is waiting, before electron-updater's `quit` handler runs the installer. |
