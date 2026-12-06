# Night Shift 2

A Windows desktop work coordinator (Electron).

- **Connectors** bring work in from places like a folder, Freshdesk, Slack, GitHub, any MCP server
  or the web.
- **Workers** do the work: triage, builders, outlets and monitors.
- **Pipelines** tie them together.
- Night Shift owns the queue, routing, the AI providers and model choice, cost records, and the
  people-in-the-loop.

Workers never talk to an AI themselves, and they reach only the connectors they're granted.

- [docs/USER-GUIDE.md](docs/USER-GUIDE.md): the user guide. The app shows it under Help, `ns guide`
  prints it, and the Assistant's AI reads it. Keep it up to date with every change (see
  [CLAUDE.md](CLAUDE.md)).
- [docs/SPEC.md](docs/SPEC.md): how it works.
- [docs/WRITING-MODULES.md](docs/WRITING-MODULES.md): add a connector, worker or provider.
- [docs/PLAN.md](docs/PLAN.md): the design and what's still planned.

Night Shift 1, the GitHub-only web daemon, is kept under `legacy/` for reference.

## Use

1. Install from `Night Shift Setup <version>.exe`. It's a per-user install and needs no admin
   rights. It adds `ns` to your PATH.
2. On first start, add a provider: Claude Code signed in locally, or an API key for Claude Code,
   the Anthropic API, OpenAI or TypeSafe.ai.
3. Add a pipeline from a template, or import Night Shift 1 projects. **New pipelines start with
   automation off.** Review them, then turn automation on.

Everything in the app is also available from the CLI. Run `ns help` for the list, or
`ns call <command> [json]` for any app command. For example:

```powershell
ns status
ns work list
ns needs list
ns approve <id>
ns pause
ns start
ns stop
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
npm run e2e        # build, then drive the app with Playwright: a file crosses the Flow page
npm run ns -- status   # the CLI against the running dev app
npm run dist       # the Windows installer, into dist/ (never published from here)
```

Data lives in one of these folders:
- `%LOCALAPPDATA%\night-shift-2`;
- `night-shift-2-dev` for unpackaged runs;
- `NIGHT_SHIFT_HOME`, when it's set. A home set this way gets its own pipe and instance lock, so
  it runs alongside the normal app.

The CLI talks to the app over a local named pipe, using the install token in that folder.
