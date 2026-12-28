# Night Shift: pipelines as graphs (design)

Status: the design behind the graph engine, which is built; [SPEC.md](SPEC.md) describes the code
as it is. The open points at the end are still to decide. Points marked *(proposed)* weren't
decided and are open to change.

## Why

The stage engine moved every item through fixed stages: intake → triage → builder → outlet →
monitor. That is too rigid. Real work branches (a Slack mention may be a joke, a bug or nonsense),
loops (rework), fans out (reply on Slack and send an email), and reuses the same work from
different paths (bugs and features both need "implement a change"). Workers are also configured in
Settings, which ties generic settings to one pipeline's needs.

The new model: **a pipeline is a graph of small steps, each doing one thing, joined by lines you
draw.** Each step has named outputs, and any output can point at any step.

## Concepts

| Thing | What it is |
|---|---|
| **Pipeline** | A graph: one or more triggers, steps, and edges. It has one Start/Stop. |
| **Step** | One function with its config, placed on the graph. It has named outputs. |
| **Edge** | A line from one step's output to another step. |
| **Sub-pipeline** | A named marker. Outputs sent to it show a tag instead of a line; it leads on to the step(s) it starts at. Items run as if the lines were drawn (#250). One marked `when: cancelled` is the **When cancelled** path: nothing is sent to it, and its actions run after the undo when an item is cancelled. |
| **Item** | One unit of work (a Slack message, an issue). It carries **fields** that steps write and read. |
| **Run** | One item's trip through the graph. It can have several active **branches**. |
| **Preset** | A saved, configured step in the library (like today's workers). Placing one copies it. |
| **Function** | What a step does: built in, or from an installed module. |

## Step kinds

| Kind | Does | Outputs |
|---|---|---|
| **Trigger** | Makes items: a connector event (Slack mention, new GitHub issue, email, folder file) or a **schedule**. | (the item) |
| **Decide** (`decision`) | Decides where the item goes. The method is **AI** (an LLM prompt picks an output), **AI Decision Maker** (a classifier such as Jev picks one), **code** (a function), or **rule** (an inline condition). There's no separate if/gate step. | Named by you: `joke`, `bug`, `yes`, `visit limit exceeded`... |
| **Build** (shown as **AI Work**; `kind: build`) | Makes something with AI: text from a prompt, or an agent run in a workspace. **It writes nothing outside its workspace.** | `done` by default; may declare more *(proposed)*. |
| **Action** | One connector write: Slack reply, create issue, comment, close issue, open PR, send email, **Reply to source**. | `done` by default; may declare more (e.g. `created`, `similar exists`). |
| **Monitor** | Waits on something outside, checking on an interval, until a condition picks an output. Holds the item while it waits. | Named by you: `merged`, `changes asked`, `closed`. |
| **Ask me** | Puts a question or an approval to you; waits for the answer. Replaces the builder's verify setting: a "Check it" Ask me after a build can show option buttons for a `questions` field (settings `questions` and `goOn`; it writes `answers`) and shows the diff, checklist and preview, a chat into the build's session, and Open in Claude Code. | Your choices: `approved`, `changes`, `later`... |
| **Join** | Waits until **every** incoming branch of the run reaches it, then continues as one. | `done` |
| **Wait** | Delays the item for a time or until a time. | `done` |

**Every step except a trigger also has two built-in outputs, `error` and `needs you`**, so a step
never guesses or gets stuck. An error is raised after the step's retries are used up
*(proposed)*. Wire them
like any other output; left unwired, the item goes to the Needs you list with the reason.

**Reply to source** is a built-in action that answers wherever the item came from: in the Slack
thread, as a comment on the GitHub issue, or by email to the sender. One pipeline can take
items from several triggers without checking the source before every reply.

**React to source** is its sibling: it adds (or removes) an emoji reaction on the message the item
came from, e.g. `eyes` on pickup and `white_check_mark` when done. Slack is the one connector that
takes it today.

## Item fields

- Triggers declare the fields they make (`text`, `user`, `thread`, `repo`, `number`...).
- Every step **declares the fields it writes**, with a type: `severity: low | medium | high |
  critical`, `duplicate_of: issue`, `pr: url`. AI steps get the declared fields as their output
  schema.
- Prompts, questions and action inputs read fields with `{{field}}` (single braces are plain
  text); rules name fields directly. The editor autocompletes them and
  flags a field that nothing upstream writes, or a rule comparing a field to a value it can't hold.
- Code Decide steps and code functions run **sandboxed**: they get the item's fields they declare they
  read, and return outputs and fields. No network, files or connectors. The code is written by
  the assistant or the pipeline designer, or comes from an installed module.

## Running

- **Fan-out:** an output wired to several steps starts a branch for each. The run ends when every
  branch has ended.
- **Join** waits for all of its incoming branches.
- **Cycles are allowed** (Decide → Decide, rework loops). Night Shift counts visits per step per
  run, and a rule Decide step reads them (`visits(Implement) < 3`). Loop limits are designed by you as a
  Decide step output (for example `visit limit exceeded` → Ask me), not built-in caps.
- **Leases, retries and resuming sessions** work as today (SPEC §2): a step's result applies only
  if its run still holds the lease, failures wait and retry, and an agent build resumes its own
  session after a retry or a rework. A step interrupted by a restart carries on by itself; only an
  action that may have written something, or a step behind three crashes in a row, asks (Retry /
  Stop branch).
- **Echo guard:** what a pipeline's own action made (a reply, an issue, a file it wrote, appended
  to, moved or copied in a watched folder) is never taken in by that pipeline's triggers.
- **Cancel undoes the whole run**, every branch: the running steps stop, then each Action's
  recorded undo runs, newest first. What can't be undone (a sent email, a merged PR) is listed.
  There's no per-branch cancel.
- **Editing a running pipeline:** edits go live at once. Every run is pinned to the graph version
  it started on and finishes there; new items use the new graph. **Retry from…** is the one way to
  move a running or failed item to the current graph: it re-pins the item and starts again from a
  step you pick.
- **Testing:** any step can be set to **pause before this step**: items stop there until you
  release them (one at a time or all *(proposed)*). A trigger has **Run a test item**, which
  takes sample input you type or one of its recent items *(proposed)*.
- **Turning a step off:** any step except Ask me and Join can be turned off (`disabled`). Items
  skip it when it has one output of its own, and otherwise wait in Needs you to pick an output.
  It is part of the graph, so toggling it makes a new version. The canvas draws a read-only,
  unsaved bypass line for skip steps (`bypass.ts`) from each source to where items go next; it
  follows the engine's `targets` for the step's one output.
- New and imported pipelines arrive stopped (unchanged).

## Triggers

- **Connector triggers** make an item per event.
- **AI triggers** (`kind: ai`) run on a schedule's timing, ask AI a prompt and make one item per
  row of the answer (title, body and the fields they declare). They look nothing up; the cost is
  recorded against the pipeline.
- **Schedule triggers** run a query on an interval or a cron-like schedule (every 10 minutes,
  weekdays at 8:00) and make an item per result, for example "PRs open over 3 days". A schedule
  trigger has a **key** (the PR number). **No new item is made for a key that already has an open
  run**, so the same work is never repeated. Its `repeat` setting says what happens when the key
  matches again after its run ended (below).
- A trigger skips anything its own pipeline created, so a pipeline never feeds itself. Another
  pipeline's trigger does see it: a Slack pipeline that creates GitHub issues hands work to a
  GitHub pipeline that way.
- Several triggers can feed one pipeline. There's no direct pipeline-to-pipeline hand-off.

## AI and models

- Every place AI is used (an AI Decide step, an AI Work step, an agent run) has a **model class** (a job in Settings → AI, with its fallbacks) and a **model** choice tried before it: a specific
  provider and model, or **Auto** (the default), where the app picks using today's routing (SPEC §4, model
  routing), failover and usage-limit handling.
- The AI gateway, providers, failover, the MCP bridge and grants carry over unchanged. Grants
  move from workers to steps: an AI Decide step or AI Work step lists the connectors it may read, and only
  Actions write.

## Logging and cost

Everything a step does is recorded so runs can be reviewed and pipelines tuned for performance
and cost.

- **Every step execution** records:
  - its inputs (the fields it read, its resolved config and prompt);
  - its outputs (the output taken, the fields written);
  - start, end, duration, retries, and the graph version.
- **Every AI call** also records:
  - **the complete request** sent: system prompt, messages, tools offered, schema, model,
    settings;
  - **the complete response**: content, tool calls, stop reason;
  - tokens and the cost of that call.
- **Agent runs** record every turn and every tool call with its input and result (today's
  transcripts, linked to the step).
- **Every connector call** (from Actions and from granted reads) records its input, result and
  duration.
- **Secrets are never logged.** Values from Settings are replaced with `[secret]` before writing (`scrub`), an error before it becomes `{{error}}`.
- **Cost is measured per step.** The canvas and a step's inspector show the average and 90th
  percentile cost and time per run of that step; the pipeline shows the average cost per
  finished run. There are no per-step or per-run cost caps. Budgets in Settings (app, pipeline,
  provider) stay; the per-item cost ceiling (`budget.itemUsd`, a pipeline's `itemBudgetUsd`) goes
  *(proposed: follows from "no per-run caps")*.
- The item's page shows the run as a timeline. Clicking a step opens its record, with the full AI
  request and response.

## Settings

Settings hold only things that are generic across projects and pipelines:
- **Connections:** accounts and credentials, each with a guided setup.
- **AI providers and models:** providers, the model list, and what Auto prefers.
- **Budgets.**
- **Machine limits:** how many steps run at once. (How many items a pipeline works on at once is the
  pipeline's own `maxItems`.)
- **Modules:** installed functions, connector types and step kinds.
- **Step presets:** the library of saved steps.

Workers, routes, stages and the builder verify setting go away. A notice is an Action step, so
the pipeline notify rules go too. *Proposed:* the app-wide notification rules, the worker `cap`
and the per-stage expected times also go (times are replaced by per-step averages). Desktop
notifications for Needs you and failures stay as app behaviour.

## Presets and modules

- A **preset** is a configured step saved to the library ("App A triage", "Claude Code
  implementer"). Placing it copies it into the pipeline. If the preset changes later, the step
  shows **Update from preset** with the differences. Nothing updates silently.
- A **module** adds functions: a code Decide function, an Action (a connector write with its undo),
  a Monitor check, a trigger, or a Build. Each function declares its kind, config schema, the fields
  it reads and writes, and its outputs. [WRITING-MODULES.md](WRITING-MODULES.md) gets rewritten
  for this.

## UI

- **The pipeline canvas is the main view**, with **Edit** and **Live** modes:
  - **Edit:** a palette of step kinds and presets, drawing edges from outputs, and an inspector for
    the selected step's config, fields and outputs.
  - **Live:** the same graph with counts on each step (running in green, waiting, needs you), recent
    throughput on edges, and the selected step's items, time and cost in the inspector.
  - It replaces Home's pipelines × stages map and the old Flow page.
  - A canvas shows one pipeline. The app opens on the **Overview**, one row per pipeline (see
    below); a row opens its canvas.
- **Work** stays: a list of all items across pipelines, with search and filters, because finding
  one item on a canvas is hard. An item's page shows its run on a small copy of the graph and its
  timeline.
- **Needs you** lists Ask me steps and unwired `needs you` and `error` outputs.
- The assistant and the dark default stay as decided in the UI redesign.

## Pipeline files

Pipelines export and import as YAML: triggers, steps (kind, function, config, fields, outputs),
and edges. Secrets are listed by name, never value. The `night-shift-pipeline` skill is rewritten
to design graphs. Existing stage-engine pipelines aren't converted: we start fresh.

A short example (part of the `ask-the-bot` sample in `samples/ask-the-bot.yaml`; the whole file is
in the skill's catalog):

```yaml
nightShift: 3
pipelines:
  - id: ask-the-bot
    name: Ask the bot
    triggers:
      - { id: slack, name: "Slack #ask-bot", kind: connector, connector: slack, query: { channels: ["#ask-bot"] }, x: 0, y: 220 }
    steps:
      - id: what
        name: What is it?
        kind: decision
        method: ai
        prompt: "Someone asked the bot in Slack: {{body}}\n\nIs it a request for a joke, a bug report, a feature idea, or something else?"
        outputs: [joke, bug, feature, other]
        x: 240
        y: 220
      - id: cant-help
        name: Sorry
        kind: action
        function: reply-to-source
        input: { text: "Sorry, I don't know what to do with this." }
        x: 720
        y: 110
      - id: app-a-kind
        name: App A triage
        kind: decision
        method: ai
        grants: [{ connector: github }]
        prompt: "This is about App A: {{title}}\n{{body}}\n\nIs it a bug, a feature, or already reported? Rate how severe it is."
        outputs: [bug, feature, already reported]
        writes:
          severity: { enum: [low, medium, high, critical] }
          duplicate_of: text
        x: 720
        y: 440
      - id: severe
        name: Severe?
        kind: decision
        method: rule
        rules: [{ if: "severity in ['high', 'critical']", then: "fix now" }]
        else: backlog
        x: 960
        y: 330
    edges:
      - { from: slack, to: what }
      - { from: what, output: other, to: cant-help }
      - { from: app-a-kind, output: bug, to: severe }
```

Grants on AI steps are always read-only: `access` can only be `read`, and a grant without it reads.

## Decided after the first draft

- **Log retention:** full step and AI-call records are kept for `retention.logDays` days (default
  30, 0 keeps them). Cost, timing and the run's path are kept forever.
- **Echo loops are avoided:** a trigger skips anything its own pipeline created (an issue made by
  an Action in the same pipeline). Handing work on is done with a second pipeline.
- **Schedule keys after a run ends:** the trigger has a `repeat` setting: `cooldown` (a key may
  fire again after N minutes) or `needs-you` (a key that matches again goes to Needs you instead).
- **Join** has a mode: `active` (wait for the branches still running) or `all` (every incoming
  edge must arrive). In `all` mode, when a branch can no longer arrive (it ended elsewhere), the Join
  takes its `incomplete` output.
- **A failed branch stops the others into its Join** (decided 2026-12-23, for every Join, existing
  pipelines included), so one outage gives one error, not one per branch. `onFailure: continue` turns
  it off for a Join. The rules are in [STEP-STANDARD.md](STEP-STANDARD.md).
- **No parallel writes:** two branches that can run at once may not write the same field. The
  editor flags it and a pipeline with such a clash can't be started.
- **Reply to source:** a trigger says whether its items can be replied to (`replyable`). Reply to
  source is offered only when every trigger that can reach it is replyable. React to source
  likewise needs every trigger that can reach it to be `reactable`.
- **Ask me** always goes to the app's owner (Settings → App: owner name and where notices go).
  Asking anyone else is an ordinary Action that names them.
- **Overview:** a simple list, one row per pipeline: name, Start/Stop, a strip that pulses when a
  run starts and ends, items in flight, needs you, today's runs and average cost. Clicking a row
  opens that pipeline's canvas.

## Open questions

- **GitHub and Azure DevOps flows:** done as graph pieces (both are code hosts with the same tools, so the same pieces work on either; see [AZURE-DEVOPS.md](AZURE-DEVOPS.md)): agent builds in a git worktree, the `git-push`
  function, `create_pr`/comment/label tools as Actions, and a Monitor on `get_pr` (see
  [GITHUB.md](GITHUB.md) and the `ask-the-bot` and `stuck-prs` examples). Presets for them in the
  library are still to do.

## Build progress (implementation while Ian was away)

**Built**

- `src/core/graph.ts` (schemas), `rules.ts` (safe rule language and `{{field}}` templates),
  `validate.ts` (graph checks), `runs.ts` (versions, branches, step runs, full logs, trigger
  state), migration 7 in `store.ts` (additive; old config kinds renamed `legacy-*`, nothing dropped).
- `src/core/engine.ts` rewritten as the graph engine: triggers (connector intake with echo guard and
  changed-item rule; schedules every N seconds or at times, optional read tool, filter, key,
  cooldown or needs-you repeat), branches with tokens, fan-out, Join (active/all/incomplete),
  visits, retries then `error`, `needs you`, Ask me (choice is the output, the note becomes
  `feedback`), Wait, Monitor loops, pause-before and release, test items, cancel with undo of the
  whole run, version pinning, provider holds, full logging (step input/output, AI request and
  response, tool calls, cost per step), log retention, Ask me chat/preview/open session.
- Step functions replace worker modules (`FunctionModule` in the SDK, `registry.functions`);
  `src/workers/*` removed. Built-in actions `reply-to-source`, `git-push` and `mark-blocked`; agent builds can use a
  git worktree (`src/core/git-workspace.ts`, ported from the code builder).
- Connectors: `replyable` + `reply()` for Slack, GitHub, Azure DevOps and Freshdesk; write tools declare
  `creates` and `undo` (GitHub create_issue/create_pr/comment, Slack reply/post, Freshdesk note).
- `test/graph-engine.test.ts`: the Slack example end to end and each running rule above.

**Decided while you were away** (easy to change)

- Test items stop before every Action until released, so trying a pipeline never writes by surprise.
- `Start now` / an answer only lets an item run while its pipeline is stopped; the global pause, a paused
  project, a focus (`ns run --only`) and the machine cap still apply. A pipeline's own pause only
  stops intake, so its items (and Start now and test items) run.
- A module function used by an Action or Monitor must list its outputs on the step (the editor
  copies them when placing it); the checker says when one is missing.
- Agent builds in a git worktree get the old builder's tools by default (read, edit, git
  status/diff/log/add/commit; no push). Other agent builds get Read/Glob/Grep/Edit/Write.
- An agent build that can choose extra outputs says so with a last line `OUTPUT: <name>`.
- Items made by the old engine that were still open are closed (cancelled, history kept) at start.
- Dropped with the old engine: external claims (claim/renew/release), `answerFrom`, dry-run
  triage, pipeline notify rules, per-item cost ceilings, PR maintenance intake (base merge).

- Host commands and `ns` CLI moved to graphs: `pipeline.check/start/stop/live/overview/test-item`,
  `work.step/release`, `ask.*` (was `verify.*`), presets, `function.list`, `example.list`,
  `owner.*`, `retention.*` with `logDays`. `pipeline.put` saves drafts and stops a pipeline with
  errors. Import takes `nightShift: 2` only (now 3, with format 2 files upgraded on import) and checks a file's pipelines against its own
  connections too. Worker, template, notifications, `import.nightshift1` and `flow.graph` commands
  are gone. The design chat and the skill catalog now speak graphs.
- An Action running when Night Shift stopped runs again on its own only when a repeat is safe
  (SPEC §2, Restarts); otherwise its branch asks you (Retry / Stop branch), since it may already
  have written.
- Answering an Ask me is refused while a chat reply to its build session is still coming.
- Tests: old tests of kept behaviour ported onto graph steps (failover, budget stop, sign-in holds,
  provider and bridge, connectors, projects, project pause and pipeline pause, retention incl. log retention, design
  chat, Ask me chat, reports); tests of removed concepts deleted. `test/e2e-ask-the-bot.test.ts`
  imports both examples through the commands into a scratch home and drives every lane (joke, sorry,
  App B ticket, fix in a real git worktree with a rework round and push to a local origin, PR, the
  GitHub duplicate lane; the weekday stuck-PR schedule). Typecheck and all tests green.

**Also dropped** (since the list above): per-item cost ceiling (`budget.itemUsd`; it could only hold
an item silently), worker prompt history and prompt files, a pipeline's per-connector `uses`
(the gateway's `useOf`/`forPipeline` is now unused), stage time statistics per pipeline
(`pipeline.times`).

**UI (built after the engine)**

- Home: one row per pipeline from `pipeline.overview` (description, a state dot, Start/Stop, Pause, a strip of the last hour that
  pulses, in flight, needs you, today, average cost); a row opens the canvas.
- Pipelines: the list plus a New pipeline wizard (describe it to the Assistant, example, empty, copy, import). The canvas
  (`pipeline/GraphCanvas.tsx`) draws triggers and steps at their x/y with a port per output and
  lines between them (`pipeline/geometry.ts`: each line picks the lowest score of a few
  curves (middle, early or late bend, when they miss every box) and up to three free lanes each side
  between the boxes: 400 per line crossed plus a small shape cost, in a fixed geometric order and
  then one refining pass; loops always take a lane). **Live** shows pipeline totals (items, not branches) under the top bar, counts per step (hover for the items) and per line (`pipeline.live`), a countdown to each trigger's next check (also in Edit; none for a connection that hears about new work live), Start/Stop,
  problems, and Release for paused items. **Edit** keeps a draft: add steps and triggers from the
  Add panel (grouped, click or drag onto the canvas; `pipeline/AddTools.tsx`), drag boxes (Shift/Ctrl/⌘-click or Shift-drag a rectangle to select several and move them together, drag a sub-pipeline's frame border to move it with its steps: `pipeline/selection.ts`), **Auto-arrange** (`pipeline/layout.ts`: the main flow, then each sub-pipeline in a band of its own below it, columns spaced for output tags; each flow a layered layout; loops set
  aside, columns by longest path then pulled right, a slot held for each line that skips a column,
  columns ordered by barycentre sweeps and swaps to cut crossings, heights settled toward each box's
  neighbours keeping order and gaps), drag from a port onto a step to draw a line, edit the selected step, trigger
  or line in the inspector (`pipeline/inspector/`, a file per step kind), undo and redo
  (`pipeline/draft-state.ts`), problems checked as you type (`pipeline.check`); Save stores it
  (`pipeline.put`). Zoom, the arrow keys between boxes and an outline list are in both modes
  (`pipeline/canvas-view.ts`). Test item, and Setup, Versions, File (export) and Delete under **More**.
- Work: the item page shows the path it took, where its branches are (a paused one has "Let it go
  on", `work.release`), every step run (opened in full with `work.step`: input, output, each AI
  request and response, each tool call), the Ask me card (`ask.*`, one button per output, a note
  with it, preview, folder, the build's session and a chat), and need blocks for a failed step
  (Retry / Stop branch), an AI that couldn't pick (pick the output), a schedule key that came back
  (run again / skip), a function's question (answer or reject) and approvals. Choice-only needs
  show no free-text answer or Reject, since the engine would refuse or re-run the step.
- The engine publishes `branch.changed` whenever an item's branches settle (an item stays
  "running" from step to step, so `work.changed`, a stage change, isn't enough for live pages).
- Settings: Workers and Notifications tabs gone; App has **You** (owner name, Windows
  notifications and quiet hours, optionally a message through a connector tool) and retention of
  transcripts and full logs. The Budgets per-item ceiling is gone. A connector's "Send a test
  message" is `connector.test-message` now.
- The night-shift-pipeline skill (and so the design chat) is rewritten for graphs; README, SPEC,
  WRITING-MODULES and GITHUB updated.
- `e2e/graph-smoke.mjs` (`npm run e2e`) drives the built app in a scratch home with the fake
  Claude: a file runs through a pipeline; the canvas is opened, a step added, a line drawn, the
  step renamed (its line follows) and saved; a test item from the canvas pauses before the write
  and its Work page lets it go on; a failing action's card is answered Stop branch; an item's step
  runs are opened; an Ask me is answered from its card; Settings → App is shown. Screenshots of
  each.
- `test/ui-commands.test.ts` fails when a page calls a command the host doesn't have;
  `test/canvas-model.test.ts` checks the canvas draws exactly the engine's outputs.

**Not built yet**

- [ ] Presets in the UI (save a step as a preset, place one from the library, "preset changed"
  badge); the commands exist (`preset.*`).
- [ ] An item's run drawn on a small copy of the graph (the item page lists the path instead).
- [ ] Undo/redo on the canvas; copy and paste of steps.

**Questions for Ian**

Answered (2026-12-06):

- Folder trigger taking in its own output → the folder connector's write/append/move/copy now say
  what they make, so the echo guard skips those files for the pipeline that wrote them (smoke test
  runs without an `exclude`). Another pipeline watching the same folder still takes them in, so
  pipelines can hand work on through a folder.
- Script triage network, Claude Code's system prompt, projects, test items stopping before every
  action → keep as is.
- Interrupted monitors and builds carry on by themselves (#342, replacing the earlier decision
  that they ask); a build resumes its session.
- The machine cap is in Settings → App → Steps at once (`limits.get`/`limits.set`, 1 to 32).
- Worker prompt history → each step run's log keeps the exact prompt sent and the reply (kept for
  the "full logs" days in Settings → App), and every saved graph is kept as a version
  (`graph_versions`, never pruned), so a step's prompt over time is there. Versions are numbered
  `major.minor.build` and a build is made on every saved change; the canvas's **Versions…** lists,
  views, restores and compares them. The graph hash leaves out box positions,
  descriptions and customization notes, so none of them splits version analysis; a changed description or
  note still makes a build.
- Stage timing → now per step: the canvas's Live inspector shows each step's runs, average and p90
  time and cost over the last 30 days (`pipeline.live` → `stats`).

Answered (2026-12-07):

- A wired `needs you` line: questions (Ask me, an AI that couldn't decide, a function's question)
  always go to Needs you. Kept as built.
- Folder-module functions no longer run inside the app: a module of functions only runs in a
  sandboxed process with the files, hosts and folders its `package.json` declares, shown before you
  trust it (see WRITING-MODULES.md, "What a sandboxed function may reach"). Modules with a connector
  or provider still run inside the app with full access, and the Modules screen says so.
- The GitHub connector lost what the graph engine doesn't use: claims (comment, assignee, label,
  `keep_claim`, `claimJob`, `claimLabel`, `instance`), label queues and `order`, the PR maintenance
  trigger, hold and run markers, the Night Shift 1 project file and its shared-checkout helpers,
  and nine client methods nothing called. Triggers are `{label}` or `{search}`; old settings are
  dropped on load and an old `queue`/`prs` trigger stops with an error saying what to use.
- GitHub sign-in: a third option, `token: app`, signs in as a GitHub App (App ID + private key
  as the `appKey` secret; installation found from the repos). See GITHUB.md.
- The GitHub connection is only an account. Its repos, local checkouts and base branches moved to
  the project's boundary (migrated at start); a trigger is one `{search}` built in the search
  designer (an old `{label}` still reads as `label:"…"`). Items keep their labels in `data`, so a
  rule step sorts on them instead of one trigger per label.
- Every pipeline belongs to a project: saving, importing and starting one needs it, a project with
  pipelines can't be removed, and pipelines that had none are moved into "My pipelines" at start.
  The GitHub tools' open mode (any repo, no branches or PRs) is now a project without a boundary.

Still open:

1. **Spend's `worker` column** now holds the step id (the UI says "step"). Rename it in the
   database too (additive: new column, old one kept), or leave it?
2. **AI steps with grants** read through an agent run with the MCP bridge (read tools only). A
   text build with grants therefore costs an agent run, not a single answer. OK?
3. **Start now / force:** an answer or Start now lets one item run while its pipeline is stopped;
   the global pause and the machine cap still hold. Right?
4. **Old open items** from the stage engine were closed (cancelled, history kept) at the first
   start. Right, or should they be listed somewhere?
5. **Still dropped:** the per-item cost ceiling (budgets per project/provider remain) and a
   pipeline's per-connector `uses` list (`useOf`/`forPipeline` in the gateway are dead code now).
   Want either back? And a screen to browse a pipeline's saved versions?
6. **Agent builds pick an extra output** with a last line `OUTPUT: <name>`. Good enough, or a tool
   call instead?
7. **Owner notifications:** "Also message me" sends through one connector tool with a JSON input
   you write. A friendlier form for Slack DM and email?
8. **Code that differs from this design** (still to decide):
    - a. `step: "build"` functions are accepted but never run (builds are always text or agent),
      and modules can't add trigger kinds.
    - b. Records a function makes with `ctx.created` aren't echo-guarded (connector-tool actions
      are).
    - c. The catalog lists an `author` item field that isn't in `ITEM_FIELDS`.
9. **Connectors and providers from folder modules** still run inside the app with full access.
   Sandboxing them too means running their intake and tools in a process of their own. Worth it?
10. **Sandbox in the installed app:** the runner imports zod from the app's files. That works from
    the build folder (tested); it isn't tested from the installed app's archive (app.asar).

