# Intent for #267: Install directory

## Summary

Drop the `-2` from Night Shift's per-user home folder: `%LOCALAPPDATA%\night-shift` (and
`night-shift-dev` for development builds) instead of `night-shift-2` / `night-shift-2-dev`. The
same names apply on macOS (`~/Library/Application Support/...`) and Linux (`$XDG_DATA_HOME` or
`~/.local/share/...`).

## Type

Feature. The `-2` was deliberate: `src/shared/home.ts` says it keeps Night Shift 2 apart from
Night Shift 1's `night-shift` folder. Dropping it is a naming change with a data move.

## Problem or goal

The owner sees a `night-shift-2` folder and wants it to be `night-shift`. The program files already
install to `%LOCALAPPDATA%\Programs\night-shift` (per-user NSIS, named after the package), so the
folder in question is the Night Shift home: database, install token, secrets, logs, modules,
pipelines, reports, transcripts, backups and workspaces, set by `defaultHome()`.

Existing installs keep their data, and the new home never shares a folder with a leftover Night
Shift 1 install.

## Answers to the open questions

The intent comment's four open questions had no answers when this spec was written. The spec
settles them as below. Each is **assumed, not confirmed by the owner**; the pull request review is
the place to change them.

1. **Which folder?** The data home (`%LOCALAPPDATA%\night-shift-2`). The program folder already has
   no `-2` and doesn't change.
2. **A Night Shift 1 `night-shift` folder already exists** (there is one on the owner's machine:
   `nightshift.db`, `daemon.json`, `daemon.log`, `settings.json`, `install-token`). The app renames
   it to `night-shift-1` (or the next free `night-shift-1-N`) and then takes the name. It never
   merges into it and never deletes it. If that rename fails, the app keeps using `night-shift-2`
   and tries again at the next start.
3. **Who moves the data?** The app, at startup, before it opens anything in the home. The
   installer doesn't: it wouldn't cover development builds, macOS or Linux, and it can't see
   which files are in use. After the move the app leaves a link at the old path (a directory
   junction on Windows, a symlink elsewhere) so absolute paths already stored in work items, agent
   sessions and git worktree records still resolve.
4. **The dev folder too?** Yes, by the same rule: `night-shift-2-dev` becomes `night-shift-dev`.

## Acceptance

- A fresh install keeps its data in `%LOCALAPPDATA%\night-shift`; a dev run uses `night-shift-dev`.
- After upgrading, an existing user keeps their database, token, secrets, pipelines and in-flight
  work: the app moves `night-shift-2` to `night-shift` at its next start.
- A Night Shift 1 `night-shift` folder is set aside as `night-shift-1`, untouched otherwise.
- `NIGHT_SHIFT_HOME` still overrides the folder, and when it is set nothing is moved.
- `ns` finds the running app before, during and after the move (same plain pipe name).
- Every doc that names the folder is updated; `npm run typecheck` and `npm test` pass.
