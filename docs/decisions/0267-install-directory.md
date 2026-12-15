# 0267: Install directory (#267)

**What was built.** The Night Shift home folder dropped its `-2`: `night-shift` for the installed app and `night-shift-dev` for dev builds (under `%LOCALAPPDATA%`, `~/Library/Application Support` or `$XDG_DATA_HOME`). `src/shared/home.ts` has the new names, `legacyHome` (old `night-shift-2` / `night-shift-2-dev`), `homeBase` and shared folder tests; `resolveHome` stays read-only (env, else a real legacy folder, else legacy if `night-shift` is still a Night Shift 1 folder, else the new name), and `pipeName` gives old and new defaults the same plain pipe so `ns` connects during an upgrade. New `src/main/home-move.ts` `moveHome` runs in `src/main/index.ts` after the single-instance lock (`envHome || moveHome(dev).home`): it sets a Night Shift 1 folder aside as `night-shift-1` (then `-1-2`, ...), renames `night-shift-2`, and leaves a junction (symlink elsewhere) at the old path. Warnings go to stderr and `logs/home-move.log`. Docs: USER-GUIDE (new folder plus upgrade note), SPEC, ARCHITECTURE, CONTRIBUTING, pipeline skill. Tests: new `test/home.test.ts`, a legacy-pipe case in `test/pipe.test.ts`.

**Decisions taken** (the intent's open questions went unanswered; these are the spec's assumptions):
- The folder meant is the data home; the program folder was already `Programs\night-shift`, and the dev home follows the same rule.
- The app moves the data at startup, not the installer, so dev builds, macOS and Linux are covered and the lock guarantees nothing else uses the home.
- A link is left at the old path so stored absolute paths (workspaces, session `cwd`s, worktree records) still open; no database rewrite.
- Folders are told apart by files: `night-shift.db` is Night Shift 2; `nightshift.db` or `daemon.json` is Night Shift 1.
- Never merge or overwrite: if both are homes, or `night-shift` holds unknown content, or any rename fails, keep using `night-shift-2`, warn, and retry next start.
- `NIGHT_SHIFT_HOME` homes are never moved.

**Alternatives turned down:**
- Moving data in the NSIS installer: Windows-only, misses dev builds, can't see files in use.
- Leaving a Night Shift 1 folder alone and staying on `night-shift-2` for good on such machines: Night Shift 1 is retired, and renaming it loses nothing.
- Rewriting stored paths in the database: the link covers opened paths at far less risk.
- A dialog on a failed move: nothing breaks, so the log is enough.

**Notes:** typecheck and the full test suite passed. Not done: `scratchAccess`/`rulePath` callers weren't checked and no `realpathSync` was added, so an item mid-step during the move may need **Retry from…**. `npm run build` wasn't run and the dev app wasn't started; the owner's by-hand check after merge remains.
