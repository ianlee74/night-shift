# Changelog

All notable changes to Night Shift. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions are plain `X.Y.Z`. Add a line under `## [Unreleased]` for every change a user can see.

## [Unreleased]

- Projects → Summary: Recently finished shows each item's reference (issue/PR number, release tag, ticket number), linked to its source.

## [2.0.0]

The first public release.

### Added

- **Pipelines as graphs.** Draw triggers, steps and lines on a canvas; steps sort, build, write,
  watch, ask you, wait or join, and every write is an action step you can see.
- **Connectors** for a folder, Freshdesk, Slack, GitHub, Azure DevOps, email, MCP servers and the web.
- **AI providers**, with model choice and cost records.
- **Sample pipelines**, starting with the Folder summarizer.
- **Setup wizard** in the installer, with an AI programs page that checks for Claude Code and Codex
  and never installs them for you.
- **`ns` command line** for everything the app does, on your PATH after install.
- **winget**: each release is submitted to the Windows Package Manager.
- **Update Now**: installed apps check GitHub Releases and update on your say-so.
- **Trust gate**: new pipelines arrive stopped, test items stop before every action, and failed steps
  and approvals come to you.
- **Checked installer.** Every release is built, test-installed and uninstalled before it is
  published. The installer isn't code-signed yet, so Windows SmartScreen may warn about it.
- Project icons: **Choose icon…** / **Remove icon** in Projects → Settings, `ns project icon`. The icon shows on the project's card and in the side menu's project picker, and travels in the project export.
- TypeSafe.ai accounts show their prepaid credit left as a usage indicator (left panel, Accounts & models, `ns provider limits`), as a share of a new **Top-off amount (USD)** setting (default 25).
- Usage indicators turn black when a limit is reached, distinct from red at 90%.
- **Run pipelines headless**: `ns run <pipeline>…` starts Night Shift without its window (or attaches
  to a running one), starts the pipelines and shows a live terminal dashboard (plain event lines
  without a terminal, `--json` for NDJSON). `--only` holds every other pipeline for the session (a
  **Running only** banner with **Run all**, and `ns pipeline focus --clear`), `--detach` leaves it
  running, and `--until-idle` exits when the work is done (0 done, 1 failed, 4 waiting on you, a new
  exit code). Approvals stay with you. It works on Windows computers and virtual machines; Linux and
  macOS builds and containers wait for issue #141.
- **AI paused notice in the title bar**: when every AI account is paused by a usage limit or spend
  cap, the title bar shows **AI paused · resumes in …**, counting down to the earliest reset.
  Pressing it opens Accounts & models; **Lift the pause** clears it at once.
- **Icons on the New pipeline start tiles**: each way to start now has a large icon.
- **Export and import a project**: Settings → Projects → **Export…** writes the project, the
  pipelines you pick and the connections they use to one file with no secret values (refused if a
  setting looks like a key). **+ Import project…** walks through File, Project, Pipelines,
  Connections (use yours or make new), This computer, Review and Secrets; everything arrives
  stopped. `ns project export` and `ns project import`.
- **`/research` and a Research button for work items**: one AI call that looks into a work item and
  the problems it ran into (failed steps, AI errors, open questions, the source issue or PR), says
  what to do and offers the fixes Night Shift can do as buttons you confirm. Press **Research** in
  the item's side panel, or type `/research [work id]` (the open item without an id).
- **More on the Work page**: the list loads the newest 100 items, and **More** loads the next 100.
  Active and waiting items older than that are still listed. `work.list` and `work.ledger` take a
  `project` filter (and `work.ledger` an `active` one).
- **Pipeline diagrams in the Assistant**: a flow the Assistant or designer suggests is shown as a
  read-only sketch ("not saved · not checked", with Show as YAML and Enlarge); the Draft card draws
  each pipeline; and change buttons show the pipeline after the change with new and changed steps
  marked.
- **Reference on each work item**: the GitHub issue or PR number, release tag, Azure DevOps
  number or Freshdesk ticket shows as **Ref** on the Work page, approval cards, the item's header
  and `ns work list`. Search `ref:1234` (or `ns work list --ref 1234`) to find all work for it.
- **Folder organizer sample and website demo**: clear files move automatically; uncertain files ask
  for a destination. The website walkthrough shows Assistant setup, AI Decide, narration and
  optional captions.
- **Projects page and project log**: a Projects section in the side menu, with a Summary of the
  work done in each project (totals over a range, a breakdown by pipeline, recently finished
  items), a Log, and the project's settings. Pipelines write to the Log with a new **Write to the
  project log** action, like a notice to Discord or Slack. **Keep project log (days)** is in Data
  retention. `ns project log`, `log-write` and `summary`, and `/projects` in the Assistant.

### Changed

- **Assistant button**: the title-bar button that shows and hides the Assistant now has an Assistant icon (a speech bubble with a sparkle) instead of a sidebar icon.
- Project export is now a zip (`project.yaml` plus the icon): **Save as a file** and `ns project export` (which writes `<id>.night-shift-project.zip`, or `--out <file>`). Older `.yml` files still import. Scripts using `ns project export <id> > p.yml` should add `--yaml`.
- **New pipeline → Describe it to the Assistant**: **Open the Assistant** opens it full screen; importing
  the draft moves it back to the side panel and opens the new pipeline. Buttons that open a page also
  switch to the side panel.
- **Pipeline rows (Home and Pipelines)**: the description shows under the name, the "Running / Stopped"
  text is gone, and the dot shows the state (green running, amber paused, red stopped). **Pause** is
  disabled while a pipeline is stopped (row, canvas and **Pause all**).
- Project settings moved from Settings → Projects to Projects → Settings; old links still open them.
- Codex accounts use the newest compatible CLI by default and show its version and path in settings.

### Fixed

- The "On a rerun, hide what the last run posted" and "Take it away instead" checkboxes now sit before their text.
