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
- [SECURITY.md](SECURITY.md): how to report a vulnerability privately, supported versions and the threat model.
- [docs/PIPELINE-GRAPHS.md](docs/PIPELINE-GRAPHS.md): the pipeline graph design.
- [docs/WRITING-MODULES.md](docs/WRITING-MODULES.md): add a connector, function or provider.
- [docs/PLAN.md](docs/PLAN.md): the design and what's still planned.

## Use

1. Download `Night-Shift-Setup-<version>.exe` from the
   [latest GitHub Release](https://github.com/ianlee74/night-shift/releases/latest) and run it. It's
   a short wizard for a per-user install that needs no admin rights. It adds `ns` to your PATH, and
   its **AI programs** page checks whether Claude Code and Codex are installed and shows how to
   install them. Both are optional, and you install them yourself: Night Shift ships no vendor SDK
   or program and never installs them. (Agent runs on the Anthropic API need Claude Code.) The
   installer isn't code-signed yet, so Windows SmartScreen warns: press **More info**, then **Run
   anyway**. Using a subscription sign-in through Night Shift: see
   [docs/VENDOR-TERMS.md](docs/VENDOR-TERMS.md).
2. On first start, add a provider: Claude Code or Codex signed in locally (a Claude or ChatGPT
   subscription), or an API key for Claude Code, Codex, the Anthropic API, OpenAI or TypeSafe.ai.
3. Add a pipeline in Pipelines → New pipeline: describe it to the Assistant, start from a sample (a folder summarizer needs only an AI provider), copy
   one, import a file, or draw it from empty. **New pipelines arrive stopped.** Run a test item from a trigger (it stops before
   every action), then Start it.

To report a bug or ask for a feature, type `/report` in the Assistant: it asks for what's needed,
shows you exactly what will be posted to this repo's issues, and files it when you click.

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
npm run dist       # the Windows installer, into dist/ (never published)
npm run release:check -- v1.2.3   # does this tag match package.json?
```

Node 22.13 or later is required. CI runs typecheck and tests on every PR and push to `main`.

## Release

1. Set the version: `npm version 2.0.0 --no-git-tag-version`. Commit it, then open and merge the PR.
2. Tag the merged commit on `main`: `git tag v2.0.0` and `git push origin v2.0.0`.
3. Watch Actions → Release. It checks the tag, typechecks, tests, builds and publishes the GitHub
   Release with the installer, blockmap and `latest.yml`. Installed apps pick it up within about
   6 hours.
4. To try the build without publishing, run Actions → Release → **Run workflow**. The installer is
   attached to the run as an artifact.
5. The first release from `2.0.0-dev.*`: dev builds don't update to it by themselves, so install it
   by hand once.
6. If a release fails after publishing: delete the release and the tag, fix, bump the version, and
   tag again. Never re-tag the same version once installs may have taken it.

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

## License

MIT, see [LICENSE](LICENSE). Third-party licenses: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
