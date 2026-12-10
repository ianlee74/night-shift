# Night Shift 2

A Windows desktop work coordinator (Electron).

- **Connectors** reach the places work lives: a folder, Freshdesk, Slack, GitHub, Azure DevOps, email, any MCP
  server or the web.
- **Pipelines** are graphs you draw on a canvas: **triggers** bring items in, **steps** each do one
  thing (sort, build, write, watch, ask you, wait, join), and **lines** carry an item from a
  step's output to the next step.
- Night Shift owns the queue, the AI providers and model choice, cost records, and you in the
  loop: Ask me steps, failed steps and approvals come to you.
- **Plugins:** Night Shift keeps its own copy of Claude Code plugin marketplaces (Settings →
  Plugins, `ns plugin`), and agent steps pick the plugin skills they may use.

AI steps only read; every write (a reply, a comment, a push, a pull request) is an action step you
can see on the canvas.

- [docs/USER-GUIDE.md](docs/USER-GUIDE.md): the user guide. The app shows it under Help, `ns guide`
  prints it, and the Assistant's AI reads it. Keep it up to date with every change (see
  [CLAUDE.md](CLAUDE.md)).
- [docs/SPEC.md](docs/SPEC.md): how it works.
- [docs/PIPELINE-GRAPHS.md](docs/PIPELINE-GRAPHS.md): the pipeline graph design.
- [docs/WRITING-MODULES.md](docs/WRITING-MODULES.md): add a connector, function or provider.
- [docs/PLAN.md](docs/PLAN.md): the design and what's still planned.

Night Shift 1, the GitHub-only web daemon, is kept under `legacy/` for reference.

## Use

1. Install from `Night Shift Setup <version>.exe`. It's a per-user install and needs no admin
   rights. It adds `ns` to your PATH.
2. On first start, add a provider: Claude Code or Codex signed in locally (a Claude or ChatGPT
   subscription), or an API key for Claude Code, Codex, the Anthropic API, OpenAI or TypeSafe.ai.
3. Add a pipeline in Pipelines: start from an example, design it with the Assistant, import a file, or draw
   it from empty. **New pipelines arrive stopped.** Run a test item from a trigger (it stops before
   every action), then Start it.

Everything in the app is also available from the CLI. Run `ns help` for the list, or
`ns call <command> [json]` for any app command. For example:

```powershell
ns status
ns work list
ns needs list
ns approve <id>
ns overview
ns pipeline test <id> "a title" --body "..."
ns pipeline start <id>
ns pipeline pause <id>
ns pause
```

The CLI exit codes are:
- 0: OK
- 1: error
- 2: not allowed
- 3: not running

## Develop

```powershell
npm install
npm run dev        # Electron with hot reload
npm run app        # build, then run the built app
npm run typecheck
npm test
npm run e2e        # build, then drive the app with Playwright: a file runs through a pipeline, the canvas is edited
npm run ns -- status   # the CLI against the running dev app
npm run dist       # the Windows installer, into dist/ (never published from here)
```

Node 22.13 or later is required.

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

Data lives in one of these folders:
- `%LOCALAPPDATA%\night-shift-2`;
- `night-shift-2-dev` for unpackaged runs;
- `NIGHT_SHIFT_HOME`, when it's set. A home set this way gets its own pipe and instance lock, so
  it runs alongside the normal app.

The CLI talks to the app over a local named pipe, using the install token in that folder.
