# Night Shift 2

A desktop work coordinator (Electron). Connectors bring work in, workers (triage, builders, outlets,
monitors) do it, and Night Shift owns the queue, routing, AI providers and the people-in-the-loop.
See [docs/PLAN.md](docs/PLAN.md) for the design.

Status: milestone 1 (shell). The engine host, IPC command table, push topics, the `ns` pipe CLI and
`node:sqlite` storage work; pages arrive in later milestones. Night Shift 1 (the web daemon) is kept
under `legacy/` for reference.

## Develop

```powershell
npm install
npm run dev        # Electron with hot reload
npm run app        # build, then run the built app
npm run typecheck
npm test
npm run ns -- status   # CLI against the running dev app
```

Data lives in `%LOCALAPPDATA%\night-shift-2` (`night-shift-2-dev` for unpackaged runs), or
`NIGHT_SHIFT_HOME` when set. The CLI talks to the app over a local named pipe with the install token
in that folder; exit codes are 0 ok, 1 error, 2 not allowed, 3 not running.
