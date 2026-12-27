# Contributing to Night Shift

Thanks for helping. This page takes you from a clean Windows machine to a passing test run. For what
the app does, start with the [README](README.md); for how it's built, see
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Prerequisites

On Windows 10 or 11:

- [Git for Windows](https://git-scm.com/download/win). The tests drive real `git`, so it must be on
  your PATH.
- [Node.js](https://nodejs.org) 22.13 or later (CI uses 22), which includes npm.
- A PowerShell terminal.
- Optional: Claude Code or Codex, only to run real AI from your build. The tests never need them.

## Before cloning

```powershell
git config --global core.autocrlf false
```

CI sets this too. Some tests compare generated files (the samples bundle, the skill catalog) with
the text on disk, and Git's CRLF conversion can make them differ. This is a recommendation: if you
keep the default and see a test about a generated file fail on line endings, set it and clone again.

## Setup

```powershell
git clone https://github.com/ianlee74/night-shift
cd night-shift
npm install
```

## Run

```powershell
npm run dev            # Electron with hot reload
npm run app            # build, then run the built app
npm run ns -- status   # the CLI against the running dev app
```

Data lives in one of these folders:

- `%LOCALAPPDATA%\night-shift`: the installed app;
- `night-shift-dev` for unpackaged runs (`npm run dev`, `npm run app`);
- `NIGHT_SHIFT_HOME`, when it's set. A home set this way gets its own pipe and instance lock, so
  it runs alongside the normal app. Use a throwaway one when you experiment.

Up to v2.0.8 these were `night-shift-2` and `night-shift-2-dev`. The app moves an old home to the
new name at its next start and leaves a link at the old name (`src/main/home-move.ts`).

The CLI talks to the app over a local named pipe, using the install token in that folder.

## Test

```powershell
npm run typecheck
npm test            # vitest; tests over 800 ms are marked slow (many use real git and child processes)
npm run e2e         # builds, then drives Electron with Playwright and a fake claude
```

- `npm run e2e` saves screenshots to `<home>/shots`; `--keep` keeps them
  (`npm run e2e -- --keep`).
- The live test against a real Claude Code is opt-in: `CLAUDE_LIVE=1` with
  `test/claude-live.test.ts`.
- So are the live tests against real services: `test/codex-live.test.ts`, `test/code-host-live.test.ts`
  (GitHub and Azure DevOps, on a throwaway repo) and `test/slack-live.test.ts` (one channel). The top
  of each says what to set.

### Generated files

Tests fail when these are stale:

- `npm run samples` after editing `samples/*.yaml`;
- `npm run skill:catalog` after changing a module's settings;
- `npm run notices` after changing dependencies.

## Troubleshooting

### "Error: Electron uninstall"

If `npm run dev` or `npm run app` stops with `Error: Electron uninstall`, the `electron` package is
installed but the Electron program itself was never downloaded. npm downloads it in the package's
install script, which doesn't run again once `node_modules/electron` exists, so running
`npm install` a second time doesn't fix it. To download it, run:

```powershell
node node_modules/electron/install.js
```

Afterwards, `node_modules/electron/path.txt` should exist. If the download fails:
- check that `npm config get ignore-scripts` prints `false`;
- a network or certificate error usually means a proxy, firewall or antivirus is blocking the
  download from GitHub. Set `HTTPS_PROXY` (with `ELECTRON_GET_USE_PROXY=1`), or point
  `ELECTRON_MIRROR` at a mirror you can reach, then run the command again.

### Tests

- **A test fails only for slowness:** the timeout is 120 s (`vitest.config.ts`). Close other heavy
  programs, or run one file: `npx vitest run test/notify.test.ts`.
- **A test says `git` isn't found:** install Git for Windows and open a new terminal.
- **A generated-file test fails on line endings:** see [Before cloning](#before-cloning), then
  regenerate with the commands under Generated files.

## Project layout

| Folder | What's in it |
| --- | --- |
| `src/main` | The Electron main process: window, secrets (safeStorage), updater, notifications. |
| `src/host` | The host process: command table, pipe server, Assistant, designer. |
| `src/renderer` | The React UI. |
| `src/preload` | The `window.nightShift` bridge between the UI and main. |
| `src/cli` | The `ns` command. |
| `src/core` | The engine, pipeline graph, store (SQLite), gateway, budgets, samples. |
| `src/connectors` | Built-in connector types (folder, Slack, Freshdesk, email, MCP, web search, …). |
| `src/providers` | AI providers (Claude Code, Codex, Anthropic API, OpenAI, Google Gemini, TypeSafe.ai). |
| `src/builtin` | Built-in functions such as `reply-to-source` and `git-push`. |
| `src/sdk` | The types a module is written against. |
| `src/sandbox` | The sandboxed function runner. |
| `src/bridge` | The MCP bridge that serves connector tools to agent runs. |
| `src/github`, `src/azure-devops`, `src/codehost` | Code host clients and shared pull request tools. |
| `src/shared` | Code used by more than one process (navigation, markdown, home folder). |
| `src/skills` | Assistant skills. |
| `samples/` | The sample pipelines; `skills/` the bundled Claude Code skill. |
| `docs/` | The guides and specs; `docs/examples/` example modules. |
| `test/`, `e2e/` | Vitest tests and the Playwright smoke run. |
| `scripts/`, `build/` | Generators, release checks and installer assets. |
| `site/`, `scripts/site/` | The website and its build. |
| `.github/workflows` | CI and the release workflow. |

## Keep the docs current

Any change a user can see or configure (pages, buttons, labels, settings, pipeline behaviour,
samples, `ns` commands) must update [docs/USER-GUIDE.md](docs/USER-GUIDE.md) in the same pull
request. The app shows that guide under Help and the Assistant answers from it.
`test/user-guide.test.ts` and `test/doc-links.test.ts` enforce parts of it; if one fails, fix the
guide, not the test. Also keep in step: the [README](README.md), [docs/QUICKSTART.md](docs/QUICKSTART.md),
[docs/SPEC.md](docs/SPEC.md), [docs/PIPELINE-GRAPHS.md](docs/PIPELINE-GRAPHS.md),
[docs/WRITING-MODULES.md](docs/WRITING-MODULES.md) and the
[connector tutorial](docs/tutorials/first-connector.md). The full rule is in [CLAUDE.md](CLAUDE.md).

## Pipeline steps

A change to a step kind, a built-in function, a connector's write tool or how the engine runs steps must
meet [docs/STEP-STANDARD.md](docs/STEP-STANDARD.md) and keep it current. `test/step-standard.test.ts`
enforces parts of it.

## Pull requests

- Branch from `main`, one topic per pull request.
- `npm run typecheck` and `npm test` pass; CI runs both on windows-latest, the tests split
  across four parallel jobs.
- Docs are updated (above).
- Don't change `version` in `package.json`: each merge is released automatically. Write the PR
  title for users, since it becomes a line in the release notes. A merge is a patch release; label
  the PR `release:minor` for a new feature, `release:major` for a breaking change, or `release:none`
  for one that changes nothing users get (docs, CI, tests) (docs/RELEASING.md).
- Say in the description what you tested.

Open issues from the templates (bug, feature, new connector); ask questions in [Discussions](https://github.com/ianlee74/night-shift/discussions). Pull requests start from a template that asks what changed, how you tested it and whether the user guide is updated. Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Screenshots

README images (at most four: Home, a pipeline canvas, an item's Work page, Needs you) belong in
`docs/images/` as PNGs. To make or refresh them, run `npm run e2e -- --keep`, then copy the files
you want from `<home>/shots` into `docs/images/`. The e2e run doesn't cover every picture, so for
the others start `npm run app` with a throwaway `NIGHT_SHIFT_HOME`, set up the screen and capture it
by hand. Then link them from the README with alt text.

## The website

The website (Home, Samples, Guide) lives in `site/` (CSS, JS, the Home copy in
`site/content/home.ts`, media in `site/media/`) and is built by `scripts/site/`. Its Guide and Samples
are generated from `docs/USER-GUIDE.md` and `samples/*.yaml`, so there is no second copy to edit.
Preview it with `npm run site`, then open `site/dist/index.html`, or serve it with
`npx serve site/dist`. `.github/workflows/pages.yml` deploys it when `main` changes.

Screenshots and the demo video use made-up data only: a temporary `NIGHT_SHIFT_HOME`, the fake AI
and invented files (for example Acme Bikes tickets). `npm run site:demo` records them against such
a home; review every frame before you commit the files in `site/media/`.

## Security

Don't report vulnerabilities as public issues; follow [SECURITY.md](SECURITY.md).

## License

By contributing you agree your contribution is under the [MIT license](LICENSE).
