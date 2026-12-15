---
issue: 267
type: Feature
risk: high
files_touched:
  - src/shared/home.ts
  - src/main/home-move.ts
  - src/main/index.ts
  - test/home.test.ts
  - test/pipe.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
  - docs/ARCHITECTURE.md
  - CONTRIBUTING.md
  - skills/night-shift-pipeline/SKILL.md
---

# Spec for #267: Install directory

## Goal

Night Shift's home folder loses its `-2`: `night-shift` for the installed app and `night-shift-dev`
for development builds, on Windows (`%LOCALAPPDATA%`), macOS (`~/Library/Application Support`) and
Linux (`$XDG_DATA_HOME` or `~/.local/share`). An existing `night-shift-2` home is moved to the new
name by the app at its next start, without losing data or breaking work in flight. A Night Shift 1
folder that already has the name is set aside, never merged into or deleted.

The open questions in the intent were not answered; the choices below are the spec's defaults
(see intent.md, "Answers to the open questions").

## Scope

1. **New default names** in `src/shared/home.ts`: `defaultHome(dev)` returns `night-shift` /
   `night-shift-dev`. A new `legacyHome(dev)` returns the old `night-shift-2` / `night-shift-2-dev`.
   Both take an optional `base` (the per-user data folder) so tests never touch the real one; the
   platform base moves into an exported `homeBase()`. The doc comment is rewritten (Night Shift 2's
   home was `night-shift-2` up to v2.0.8; Night Shift 1's folder is set aside on first start).
2. **`resolveHome(dev)` stays read-only** and picks the same folder the app uses:
   `NIGHT_SHIFT_HOME` if set; else `legacyHome` if it is a real directory (not a link); else
   `legacyHome` if `defaultHome` is a Night Shift 1 folder (not set aside yet, so `ns` never reads
   Night Shift 1's `install-token`); else `defaultHome`. The CLI keeps calling it and never moves
   anything.
3. **`pipeName(home, dev)`** gives the plain name (`night-shift-<user>`, plus `-dev` for dev) when
   `home` is `defaultHome(dev)` **or** `legacyHome(dev)` (case-insensitive, resolved). Any other
   home keeps its hashed name.
4. **The move**, `moveHome(dev, base?, ops?)` in a new `src/main/home-move.ts` (plain Node, no
   Electron import, so vitest can run it). `ops` lets a test replace `rename` and `link` to inject
   failures. It returns `{ home, moved, parked?, warnings: string[] }`.
5. **Startup order** in `src/main/index.ts`: the home is decided after the single-instance lock and
   before anything opens a file in it. `moveHome` runs only when `NIGHT_SHIFT_HOME` is unset.
6. **Docs**: the user guide, SPEC, ARCHITECTURE, CONTRIBUTING and the pipeline skill name the new
   folder; the guide also says what happens to `night-shift-2` and a Night Shift 1 folder.

## Non-goals

- **The program folder.** It is already `%LOCALAPPDATA%\Programs\night-shift`; `electron-builder.yml`
  and `build/installer.nsh` don't change. The installer doesn't move data.
- **Rewriting stored paths.** Work item fields (`workspace`, `scratch`), item state such as a git
  workspace's `dir`, agent session `cwd`s, git worktree records and transcripts keep their old
  absolute paths. Code that opens them (`fs.existsSync(ws.dir)`, `workDir`, a resumed session's
  `cwd`) works through the link. Code that builds a path from the new home and compares or pairs
  it with a stored one (an agent's allowed folders vs. an old `cwd`) may not match; see Risks. No
  database migration.
- **Removing the link** later. It stays until the user deletes it (the guide says when that is safe).
- **Importing Night Shift 1 data.** Its folder is only renamed.
- **Homes set by `NIGHT_SHIFT_HOME`**, including the e2e and sub-home test folders. Never moved.
- **Electron's profile** (`userData`). It is under `%APPDATA%` (Roaming), not in the home;
  unchanged. (The unpackaged dev app's profile is `%APPDATA%\night-shift`, seen on the owner's
  machine; the packaged app's is named after its product name.)

## Behaviour

### Names

| | Installed | Development |
| --- | --- | --- |
| Home (new) | `night-shift` | `night-shift-dev` |
| Old Night Shift 2 home | `night-shift-2` | `night-shift-2-dev` |
| Where a Night Shift 1 folder is set aside | `night-shift-1` | `night-shift-1-dev` |

All are siblings in `homeBase()`, so every rename is on one volume.

### Recognising folders

- **A Night Shift 2 home**: holds a `night-shift.db` file.
- **A Night Shift 1 folder**: holds `nightshift.db` or `daemon.json`, and no `night-shift.db`.
  (These are the files Night Shift 1 left in `%LOCALAPPDATA%\night-shift` on the owner's machine.
  `install-token` is in both, so it is not used to tell them apart.)
- **A link**: `lstat` says it is a symbolic link or junction. A link at the legacy path means the
  move already happened.

### `moveHome(dev, base)`, step by step

Let `next = defaultHome(dev, base)`, `old = legacyHome(dev, base)`.

1. **Set aside Night Shift 1.** If `next` is a Night Shift 1 folder, rename it to the first free
   name of `night-shift-1`, `night-shift-1-2`, `night-shift-1-3`, ... (`night-shift-1-dev`,
   `night-shift-1-dev-2`, ... for dev). Set `parked` to that path.
   - If the rename fails (for example Night Shift 1 is still running and holds its database), add a
     warning, make sure `old` exists as a directory (`mkdir -p`), and return `old`. Nothing else is
     touched. The next start tries again.
2. **Nothing to move.** If `old` doesn't exist, or is a link: `mkdir -p next`, return `next`.
3. **Both are homes.** If `old` is a real directory and `next` exists and is a Night Shift 2 home
   (for example a newer build already started fresh there), don't merge: add a warning ("Both
   night-shift-2 and night-shift hold a Night Shift database; still using night-shift-2. Move or
   delete one of them.") and return `old`.
4. **Move.** If `next` exists and is empty, remove it. If `next` exists with other content (not
   Night Shift 1, not a Night Shift 2 home), add a warning and return `old`: it is not ours to
   overwrite. Otherwise `rename(old, next)`.
   - On failure (`EPERM`, `EBUSY`, `EACCES`, `EXDEV` or anything else): add a warning naming the
     error, and return `old`. The data stays where it was and the next start tries again.
5. **Leave a link.** Create a link at `old` pointing to `next`: `fs.symlinkSync(next, old,
   "junction")` on Windows (needs no admin rights), `"dir"` elsewhere. On failure add a warning
   ("Moved the home but couldn't leave a link at night-shift-2; items already in flight may need
   a restart.") and still return `next` with `moved: true`.
6. Return `{ home: next, moved: true, parked?, warnings }`.

Warnings are written to stderr and appended to `<home>/logs/home-move.log` (the folder returned),
with a timestamp. There is no dialog.

### Startup (`src/main/index.ts`)

- `const envHome = process.env.NIGHT_SHIFT_HOME`. If set, `app.setPath("userData", ...)` as today.
- Then the single-instance lock, as today.
- Then `const home = envHome || moveHome(dev).home`.
- `SecretFile` is constructed after that (it is a module-level `const` today at line 40; it moves
  below the home). All other uses of `home` are inside functions that run later.
- The host gets `NIGHT_SHIFT_HOME: home` in its environment, as today, so the host, its runs and any
  `ns` they call use the folder main chose.

Because the single-instance lock is held, no other copy of the same build is using the home while
it moves. The installed and dev builds have different homes and different locks.

### `ns` during an upgrade

| Situation | `ns` resolves | Pipe |
| --- | --- | --- |
| Not moved yet (old app running, or the new app couldn't move) | `night-shift-2` (real dir) | plain |
| Moved | `night-shift` (legacy is now a link) | plain |
| Old `ns` (v2.0.8) with a moved home | `night-shift-2`, through the link, reads the same token | plain (its own default) |
| `NIGHT_SHIFT_HOME` set | that folder | hashed, unless it is one of the two defaults |

`ns run` decides its home before it starts the app. If the app moves the home meanwhile, the token
is still read through the link and the pipe name is the same, so it connects.

## Edge cases

- **Fresh install, no old folders:** creates `night-shift`.
- **Fresh install with a Night Shift 1 folder:** sets it aside as `night-shift-1`, creates
  `night-shift`.
- **Upgrade with a Night Shift 1 folder** (the owner's machine for the installed app): Night Shift 1
  is set aside, then `night-shift-2` is moved, then the link is left.
- **A file in the home is held open** by another program (a terminal in a workspace, an editor, an
  antivirus scan, a still-running agent from a crashed host): the rename fails, the app runs from
  `night-shift-2` this time and retries next start.
- **Work in flight in the dev home** (this pipeline runs from `night-shift-2-dev`): the move happens
  only when the dev app restarts. Items keep their old `workspace`/`scratch` paths; agent sessions
  resume with their old `cwd`; git's worktree records in the checkout point at the old path. These
  open through the junction. New runs use the new path. A step that was mid-run, or one whose
  agent's allowed folders are built from the new home while its stored `cwd` is the old path, may
  be refused or fail; restarting that item from its step fixes it (its workspace is kept). The
  owner should restart the dev app when no item is in flight.
- **`ns` before the first start of the new app, with a Night Shift 1 folder at `night-shift`:**
  `resolveHome` returns `night-shift-2` (rule in Scope 2), so `ns` reports "not running" instead of
  using Night Shift 1's token.
- **The user deletes the link** while old items are still in flight: those items' stored paths no
  longer exist; restarting the item re-creates its workspace under the new home.
- **The user deletes `night-shift` later and keeps the link:** `resolveHome` sees a link at the
  legacy path and uses `night-shift`, which is recreated empty. Same as deleting the home today.
- **A real `night-shift-2` comes back** (for example copied back by hand) while `night-shift` is a
  home: rule 3 keeps using `night-shift-2` and warns.
- **macOS dev runs:** an unpackaged Electron's profile is `~/Library/Application Support/night-shift`
  (from the package name), the same path as the installed home's new name on macOS. Dev uses
  `night-shift-dev`, and no macOS installed build exists (`electron-builder.yml` builds Windows
  only), so they don't meet today. Noted in a comment in `home.ts`; a future macOS build must keep
  its profile out of the home. On Windows the profile is in Roaming and the home in Local.
- **Uninstall** (`deleteAppDataOnUninstall: false`) leaves the home and the link, as it leaves the
  home today.

## Tests

1. **`test/home.test.ts` (new)**, each in a fresh temp `base`:
   - `defaultHome(false, base)` ends in `night-shift`, `defaultHome(true, base)` in
     `night-shift-dev`; `legacyHome` in `night-shift-2` / `night-shift-2-dev`.
   - `resolveHome`: env set → env; legacy a real dir → legacy; legacy a link → new; neither → new.
     (Pass `base`; save and restore `NIGHT_SHIFT_HOME`.)
   - `moveHome`, fresh base → returns `night-shift`, which exists; nothing else is created.
   - Legacy home with `night-shift.db`, `install-token`, `secrets.json`, `workspaces/1/a/file` →
     returns `night-shift` with the same files and contents; `night-shift-2` is a link that resolves
     to it (`fs.realpathSync`), and reading `night-shift-2/workspaces/1/a/file` works.
   - Night Shift 1 folder at `night-shift` (`nightshift.db`, `daemon.json`) plus a legacy home →
     the Night Shift 1 folder is now `night-shift-1` with its files unchanged; legacy moved;
     `parked` reported. With `night-shift-1` already taken → `night-shift-1-2`.
   - Dev: the same with `-dev` names, and the installed names are untouched.
   - Both are Night Shift 2 homes → returns legacy, nothing renamed, one warning.
   - `night-shift` empty dir + legacy → moved. `night-shift` with an unknown file + legacy →
     returns legacy, warning, nothing renamed.
   - `ops.rename` throwing `EBUSY` → returns legacy, legacy intact, warning names `EBUSY`; a second
     call with the real rename moves it.
   - `ops.link` throwing → returns `night-shift`, `moved: true`, warning about the link.
   - Running `moveHome` twice is a no-op the second time (no warnings).
   - `resolveHome` with a Night Shift 1 folder at `night-shift` and no legacy → `night-shift-2`.
   - Setting aside Night Shift 1 fails (`ops.rename` throws for it) with no legacy → returns
     `night-shift-2`, which now exists, and `resolveHome` agrees.
2. **`test/pipe.test.ts`**: `pipeName(legacyHome(false), false)` equals
   `pipeName(defaultHome(false), false)`, and the same for dev; a temp home still gets a hashed name.
   The existing test (dev and installed pipes differ) stays.
3. **Existing**: `test/user-guide.test.ts`, `test/doc-links.test.ts`, the skill catalog test.
4. **By hand, owner only, after merge, with the dev app idle.** The builder must not run this:
   `%LOCALAPPDATA%\night-shift-2-dev` is the live dev home of the instance running this pipeline,
   and with `NIGHT_SHIFT_HOME` set nothing moves. The builder never starts the unpackaged app
   without `NIGHT_SHIFT_HOME` and relies on the `moveHome` unit tests. The owner: quit the dev app
   with nothing in flight, start it, check it opens with the same pipelines and items,
   `night-shift-2-dev` is a junction, and `npx tsx src/cli/index.ts status` answers.

## Risks

- **Moving the home of the instance running this pipeline.** The dev home holds the SDLC pipeline's
  own in-flight items and worktrees. The move only happens on a dev app restart, behind the lock,
  and the junction keeps stored paths working; but if the junction can't be created those items
  need a restart. The owner should restart the dev app at a quiet moment.
- **Renaming a Night Shift 1 folder is the decision the owner must confirm first.** The owner's
  machine has one (`nightshift.db` with `-wal`/`-shm`, `daemon.json`); whether Night Shift 1 still
  runs couldn't be told from its log. If it is running it holds its database, the rename fails, and
  Night Shift 2 stays on `night-shift-2` (safe). The alternative is to leave a Night Shift 1 folder
  alone and stay on `night-shift-2` for good on such machines. If Night Shift 1 is
  still used, it would write its files into Night Shift 2's `night-shift` home, and the two would
  share a folder (their file names don't overlap except `install-token`). Night Shift 1 is retired,
  so this is accepted; the guide says not to run Night Shift 1 after upgrading.
- **Recognition by file names.** A `night-shift` folder made by some other tool, without
  `nightshift.db`/`daemon.json`/`night-shift.db`, is left alone (warning, keep `night-shift-2`) if
  a legacy home exists, but on a fresh install with no legacy home Night Shift would write into it.
  Rare; accepted.
- **Windows rename failures** from locked files are likely on a busy machine; the fallback keeps the
  app working from the old folder, so the cost is only that the rename waits. The fallback is
  quiet: the user only sees it in `logs/home-move.log` or by the folder's name. Accepted, since
  nothing breaks; a notice in the app is out of scope.
- **In-flight work across the move.** The link covers paths that are opened, not paths compared as
  strings with ones built from the new home (agent allowed folders, sandbox rules). Affected items
  need a restart from their step. The builder should check `scratchAccess`/`rulePath` callers and,
  if cheap, resolve stored workspace paths with `fs.realpathSync` before use.
- **The owner's answers may differ** from the assumed defaults (intent.md). The design keeps each
  choice local to `moveHome`, so changing one (for example refusing instead of setting Night Shift 1
  aside) is a small change.
