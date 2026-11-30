# Night Shift

A local daemon that triages, implements and merges GitHub issues by running Claude Code on your own
sign-in. Design: [docs/SPEC.md](docs/SPEC.md). Moving Reckless Realms over:
[docs/cutover-reckless-realms.md](docs/cutover-reckless-realms.md).

**Status:** the triage, implementation and pull-request jobs, release notes, the action API and the
UI are built and tested end to end against fakes. The GitHub read paths were checked against live
repos, and a real `claude` run and resume worked through the runner. Nothing has written to a real
repo, and no real worker has run the skills yet. Automation is off per project until you turn it on.

- **Jobs:** triage, implementation (questions, resume, slices, usage-limit pause) and pull requests
  (merge gate, creator-first merging and conflict resolution, `[skip ci]` batching, release notes).
- **Coordination:** claims are comments on the issue or PR, posted by the app, earliest live claim
  wins. Several instances can share a project. There is no shared database.
- **UI:** Overview (each queue in order: reorder it, or start a ticket now past the cap), Needs you, Pull requests, Run history and run detail (stop, send a message,
  transcript), Project settings (automation, per-job pause, YAML by PR, labels, release-note
  workflow and webhook secret) and App settings.
- **Labels:** only the project's own, all optional: `needs_triage`, `ready`, `question` (added
  while a ticket waits on a person) and `manual_review`. Night Shift has no labels of its own; its
  bookkeeping is in hidden `<!-- nightshift:… -->` comment markers.
- **Work folders:** each run gets `<home>/worktrees/<project>/<run id>/` with a worktree per repo it
  changes. Shared checkouts are only ever fast-forwarded, by the app. Workers open draft PRs; a
  ticket's PRs are marked ready together.
- **Handoff:** an interactive session can pass a ticket to Night Shift by pushing its branch and
  posting a `nightshift:handoff` marker (see SPEC §13).
- **Secrets:** the app never stores the GitHub token, Claude sign-in or the webhook. The webhook is
  a repo Actions secret, posted through a workflow.

## Setup

Needs Node 22 or later, `gh` (signed in) and `claude` (signed in). Runs load the app's own copies
of the `github-automation` and `sdlc` plugins, so they need no install; plugins a project lists
under `plugins:` must be installed for `claude`.

```powershell
cd apps/night-shift
npm install
npm run build
```

## Use

`npm link` puts the CLI on your path as `ns`; otherwise use `node dist/cli.js`.

```powershell
node dist/cli.js add-project --repo owner/name --checkout C:\path\to\checkout
node dist/cli.js doctor
node dist/cli.js start
node dist/cli.js open      # opens the UI in your default browser (--print: just print the address)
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
