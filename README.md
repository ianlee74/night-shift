# Night Shift

A local daemon that triages, implements and merges GitHub issues by running Claude Code on your own
sign-in. Design: [docs/SPEC.md](docs/SPEC.md). Moving Reckless Realms over:
[docs/cutover-reckless-realms.md](docs/cutover-reckless-realms.md).

**Status:** the triage, implementation and pull-request jobs, release notes, the action API and the
UI are built and tested end to end against fakes; the GitHub read paths were checked against live repos. Nothing has written to a real repo or run a real `claude` worker yet. Automation is
off per project until you turn it on.

- **Jobs:** triage, implementation (questions, resume, slices, usage-limit pause) and pull requests
  (merge gate, creator-first merging and conflict resolution, `[skip ci]` batching, release notes).
- **Coordination:** claims are comments on the issue or PR, posted by the app, earliest live claim
  wins. Several instances can share a project. There is no shared database.
- **UI:** Overview, Needs you, Pull requests, Run history and run detail (stop, send a message,
  transcript), Project settings (automation, per-job pause, YAML by PR, labels, release-note
  workflow and webhook secret) and App settings.
- **Secrets:** the app never stores the GitHub token, Claude sign-in or the webhook. The webhook is
  a repo Actions secret, posted through a workflow.

## Setup

Needs Node 22 or later, `gh` (signed in) and `claude` (signed in), and the `github-automation`
plugin installed for `claude`.

```powershell
cd apps/night-shift
npm install
npm run build
```

## Use

```powershell
node dist/cli.js add-project --repo owner/name --checkout C:\path\to\checkout
node dist/cli.js doctor
node dist/cli.js start
node dist/cli.js open      # prints the UI address with this machine's token
node dist/cli.js status
node dist/cli.js adopt owner/name --list   # work started before Night Shift
node dist/cli.js stop
```

The project's shared config is `.nightshift/project.yaml` on the primary repo's default branch.
Until that exists, pass `--config <file>` to `add-project` to use a local copy, for example
[examples/reckless-realms.project.yaml](examples/reckless-realms.project.yaml).

App settings, the database, the install token and the log live in `%LOCALAPPDATA%\night-shift`
(Windows), `~/Library/Application Support/night-shift` (macOS) or
`~/.local/share/night-shift` (Linux). Set `NIGHTSHIFT_HOME` to use another folder.

## Develop

```powershell
npm test            # unit and flow tests (fake GitHub and runner)
npm run typecheck
npm run dev:ui      # Vite dev server, proxies /api to a running daemon
```
