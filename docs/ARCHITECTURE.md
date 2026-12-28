# Architecture

Night Shift is a Windows desktop app (Electron). This page is the overview; every section links to
the part of [SPEC.md](SPEC.md) that describes the code in full.

```mermaid
flowchart LR
  subgraph Electron
    R["Renderer<br/>React, sandboxed"] <--> P["preload<br/>window.nightShift"]
    P <--> M["Main<br/>window, secrets via safeStorage,<br/>updater, notifications"]
    M <--> H
    subgraph H["Host (utilityProcess)"]
      S[("Store<br/>SQLite")]
      REG["Modules registry"]
      E["Engine"]
      CT["Command table"]
      PS["Pipe server"]
      E --- S
      E --- REG
      CT --- E
      PS --- CT
    end
  end
  CLI["ns CLI"] -- named pipe --> PS
  REG --> C["Connectors"]
  REG --> PR["Providers"]
  REG --> F["Sandboxed function runner<br/>src/sandbox/fn-runner.mjs"]
  PR --> A["Agent runs<br/>Claude Code or Codex processes"]
  A --> B["MCP bridge<br/>src/bridge"]
  B -- connector tools --> H
```

An item's path through a pipeline:

```mermaid
flowchart LR
  T["Trigger<br/>an item arrives"] --> S1["Step<br/>sort, build, watch…"]
  S1 -- line --> Q["Ask me<br/>you decide"]
  Q -- "save" --> X["Action<br/>the only step that writes"]
  Q -- "skip" --> D["Done"]
  X --> D
```

## Processes

Main may run without a window (`Night Shift.exe --headless`, started by `ns run`): the engine, the
pipe and the secrets are the same, with no renderer and no updater.

The renderer shows the UI and has no direct access to the machine; it talks to Main through the
preload bridge, `window.nightShift`. Main owns the window, the secrets (encrypted with Electron's
safeStorage), the updater and Windows notifications. The engine and the store run in the host, a
utility process that Main starts. The `ns` command reaches the host over a named pipe, with the
install token kept in the home folder. See [SPEC §8](SPEC.md#8-processes-cli-and-security).

## Data and the home folder

Everything lives on this machine, under one home folder: `%LOCALAPPDATA%\night-shift` for the
installed app, `night-shift-dev` for development builds, or the folder in `NIGHT_SHIFT_HOME`. (Up to
v2.0.8 the names ended in `-2`; the app moves an old home at its next start and leaves a link at the
old name.) The store is SQLite. See [SPEC §8](SPEC.md#8-processes-cli-and-security) and
[§1](SPEC.md#1-model).

## Modules

Connectors reach systems, functions do one thing in a pipeline step, and providers are AI backends.
Built-ins ship with the app; extra ones load from `<home>/modules` once you trust them. Functions
run in a sandboxed runner. See [SPEC §3](SPEC.md#3-modules-and-the-sdk), and
[WRITING-MODULES.md](WRITING-MODULES.md) or the tutorial
[Write your first connector](tutorials/first-connector.md) to write one.

## The website

`site/` and `scripts/site/` build the static website (Home, Samples, Guide) with `npm run site`. The
Guide comes from `docs/USER-GUIDE.md` and the Samples from `samples/*.yaml`; `pages.yml` deploys it to
GitHub Pages. Each sample page draws its pipeline as an SVG diagram at build time
(`scripts/site/diagram.ts`), reusing the editor's geometry (`src/renderer/pages/pipeline/geometry.ts`).

## Pipelines and the engine

A pipeline is a graph: triggers bring items in, steps each do one thing, and lines carry an item
from a step's output to the next step. The engine owns the queue, retries and restarts. See
[SPEC §2](SPEC.md#2-pipelines-and-runs) and [PIPELINE-GRAPHS.md](PIPELINE-GRAPHS.md). What every step
must do when things go wrong is in [STEP-STANDARD.md](STEP-STANDARD.md). Triggers on
one connection share their upstream calls through a per-connection shared-call service in the
gateway (`ctx.shared`), so identical reads and merged GitHub searches are made once.

## AI providers and routing

Night Shift picks the provider and model for each AI call, records tokens and cost, keeps
transcripts, and moves work to the next account (or holds it) when a budget or usage limit is
reached or a provider is down. Agent runs are Claude Code or Codex processes that reach connector
tools through the MCP bridge. See
[SPEC §4](SPEC.md#4-ai).

## Security boundaries

- Secrets never reach the renderer or the CLI.
- AI steps only read. Every write is an action step you can see on the canvas, usually with an
  Ask me before it.
- A step can use only the connections it is granted, and a read grant can't call a write tool.
- AI calls go only to the project's AI accounts, when it lists any.

See [SPEC §1](SPEC.md#1-model), [§8](SPEC.md#8-processes-cli-and-security) and
[SECURITY.md](../SECURITY.md).
