# Night Shift 2

A desktop work coordinator (Electron). Connectors bring work in, workers (triage, builders, outlets,
monitors) do it, and Night Shift owns the queue, routing, AI providers and the people-in-the-loop.
See [docs/PLAN.md](docs/PLAN.md) for the design.

Status: milestone 4. The engine, the Claude Code provider with its MCP bridge, and the first
end-to-end path work: the **folder** connector, the generic triage worker ("Folder intake" preset),
the document builder, the file outlet, the "Folder to documents" template (command
`template.apply`), and a thin **Flow** page with live counts. Other pages arrive in later
milestones. Night Shift 1 (the web daemon) is kept under `legacy/` for reference.

## Develop

```powershell
npm install
npm run dev        # Electron with hot reload
npm run app        # build, then run the built app
npm run typecheck
npm test
npm run e2e        # build, then drive the app with Playwright: a file crosses the Flow page
npm run ns -- status   # CLI against the running dev app
```

Data lives in `%LOCALAPPDATA%\night-shift-2` (`night-shift-2-dev` for unpackaged runs), or
`NIGHT_SHIFT_HOME` when set. The CLI talks to the app over a local named pipe with the install token
in that folder; exit codes are 0 ok, 1 error, 2 not allowed, 3 not running.
