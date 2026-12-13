# Night Shift

Website: https://ianlee74.github.io/night-shift/

A Windows desktop app that watches where work arrives (a folder, email, Slack, Freshdesk, GitHub,
Azure DevOps, MCP servers, the web), runs it through pipelines of AI and action steps, and asks you
before anything is written.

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

## Today: a single-user Windows app

One person installs Night Shift on their Windows PC and runs it for the team. It can run without its
window (`ns run`), but it's still a single-user app. macOS and Linux aren't supported yet: see
[issue #141](https://github.com/ianlee74/night-shift/issues/141).

## Install

Download `Night-Shift-Setup-<version>.exe` from the
[latest release](https://github.com/ianlee74/night-shift/releases/latest) and run it. It's a short
wizard for a per-user install that needs no admin rights. Its **AI programs** page checks whether
Claude Code and Codex are installed and shows how to install them; both are optional, and Night
Shift never installs them for you. The installer isn't code-signed yet, so Windows SmartScreen may
warn that it doesn't know the publisher: press **More info**, then **Run anyway**. Using a
subscription sign-in through Night Shift: see
[docs/VENDOR-TERMS.md](docs/VENDOR-TERMS.md). More in the user guide's
[Install](docs/USER-GUIDE.md#install).

## Your first pipeline

Add a provider (Claude Code signed in on this computer is easiest). Then Pipelines → New pipeline →
Start from a sample → **Folder summarizer**, and choose a small folder to watch. New pipelines arrive
stopped: run a test item (it stops before every action), then press **Start**. The step-by-step
version for people who aren't developers is the [quick start](docs/QUICKSTART.md).

## Documentation

| For | Read |
| --- | --- |
| Using Night Shift | [Quick start](docs/QUICKSTART.md), [User guide](docs/USER-GUIDE.md) (also under Help in the app and `ns guide`) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md), [Architecture](docs/ARCHITECTURE.md), [SPEC](docs/SPEC.md), [Pipeline graphs](docs/PIPELINE-GRAPHS.md), [Writing modules](docs/WRITING-MODULES.md), [Tutorial: your first connector](docs/tutorials/first-connector.md), [GitHub](docs/GITHUB.md), [Azure DevOps](docs/AZURE-DEVOPS.md), [Samples](samples/README.md) |
| Maintaining | [Releasing](docs/RELEASING.md) |
| Policies | [SECURITY.md](SECURITY.md), [Code of conduct](CODE_OF_CONDUCT.md), [Vendor terms](docs/VENDOR-TERMS.md) |

## Command line

Everything in the app is also available from the CLI. Run `ns help` for the list, or
`ns call <command> [json]` for any app command. For example:

```powershell
ns status
ns work list
ns needs list
ns approve <id>
ns pipeline test <id> "a title" --body "..."
ns pipeline start <id>
```

Exit codes: 0 OK, 1 error, 2 not allowed, 3 not running.

## Reporting bugs and security issues

Type `/report` in the Assistant: it asks for what's needed, shows you exactly what will be posted to
this repo's issues, and files it when you click. Or open a
[GitHub issue](https://github.com/ianlee74/night-shift/issues). To report a vulnerability privately,
see [SECURITY.md](SECURITY.md). Questions and ideas: [Discussions](https://github.com/ianlee74/night-shift/discussions).

## Release

The patch version goes up by itself on every merge to `main`; it never releases anything. Add notes
to [CHANGELOG.md](CHANGELOG.md) under `## [Unreleased]`. To release, run `npm run release:prepare`,
merge that PR, then push the tag `vX.Y.Z` on its merge commit: the Release workflow signs, checks
and publishes the installer. Never re-tag a version. Dev builds (`2.0.0-dev.*`) don't update to a release by
themselves: install it by hand once. Re-record the [website demo](docs/WEBSITE-DEMO.md) for each
release before merging. The full steps are in [docs/RELEASING.md](docs/RELEASING.md).

## License

MIT, see [LICENSE](LICENSE). Third-party licenses: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
