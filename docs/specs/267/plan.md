# Plan for #267: Install directory

No `design.md`: the change adds no screen, dialog or label. The only user-visible text is in the
docs (step 5).

1. **Names and resolution** — `src/shared/home.ts`.
   - Export `homeBase()` (today's per-platform base). `defaultHome(dev, base = homeBase())` returns
     `night-shift` / `night-shift-dev`; new `legacyHome(dev, base = homeBase())` returns
     `night-shift-2` / `night-shift-2-dev`.
   - `resolveHome(dev, base?)`: `NIGHT_SHIFT_HOME`, else `legacyHome` when it is a real directory
     (`lstatSync` not a symlink, `isDirectory()`), else `legacyHome` when `defaultHome` is a Night
     Shift 1 folder, else `defaultHome`. The folder tests (`isNs1Folder`, `isNs2Home`, `isLink`)
     live here so the CLI and `home-move.ts` share them.
   - `pipeName`: plain name when the resolved home equals `defaultHome(dev)` or `legacyHome(dev)`.
   - Rewrite the doc comment (new names, the move, the Night Shift 1 set-aside, the macOS dev
     profile note).
   - Check: `npm run typecheck`; existing `test/pipe.test.ts` passes.

2. **The move** — new `src/main/home-move.ts`.
   - `moveHome(dev, base = homeBase(), ops = { rename: fs.renameSync, link })` following spec.md
     "moveHome, step by step"; helper `freeParkName(base, dev)`.
   - Warnings go to stderr and `<home>/logs/home-move.log`.
   - No Electron import (so tests can load it).
   - Check: step 3's tests.

3. **Tests** — new `test/home.test.ts`; add to `test/pipe.test.ts`.
   - Every case in spec.md "Tests" 1 and 2, in `fs.mkdtempSync` bases, restoring
     `NIGHT_SHIFT_HOME` after each.
   - On Windows the link is a junction; assert with `fs.lstatSync(old).isSymbolicLink()` and
     `fs.realpathSync(old) === fs.realpathSync(next)`.
   - Check: `npx vitest run test/home.test.ts test/pipe.test.ts`.

4. **Startup order** — `src/main/index.ts`.
   - Replace `const home = resolveHome(dev)` with `const envHome = process.env.NIGHT_SHIFT_HOME`;
     keep the `setPath("userData")` for `envHome`; after the single-instance lock,
     `const home = envHome || moveHome(dev).home`.
   - Move `const secrets = new SecretFile(files.secrets(home))` below that line.
   - Check: `npm run typecheck`; `npm run build`. Don't start the unpackaged app without
     `NIGHT_SHIFT_HOME`: that would move the live dev home of the instance running this pipeline.
     The by-hand check (spec.md Tests 4) is the owner's, after merge.
   - Look at the callers of `scratchAccess`/`rulePath` and where a stored `ws.dir` or session `cwd`
     is used with folders built from `this.d.home`; if a `fs.realpathSync` on the stored path makes
     them agree after the move, add it; otherwise leave it and keep the Risk in spec.md.

5. **Docs** — every place that names the folder.
   - `docs/USER-GUIDE.md` "Data, privacy and safety" → **Where things are kept:** the home is
     `%LOCALAPPDATA%\night-shift`. Add: "Up to v2.0.8 it was `night-shift-2`. The
     first start after upgrading moves it to `night-shift` and leaves a shortcut (a junction) named
     `night-shift-2` so work already in progress keeps working; you can delete the shortcut once
     nothing that started before the upgrade is still running; an item that was mid-step during
     the upgrade may need **Retry from…** that step. If a file in the folder is in use,
     Night Shift keeps using `night-shift-2` and tries again at the next start. A Night Shift 1
     `night-shift` folder is renamed to `night-shift-1` and otherwise left as it is; don't run
     Night Shift 1 after upgrading."
   - `docs/SPEC.md:896`, `docs/ARCHITECTURE.md:57-58`, `CONTRIBUTING.md:45-46`: new names, and one
     sentence on the move and the legacy link.
   - `skills/night-shift-pipeline/SKILL.md:71`: all three OS paths to `night-shift`.
   - Check: grep the repo for `night-shift-2` — only `home.ts` (legacy name), `home-move.ts`, the
     tests, this spec and the user guide's upgrade note remain. `npx vitest run
     test/user-guide.test.ts test/doc-links.test.ts`; `npm run skill:catalog` and confirm no diff.

6. **Finish.** `npm run typecheck` and `npm test`; commit.
