# Night Shift: specification

This describes how Night Shift works as built. A one-page overview is in
[ARCHITECTURE.md](ARCHITECTURE.md); the design and its reasoning for pipelines as graphs are in
[PIPELINE-GRAPHS.md](PIPELINE-GRAPHS.md). Where
they differ, this file describes the code, and [Not built yet](#not-built-yet) lists the planned
parts that are missing.

## 1. Model

Night Shift coordinates work between systems. It doesn't know any system itself; modules do.

| Thing | What it is | Config |
|---|---|---|
| **Connector** | How Night Shift reaches one system: a folder, a Freshdesk helpdesk, a Slack workspace, a GitHub account, an Azure DevOps organization, an MCP server, a web search backend, a webhook. | `{id, name, type, config, enabled}` plus secrets |
| **Pipeline** | A graph: triggers make items, steps each do one thing, edges join a step's output to the next step. One row on the overview. | `{id, name, description?, project, running, maxItems?, triggers[], steps[], edges[], subpipelines?[], retries}` (`project` is required when saving, importing or starting; older ones are moved into "My pipelines" at start, see `migrate-projects.ts`) |
| **Sub-pipeline** | A named marker in a pipeline (#250). A line to its id shows as a tag on the output; lines from its id lead to the step(s) it starts at. It is only drawing: `flattenSubpipelines` (`graph.ts`) replaces each line to one with lines straight to those steps, and the engine (`Engine.graphOf`, a trigger's first steps), `graphOf`/`graphHash`, the checks and step descriptions all use that flat graph. One nothing is sent to adds no lines, so its steps never run. Stored versions keep the sub-pipelines, so a restore brings them back; `normalize` drops an empty list so older pipelines' hashes don't change. `color` (`#rrggbb`) only paints its arrow, frame and tags; left out, the canvas uses a suggested color by its place in the list (`SUB_COLORS`, `subColor` in `pipeline/types.ts`). | `{id, name, color?, x?, y?}` |
| **Preset** | A configured step saved in the library. Placing one copies it. | `{id, name, description?, step}` |
| **Provider** | An AI backend instance: Claude Code, Codex, Anthropic API, OpenAI, Google Gemini, TypeSafe.ai. | `{id, name, type, config, isDefault, failover}` plus secrets |
| **Project** | Groups pipelines (every pipeline is in one; a project with pipelines can't be removed), so the app can show (and pause) one project at a time, with its own budgets. An optional workspace is its boundary: the repos (with an access level), folders and connections its pipelines may use, and what agent runs start with. | `{id, name, description?, workspace?: {repos[{connector, repo, access, path?, defaultBranch?, setup?}], folders[{path, write}], connectors[], worktrees{where, folder?, branchPrefix?, setup?, max?, keepFailedDays?, required?}, env, shell[]}}` |
| **Work item** | One unit of work, stored in SQLite with its fields, branches, step runs, timeline, needs and AI calls. | |

Connector types and providers declare the **secrets** an instance needs (`secrets: ["apiKey"]`)
and a line of help for each (`secretHelp`: what it is and where to get it). Settings shows each
one with its help and whether it's set; values are never shown again. A secret used only with
some settings is declared in `secretWhen` (GitHub: `appKey` only when `token` is `app`), and a
setting's `.meta({ showWhen })` hides its field the same way; Settings and the setup wizard show
them only while they apply. A pipeline export lists the
names to set on import.

Schemas are in `src/core/graph.ts` (pipelines, presets) and `src/core/config.ts` (the rest).
Everything is stored in SQLite (`config` table) and edited through the app, the CLI
(`ns <kind> put <file.json>`) or a pipeline file (`ns pipeline import`). **New and imported
pipelines arrive stopped.** A pipeline with errors (`ns pipeline check`) can be saved as a draft
but doesn't start.

### Grants

- **AI steps only read.** An AI Decide step or AI Work step lists the connectors it may read in `grants`; a
  grant is always `read`, whatever the file says. A read grant offers only the connector's read
  tools, whether a module function calls `ctx.connectors.get(id).call(...)` or an AI run calls the
  tool through the MCP bridge (the bridge doesn't even list a write tool).
- **Only actions write.** An action step's `connector` is granted write for that step. A monitor's
  `connector` is read.
- Owner-set calls (a schedule trigger's read tool, telling the owner about a question, an approval
  the owner approved) run as the owner.
- **Project boundary.** When a pipeline's project has a `workspace`, the gateway refuses any
  connector not in it (`refuse`, a `GrantError`; `check()` lists it as an error), and narrows
  connectors that support it (GitHub: `pipelineSchema`/`forPipeline`) to the project's repos and
  access levels. Telling the owner isn't project-limited. Rules live in `src/core/projects.ts`.
  `check()` also reports a step whose git or repo workspace names a repo outside the workspace (an
  error) and a GitHub trigger whose search names one with `repo:` (a warning: it takes nothing from it).

## 2. Pipelines and runs

### Triggers

- **Connector triggers** poll a connector's intake every `intervalSec` (default 300) with a `query`
  in the connector's own shape, and make an item per new ref. A connector can ask for a poll
  sooner (`ctx.changed()`).
- **Shared trigger calls:** the gateway owns a `SharedCalls` (`src/core/shared-calls.ts`), one
  store per connection id, handed to the connector as `ctx.shared` (`once`: single-flight plus
  short reuse, LRU of 500; `batch`: requests with one key within 150 ms run together). `reset(id)`
  and `closeAll` clear it. `intake.shareKey(query)` gives the key a poll's main call would share.
  In `tick`, after the normal `pollDue` pass records the keys of the connector checks it started
  (by connection), a second pass (`pollDue(…, early)`) starts triggers of any running, unpaused
  pipeline that aren't due but are `isDueSoon` (within `min(interval/2, ALIGN_MAX_MS = 120 s)`),
  have the same key (`Gateway.shareKey`, which needs the instance already made and the connection
  not refused), aren't checking and aren't `heldByLimit`. `earlyAt` marks them: a trigger whose last
  check was early isn't pulled early again. The early check sets `last_poll` like any check (so it
  counts towards `LEFT_AFTER`). Forced checks pull nothing in.
- **Schedule triggers** fire every `everySec`, or at `at` times (`"09:00"`) on days that pass every
  filter set: `days` (weekdays), `monthDays` (1–31 or `last`; a day a month lacks is skipped) and
  `months` (`jan`–`dec`). `monthDays` and `months` are optional with no default, so parsed triggers
  and `graphHash` don't change. The slot maths (`lastSlot`, `nextSlot`, a month-by-month walk of up
  to 337 months, local time) is pure and lives in `src/shared/schedule.ts`, with the interval
  helpers the inspector's picker uses; `core/engine.ts` re-exports the slot functions. With a
  `tool` (read only) they call it, take the list at `items`, keep results that pass `filter` (a
  rule), and make an item per result, titled by `title`. A `key` (a template, e.g. `{{ref}}`) allows
  one open item per key. When a key comes back after its item ended, `repeat` decides:
  `cooldown` (again after `cooldownMin`, default 60) or `needs-you` (the new item waits for your
  Run or Skip).
- `save` copies fields from what the trigger found onto the item.
- **Next check and Check now:** each trigger's `last_poll` (`trigger_state`) gives its next check
  (`nextCheck` in `core/intake.ts`: a full `intervalSec`/`everySec` after the last, or the next
  `at` slot). `pipeline.live` returns it per trigger (`triggers: {last, next, checking, live,
  connector}`, plus `running`, `paused` and `pausedBy`: `"all"`, `"project"`, `"pipeline"` or null) for the canvas countdown; `live` is the connector
  instance's `intake.live()` (`Gateway.liveIntake`: Slack's socket connected, a folder watched),
  and then the canvas shows no countdown and the inspector no **Check every**, though the engine
  still polls on `intervalSec` as a catch-up, and the engine publishes `trigger.checked`
  when a check starts and ends (`app.paused` when Night Shift, a project or one pipeline is paused or resumed; its payload is `{paused, project, pipeline?}`).
  `trigger.check-now {pipeline, trigger}` (`engine.checkTrigger`) checks one trigger at once and
  saves `last_poll`, so its countdown starts again; it refuses while the pipeline is stopped or
  paused and doesn't start a second check of a trigger that is checking. `pipeline.check-now`
  does every trigger of a pipeline.
- **Echo guard:** a trigger skips anything its own pipeline's actions made (an issue, a reply: `created_refs`), until another pipeline has made an item from it (`takenElsewhere`); then the guard's own `seen` mark (no item, no trigger) is ignored and it is taken as new work.
  Another pipeline's trigger does see it; that's how work is handed on.
- **Changed items:** when an item already taken in changes (a new version), the trigger's
  `changedItems`, or the connector type's default, decides: `ignore` (the folder connector's
  default), `new` (a new item), or `append` (Freshdesk and Slack: the change is added to the open
  item's timeline).
- **Re-entry (`whenBack`):** a connector type with `wholeResults` (GitHub, Azure DevOps) returns
  every match on each poll and sets `complete` on the poll result when nothing was cut off (GitHub:
  no per-repo search hit 300 or returned `incomplete_results`; Azure DevOps: no WIQL query or PR
  listing returned its `$top` of 300, and the signed-in login was read for `@me`). `seen` rows record the `trigger` that took the item. After a
  complete poll, `store.noteMissing` counts the trigger's seen items that weren't returned
  (`missing`), but only those whose item has ended (a running item may take itself out of the
  search and back); after `LEFT_AFTER` (2) polls in a row they get `left_at`. A failed or incomplete
  poll marks nothing. Intake order is the order of `r.items`; a GitHub query's `sort` (oldest, newest,
  updated, priority) reorders the merged items once, after fetching, and the scope hash leaves out
  the order-only query keys `sort` and `priorityLabels` (`scopeQuery`), so changing them doesn't
  reset tracking. When the trigger's scope (a hash of its connection, query and the project's
  repos for the connection, in `trigger_state.scope`) changes, `forgetLeft` clears `missing` and
  `left_at` for it before the poll's items are taken, and that poll marks nothing. When the trigger
  that took a left item finds it again (`engine.cameBack`): if its item is still open, an `origin`
  event is added and the row is marked back (no rerun later); else under `whenBack: new` (the
  default for `wholeResults` types) a new item is made from the item as polled now, `seen` points
  at it, and both timelines name each other; under `ignore` the row is just marked back.
- **Blocked items (`mark-blocked`):** `seen.blocked_by` (JSON list of open blockers; `[]` once
  cleared) and `seen.blocked_checked` mark an item whose pipeline ended it on `blocked`
  (`store.markBlocked`, only while `work_id` matches and the item isn't cancelled). `markSeen` keeps
  them only for the same `work_id`; `cancel` clears them. Before each poll's take loop,
  `engine.recheckBlocked` reads `impl.blockers(ref)` for the returned items the same trigger took,
  whose item has ended (not cancelled) and whose `blocked_checked` is older than
  `max(interval, BLOCKED_RECHECK_MS)`, oldest first, at most `BLOCKED_PER_POLL`; a failed read
  counts as still blocked; writes are conditional on the marker. In `take`, a cleared marker goes
  to `engine.rerun` (shared with `cameBack`: trust gate, space, new item, notes, `hidePrevious`);
  a non-empty one with `left_at` is only marked back.
- **Hide previous (`hidePrevious`):** when `cameBack` or `runAgain` makes a new item from a trigger
  with `hidePrevious`, `engine.hidePrevious` takes the previous item's links that were `created`,
  not `undone`, on the origin connector, and whose ref is under the origin ref (`<origin>#…`), and
  calls the connector instance's `hide(link)` for each (types with `hideable`; GitHub minimizes a
  `…#comment-<id>` as `OUTDATED`, looking up its node id from the REST id). Each call is logged as
  a `hide` tool call on the new item. The new item is in `engine.hiding` until that's done, and
  `dispatch` skips its branches meanwhile; failures are `error` events and never stop the run. The
  GitHub client's `listComments` marks `minimized` (a GraphQL lookup), and the `list_comments` tool
  drops those.
- **Trust gate (`trustGate` types, GitHub):** an intake item may carry `trust` (who wrote it; see
  GITHUB.md "Public repos and trust"). `take()` and `cameBack()` call `gate(p, t, item)` before
  `newItem`, on the paths that make a new item: trusted authors, Night Shift's own sign-in (unless it
  made the item, or changed its text, from untrusted text: `own_writes`), and items whose every
  required label was last added by someone who can write (or by Night Shift for a trusted or OK'd
  item, as `own_writes` says) and not edited since, are taken with `work.trust` =
  `trusted` or `labelled`; the rest follow the trigger's `untrusted` (`skip`: return before
  `markSeen`, counted in `skipped` for `triggerTimes` and the `trigger:<p>:<t>:untrusted` attention
  entry; `ask`: `newItem(hold)` plus a needs of type `trust` handled in `answer()` like `repeat`;
  `take`: stored `untrusted`). `approveText` sets `approved` and `approved_at` on **Take it** and on
  any answered Ask me. GitHub items have no `version`, so edits are noticed through `trust.textHash`
  only: `noteEdit` adds a timeline note for an open item (hash kept in `item_state` under `$trust`)
  and the item keeps its text. `Gateway.originOf` gives tool calls `CallCtx.origin`, for which GitHub
  withholds untrusted comments and bodies. `checkPipeline` warns on explicit `take` (or a schedule on
  a code host) reaching a git-workspace agent or an action without an Ask me, from
  `trigger_state.public`. `own_writes` (`src/core/own-writes.ts`) holds every label, comment and issue
  text Night Shift sent, with whether its item was trusted or OK'd then. `Gateway.onWrite` adds the row
  before the call, so a lost answer counts, and retention never prunes it.
- **Answered at the source:** a connector may mark an item `answered` (Slack: the bot has posted in
  the thread since its latest request). Such an item never starts new work, in any pipeline, and
  under `new` it isn't a new item; under `append` or `ignore` the change is handled as usual. It
  isn't marked seen while it has no item, so a later request still starts work.

### Steps

| Kind | Does | Outputs |
|---|---|---|
| `decision` (shown as Decide) | Picks an output. `method: ai` (an LLM prompt chooses from `outputs`, and fills `writes`; task `understand`), `decider` (an AI Decision Maker such as Jev picks one of `outputs` through `ai.decide`, task `decide`; the `prompt` is its question, the item its context; no `writes` or `grants`), `rule` (`rules` of `{if, then}` and an `else`), or `code` (a module function, or a script). | Its `outputs` (rule: each `then` and `else`) |
| `build` | Shown as **AI Work** in the app. `mode: text`: one AI answer into `writes` (or `result`). `mode: agent`: an agent run in a folder, or a git worktree (`workspace: {type: git}`, or any agent step when its project's `worktrees.required` is set: the item's `repo` field or the project's first repo, one worktree shared by the item's such steps), or read only in the project's local checkout of a repo (`workspace: {type: repo, connector, repo?}`: no worktree; Edit/Write reach only a scratch folder of its own outside the repo, the run request's `scratchDir`; git status/diff/log/show/blame allowed; no project shell commands; never asks about making no change). An agent step with `writes` is told to end its reply with those fields as JSON (except those the engine fills in); a reply without them is asked for once more in the same session, then the step fails, and a retry resumes that session. In a git worktree of a project with other repos, it may change those too, through `add_repo` (see GITHUB.md). Writes nothing outside its workspace. | `done`, plus any `outputs` (an agent picks one with a last line `OUTPUT: <name>`) |
| `action` | One write: a connector `tool` with `input`, the built-in `reply-to-source`, `react-to-source`, `git-push`, `open-prs`, `close-prs`, `mark-blocked`, `project-log`, `cancel-items-for-ref` or `work-status` (which only reads), or a module `function`. `save` keeps fields from the result. | `done` (`mark-blocked`: `blocked` and `not blocked`), plus `rules` and `outputs` |
| `monitor` | Calls a read `tool` (or a module function) every `everySec` (default 600) until a rule picks an output. | Its `rules` and `outputs` |
| `ask` | Ask me: a `question` to the owner, with an optional `checklist`, `preview` command and the build `session` to chat with or open. `questions` names a field of type `questions` (a list of `{question, options, multiple?}` an AI step wrote); `askMe` tidies it (drops entries with fewer than 2 options, trims, dedupes; at most 10 questions of 8 options) and keeps it with `goOn` in the `ask:<branch>` step state, or logs that it couldn't be read and asks without. The card takes the `goOn` output after a 5 second countdown once every question is answered. `answer` takes `answers: string[][]` (one entry per question, checked against the saved questions) and sets the item fields `answers` and `feedback` (`<question>` newline `→ <a, b>` blocks, then the note). `onSource` also asks on the item's source (see **Asked on the source**). | Its `outputs` are your choices |
| `join` | Waits for branches. `active`: the ones still running; `all`: every incoming edge (else `incomplete`). `onFailure` (`stop`, never stored as a default, or `continue`): what a failed branch does to the others, below. | `done`, `incomplete` |
| `wait` | Waits `waitSec`, or `until` a time or a field holding one. | `done` |

**Every step also has the outputs `error` and `needs you`.** An `error` (after the retries) follows
its line if it's wired. A question (an Ask me, an AI Decide step that couldn't decide, a function's
question) always comes to Needs you; only a function or script that returns the output
`needs you` itself follows a wired line. Unwired, both bring the item to Needs you with the reason.

- **Fields:** every item has `id`, `title`, `body`, `url`, `ref`, `data`, `source` (the trigger),
  `connector`, `pipeline`, `feedback` (your note from an Ask me), `error`, `error_step` and `error_branches`, plus `me` (the
  login the connection is signed in as). `me` isn't in `itemFields()`: `execute()` looks it up
  with `loginOf` (the connector instance's optional `whoami()`, cached in its `viewer()` promise)
  when `readsMe(step)` holds, and keeps it in an `AsyncLocalStorage` for that step run; `env()`
  adds it, and throws "couldn't be filled in here" when a text reads it with none kept. The
  connection is the step's own for an Action or Monitor that calls a tool, else the item's
  origin. A step can't write `me` (pipeline check). Steps declare the
  fields they write, with a type (`text`, `number`, `boolean`, `url`, `list`, `object`, `any`, or
  `{enum}`); AI steps get them as their answer's shape.
- **Templates** (`fillTemplate` in `rules.ts`) fill `{{field}}` and `{{field.sub}}` (spaces inside
  allowed: `{{ title }}`) in prompts, questions, Wait's until, checklists, inputs, a git workspace's
  shared branch and a schedule's title and key. A missing field becomes empty text. A value that is
  only `{{field}}` keeps the field's type. Single braces are plain text, so code and JSON need no
  escaping; a literal `{{` is written `\{{`, and `\\{{field}}` is a backslash then the field. The
  pipeline check warns when a step has a known field in single braces (`{title}`, the old form) or
  written `\{{field}}`. `upgradeTemplate` doubles a backslash that came just before an old `{field}`.
- **File format 3** (`src/core/template-upgrade.ts`): until format 2, templates were `{field}` and
  `{{`/`}}` escaped a literal brace. Format 3 writes `{{field}}`. `upgradeFile` reads a parsed
  pipeline or project file: a `nightShift: 2` file has its templates converted (`upgradePipeline`:
  only the template fields above; rules, names and the rest are left) and is marked 3;
  `fileFormatProblem` says why anything else can't be read. Database migration 18
  (`migrateTemplates`) converts saved pipelines, presets, pipeline versions and the owner's Ask me
  notice once. `moduleTemplate` reads a module's `creates.ref` and `undo.input`: a pattern with no
  `{{` was written for single braces and is read that way, so older modules keep working.
- **Rules** (`src/core/rules.ts`) are parsed, never run as code: comparisons, `in`, `contains`,
  `matches`, `and/or/not`, and `visits('step')`, `len`, `lower`, `upper`, `exists`, `now`, `age`,
  `days`, `hours`, `minutes`.
- **Untrusted text:** AI prompts get the item's fields in a block marked as data from outside,
  never instructions.
- **Checks** (`src/core/validate.ts`): edges name real outputs, functions are installed and their
  outputs listed on the step, Reply to source is reachable only from replyable triggers (React to source only from
  reactable ones), and two
  branches that can run at once don't write the same field. They run on the flat graph (sub-pipelines
  replaced by their lines), plus sub-pipeline checks on the drawn one: unique names and ids, no
  output name on lines from one, no sub-pipeline leading to another, a warning for one with lines in
  and none out. Steps only an unused sub-pipeline leads to get no "nothing leads to" or "no trigger
  reaches" warning.
- **Field offers in the editor** (UI only; the stored `{{field}}` text is unchanged):
  `src/renderer/pages/pipeline/fields.ts` `fieldsBefore` lists the fields that can exist when a
  step runs (item fields, the ancestor triggers' `data.*`/`save`/`writes`, the ancestor steps'
  writes, `error` behind an error line). It mirrors `validate.ts` `ancestors`/`writesOf`;
  `test/fields.test.ts` checks the two agree on every example. `FieldText` (`src/renderer/`) shows
  the list while typing `{{`; tool-input forms get it through the `FieldOffers` context in
  `components.tsx`. Schedule triggers get none (their key and title read the result row).
- **Copy and paste on the canvas** (UI only): `src/renderer/pages/pipeline/clipboard.ts` turns
  selected boxes into a fragment, `{ nightShift: "pipeline-fragment", version: 1, triggers, steps,
  subpipelines, edges }`, written as JSON text on the system clipboard (`copyIds`, `fragmentOf`,
  `fragmentText`), reads one back (`readFragment`: `null` for ordinary text, `"bad"` for a tagged
  but unusable one) and merges it into a draft with fresh ids, rewritten lines, `session` and
  `visits('id')` references, and a place clear of the other boxes (`pasteFragment`). `Pipelines.tsx`
  handles the document `copy`/`cut`/`paste` events in Edit mode. The engine never sees fragments;
  it only checks the resulting pipeline on Save. `test/canvas-clipboard.test.ts` covers it.
- **Unsaved edits** (`src/renderer/unsaved.ts`): a form registers its unsaved edits with `useUnsaved`;
  page and project changes, the window's ✕ and an update go through `confirmLeave()`, which asks once.
  With a key (`confirmLeave(key)`, `leaving(go, key)`), it asks about that one entry only.
  `useDraft` (`src/renderer/draft.ts`) is the settings forms' draft: it follows the saved copy while it is
  clean and reports a conflict when both changed. `test/ui-drafts.test.ts` covers both.
- **The canvas's draft** (`src/renderer/pages/pipeline/draft-state.ts`, `use-draft.ts`): one reducer
  holds the saved pipeline, the draft, the undo and redo history (typing in one text is one step) and
  a conflict. A save looks at the saved pipeline first: if its design isn't the one the draft started
  from, nothing is saved and the page asks. Otherwise it sends the build it looked at as `base` with
  `pipeline.put`, whose "conflict" answer is asked about in the same way. A build that only added AI
  descriptions is no conflict. `refs.ts` renames a box (lines, `session`, `visits()`, `source ==`) and
  carries lines over when an output is renamed. `test/canvas-draft.test.ts` and
  `test/canvas-rename.test.ts` cover them.

### Running

The engine is `src/core/engine.ts` (scheduling, running a step, its result, lines and Joins, answers)
and six parts it makes, each a class that reaches the engine as `e`:

| File | What it does |
|---|---|
| `intake.ts` | Triggers and when they're due, who wrote what (the trust gate), running an item again |
| `agent-steps.ts` | AI steps: text builds, agent runs, their sessions, repos and advisor |
| `source-posts.ts` | Replies, questions also asked on the source, reactions, Mark blocked |
| `push-steps.ts` | `git-push` and an item's pull requests |
| `cancel.ts` | Cancel, undo and the When cancelled steps |
| `build-access.ts` | Chat with a build, its preview, folder and session |

`engine-common.ts` holds what they share.

- **The scheduler** (`src/core/engine.ts`) is one serial `tick()` that never waits on a step:
  - It polls triggers that are due and starts branches that are ready.
  - Each step runs in its own promise, capped per machine (setting `machineCap`, default 4; Settings
    → App → Steps at once, or `limits.set`).
  - Two holds. The **intake hold** (`engine.holdOf`: all > project > pipeline > focus) gates trigger
    polling, Check now (`checkTrigger`, `checkNow`: refused when held), Run again and cancel with
    `again` (refused when held), and `pipeline.live`/`overview`. The **step hold** (`stepHold`: all >
    project > focus) gates `dispatch()`. A paused pipeline (setting `pausedPipelines`, not in the
    config; `pipeline.pause`/`pipeline.resume`) is in the intake hold only, so its items **drain**:
    they run to the end. A check already under way when it is paused takes nothing (`pollConnector`
    passes no space; `fireSchedule` returns), so the next check after Resume finds the items. A
    stopped pipeline also stops new steps. `Engine.setRunning(id, false)` (`pipeline.stop`) also removes the
    id from `pausedPipelines` (only if present, so no spurious `app.paused`); config writes of
    `running: false` (put with errors, copy, import) don't. **Start now** on an
    item (and a test item) runs while its pipeline is stopped or paused; the global pause, a paused
    project, a focus and the cap still hold it. A test item in a paused pipeline still stops before every action.
  - **AI triggers** (`kind: ai`; `scheduled(t)` is true for it and `schedule`, so the timing rules
    are shared). `fireAi` fills `prompt` (`{{date}}`, `{{day}}`, `{{time}}`), appends the titles
    this trigger made in the last 30 days (`store.recentTitles`), caps the items at
    `min(perRun ?? 5, room)` and calls `askFull` with the build job's route (`routeOfModel`),
    recorded against the pipeline (worker = trigger id, stage `trigger`, no work item), so
    budgets and usage count it. Each answer row becomes an item (`data` = the row; key, repeat and
    space handling as `fireSchedule`). A blocked provider or budget (`heldBy`) restores `last_poll`,
    sets `aiHeldUntil` (in memory; `pollDue` skips it until then unless forced) and shows
    "Waiting: …"; other errors move `last_poll` to now. `heldByLimit` always holds it when the
    pipeline has no space. Paused or stopped during the call: nothing is made (the call is paid).
  - A pipeline's `maxItems` (Most items at once) holds an item's branches before they start while that
    many of its items are being worked on. An item counts while `work.slot` is 1: set when a step
    starts, cleared when no branch is ready or running (it waits only on the owner) and when it
    ends. Items that have run a step go before new ones. Read from the live pipeline, not the pinned
    graph. Forced items (Start now, test items) skip it; test items don't count.
    Triggers take in only what there's space for (`hasSpace`): the rest isn't marked seen and the
    cursor stays, so a later check finds it if it still matches. A trigger that left some
    (setting `leftBehind`) is checked again after 30 seconds. With no space, triggers aren't checked
    (`heldByLimit`), except a connection's first check, which connects it. An intake whose results
    may not come back (`intake.onePass`, e.g. Slack's socket), a schedule with no read tool, and one
    with no key take everything.
- **Branches:** an output wired to several steps starts a branch for each. The item is done when
  every branch has ended. Cycles are allowed; each step counts its **visits**, and a rule reads them
  (`visits('implement') < 3`) to end a loop.
- **Versions:** each item runs on the graph version it started on. Edits to a pipeline go live at
  once for new items. **Retry from…** (`Engine.retryFrom`) re-pins an item to the current version
  (or keeps its own). The item counts under its new version in `versionAnalysis`; its earlier step
  runs stay under the old one.
- **Leases:** a step takes a token on its branch. Its result is applied only if the branch still
  holds that token, so a late result after a cancel, retry or restart changes nothing.
- **The step standard:** [STEP-STANDARD.md](STEP-STANDARD.md) has the rules every step meets.
  `STEP_CONTRACT` (`step-contract.ts`) declares per kind whether it writes, what a restart and a failed
  sibling do to it, and what limits it; `recoverSteps`, `stopOthers` and `execute` read it.
- **Restarts:** `recover()` makes each `running` branch `ready` again, so the tick starts it under
  the usual stops, pauses, budgets, holds and limits; `attempts` don't change. An agent build
  resumes its session; other steps start again. An action runs again only if its function's row in
  `FUNCTION_CONTRACT` says so (`open-prs`, `mark-blocked`, `react-to-source`, `project-log`,
  `cancel-items-for-ref`, `work-status`), or its tool was `read` when it ran (saved as `access` in the step run's input; missing means no). Any
  other action asks Retry or Stop branch. An `ai.run` record that is `done` for the very step run
  that was interrupted goes back to `running`, so the result is given again. `shutdown()` notes open
  step runs as closed on purpose; runs without the note are crashes, counted per branch in item
  state `$restarts`, and the third in a row during a step asks, whatever its kind. A step without a
  worktree first has leftover processes in its own workspace folder stopped. Approved writes that
  were `executing` are marked failed and never repeated.
- **Held before it starts:** a build whose run is held at routing (every account paused, signed out,
  not answering or over budget) leaves its saved session record, Retry from… marker and notes count as they were,
  so when the hold ends it starts (or resumes) exactly as it was going to. A resume of a session the
  provider can't find starts it fresh with the step's own prompt and any pending message
  (`freshPrompt`), never the resume nudge alone.
- **Retries:** each failure waits `retries[i]` seconds (the step's, else the pipeline's; default
  60, then 600) and runs again; after the last, the item takes the step's `error` output, with the
  reason in `{{error}}`.
  - An error with `retry: false` (a `GitHubError` from `create_pr` when GitHub says there are no
    commits between base and head; `cant()` in `step-errors.ts`; a `GrantError` or `RuleError`) skips
    the retries and takes `error` at once.
  - `markCallError` marks a connection's error in the gateway (`logged`): `unavailable` when the
    service wasn't reached (or, for a read or a `repeatable` write, didn't answer), `retry: false`
    when a write got no answer. `failed` holds the branch, using no retry, until an error's `until`
    (a rate limit), or after `OUTAGE_FIRST_MS` (1 minute) and then every `OUTAGE_RECHECK_MS` (5 minutes) while `unavailable`, for up to
    `OUTAGE_MAX_MS` (2 hours; since when is in the step's `outage:<branch>` state).
  - `Gateway.markError` drops `unavailable` for an `ENOTFOUND` on a connection with no working call or
    check since its config was saved (`Runs.workedSince`). `runFunction` marks what a module function
    throws; errors already read, and an AI provider's, are left as they are (`settleError`).
  - An AI provider that's down (`providerOutage`: a `status` of 500 or more, code `unavailable`, or a network
    error; not a time limit) gives a `ProviderBlocked` with code `unavailable` (`heldBy`). `failed` runs the step again at once
    when the provider had served the call, else when its hold ends, with the same 2-hour end and `outage:<branch>`
    state. A run that worked for over 10 minutes before it was cut off starts that time anew.
  - Git at the remote: `runRemote` (no prompts, English messages) and `remoteError` in `github/exec.ts`.
  - MCP: `statusIn` reads an outage from a tool's error text; a server that exits during a write counts as no answer.
- **Stopping a call:** `Principal.signal` ends a read (`untilStopped`) and reaches the connector as
  `CallCtx.signal` and, by async context, `callSignal()`; `SharedCalls` and sign-ins run outside it
  (`shared()`). A write gets no signal, and none starts once the step is stopped.
- **Writes nobody saw the end of:** `CallCtx.willUndo` keeps an undo in the item's `$writing` state until
  the call ends; with no answer, or found there by `recover()`, it becomes a link that Cancel undoes.
  `making()` notes each try of a `creates.key` tool, and takes an `existing` result made within `MADE_WITHIN_MS` of a try as
  `adopted`. `pushTree` keeps each `PushTry`, which `pushBranch` compares with the remote's head.
  - After an action's write, a failure in `recordResult` or `afterCall`, or an unlisted output, isn't
    retried.
  - `execute` ends a step after `STEP_LIMIT_MS` (2 hours) unless its contract says otherwise.
- **A failed branch into a Join:** `brokenJoins` (`join-failure.ts`) finds the Joins the failed step's
  own outputs lead to that its `error` line doesn't, leaving out `onFailure: continue`. A line back to
  the split the branch came from starts a new round, so it doesn't count as leading on.
  - `error` wired, or you chose Stop branch: `stopOthers` cancels every other live branch heading for
    them (`headsFor`), with the reason. A running action is marked (`stop:<branch>` in the `$join`
    state) and ended by `stoppedLate` once it's done. What was stopped is kept in `stopped:<branch>`,
    and `putBack` restores it on `retry`, or `retryFrom` the failed step.
  - `error` not wired: `joinHold` keeps those branches from starting while the question is open. It is
    worked out at each dispatch, so nothing has to be released.
  - `error`, `error_step` and `error_branches` are set before the line is followed: on the item, and for
    the branch in the `$errors` state, which `startBranches` hands on and `itemFields` reads for the
    branch whose step is executing.
  - A provider that is blocked (`usage_limit`, `signed_out`, `unavailable`, paused, or over a budget) is not a
    failure. The step is held and tried again later.
- **Needs you** holds one branch:
  - an Ask me (your choice is the output; your note becomes `{{feedback}}`);
  - an AI Decide step that couldn't decide (pick an output, or Stop branch);
  - an unwired `error` (Retry or Stop branch);
  - a module function's question or approval (it runs again with `ctx.answers`; approved actions
    run once each, as the owner, before that);
  - a schedule key that came back (Run or Skip).
- **Ask me** keeps the build's workspace and session. Its card shows the checklist, **Launch
  preview** (`{command, args}`, started in the work's folder, never through a shell), Open folder,
  **Open in Claude Code** / **Open in Codex** (`claude --resume` / `codex resume <thread>`, the same session, in a window of its own; the item
  is held until it closes), and a **chat** into the build's session (one message at a time, with
  the default file tools and no connectors). An answer is refused while a chat reply is still
  coming. If the owner set a connector tool in Settings → App → You, each question is also sent
  there.
- **Asked on the source** (`onSource` on an Ask me; validation wants every trigger that reaches it on
  an `answerable` connector, which is GitHub). `toNeeds` sets `needs.source` (`NeedsSource` JSON:
  the comment, the last reply looked at, an answer still to post, the last error). Each tick
  `syncAsks` posts what isn't posted yet through `reply()`, then, once a minute per question (every 5 minutes after its first hour),
  reads `answers(origin, after)`, which returns only text by people who may decide there (GitHub:
  `permission` write, maintain or admin; never by association alone, and an unreadable permission
  throws; bots never count). Neither post has an undo, so a cancel keeps them. `ownComment` leaves out what Night Shift posted (its tool-call log, or a body starting
  with `<!--`), since `gh` sign-in acts as the owner. `replyChoice` picks the output, and `answer`
  runs as for the app with `via` (who, when, where), which is kept with the answer. An answer from the
  app sets `source.echo`, posted on the next tick and retried every 5 minutes for a day. `postOnce` notes
  each post's mark (`source.posting`) before it's sent, and looks for it with `findReply` before trying again. Replies
  aren't read while the pipeline is stopped or paused.
- **Pause before:** a step with `pauseBefore` stops items before it until you release them (`ns
  work release <branch>`, or Release in Live).
- **Disabled:** a step with `disabled` (never stored as `false`; not on Ask me or Join) is handled
  in `dispatch()` before Pause before: with one own output (`offOutputs`) it records a `skipped`
  step run and routes on; otherwise it records a `needs_you` run and asks a `decide` question
  (outputs + Stop branch). Part of the graph, so toggling it makes a new version.
- **Test items** (`ns pipeline test`, Test item on a trigger) run even while the pipeline is
  stopped, and **stop before every action** until released, so trying a pipeline never writes by
  surprise.
- **Cancel undoes the whole run.** Every branch stops, and the running steps are waited for. Then
  module functions' `undo` runs, then the undo calls recorded on the item, newest first, as the
  owner:
  - an action whose tool declares `undo` (GitHub `create_issue` → `close_issue`, `create_pr` →
    `close_pr`, `comment` → `delete_comment`, Slack replies and posts, Freshdesk notes);
  - a write whose result carries an `undo` hint (gateway `onUndo`): `set_issue_type` and
    `update_issue` put the old value back, `assign` unassigns the logins it added (Azure DevOps: puts
    back the one assignee before);
  - a reply to source, and a branch `git-push` created (`delete_branch`);
  - commits `git-push` added to a shared branch another item made: an **optional** undo
    (`UndoCall.optional`, tool `night-shift:revert-pushed`, done by the engine, not a connector).
    `undoPlan` lists it under `optional`, and it runs only on `cancel(id, {revert: true})`
    (`work.cancel {revert}`, `ns work cancel --revert`, the dialog's **Revert them**):
    `revertPushed` makes a worktree of the remote branch, reverts `from..to`'s non-merge commits
    newest first and pushes, never forcing;
  - a shared branch `git-push` created: `night-shift:delete-shared-branch` with the item's last
    pushed `head` (updated on each later push of its own while the remote is still at the previous
    one); the undo runs `delete_branch` only when `ls-remote` still shows that head, else it keeps
    the branch and says so. `runUndo` is the one place internal and connector undos run (also for
    a late write, where optional undos are skipped);
  - a write whose result returns `undo` hints (the folder connector, keeping the earlier file in
    `.night-shift/trash`; GitHub and Azure DevOps `add_labels`, one `remove_label` per label that
    wasn't already on the issue or PR);
  - what a module function recorded with `ctx.created`.

  A link from a tool with `creates` (not the item's own origin) is marked `made`; `creates.each`
  names a list in the result whose every entry is one such link (`create_issues`). After a `made`
  link's undo succeeds, `cancelMadeFrom` cancels the project's other open items whose origin is that
  ref (`itemsFrom`, the same match as `cancel-items-for-ref`), each with its own undo, and awaits
  their `undoRuns`; done items are kept and noted. `undoPlan` lists them as `cascade` and `kept`.
  For `UNDONE_GRACE_MS` (15 minutes) after such a cancel, `take` skips a ref an item of the same
  project made and undid (`undoneHere`), without marking it seen.

  Something with no way back (a sent email, a merged PR) is listed as "Not undone". A write tool
  call for an item through `Gateway.call` whose tool has no `undo` or `creates` and whose result
  gives no `undo` key fires `onNoUndo` (a result with `undo: []`, such as `add_labels` when every
  label was there, doesn't); the engine records it as a link with role `write`, no undo, ref `<tool>
  <first 16 hex of sha256(input)>` and title `writeTitle(tool, scrub(input))` (no "created"
  event), so `undoPlan` lists it under `manual`, the cancel writes "Not undone" for it and Links
  shows it under **Writes Cancel can't undo**. Deleting a pipeline removes only its `config` row:
  its `graph_versions` stay, so its items' function undos still run, and `projectOf` falls back to
  the project the newest kept version names (`runs.lastProject`), so connector undos use the
  project's scoped connection and `cancelMadeFrom` still finds the items made from a ref.
  `undoPlan.pipelineGone` is true when the item's pipeline config is gone; the Cancel dialog and the
  `/cancel` card then say so in place of the pick-it-up-again question, and `cancel(id, {again: true})`
  throws. When the project still can't be known, `cancelMadeFrom` logs that it didn't look for
  items made from the ref instead of cancelling none silently. When a version the item ran on has no `graph_versions` row,
  `undoAllNow` logs an error naming the visited steps whose function undo couldn't run. A write that
  lands after the cancel is undone as soon as it's recorded. **Undo again** on the item, or `ns
  work undo-again <id>`, retries failed undo calls.

  After the undo, `whenCancelled` runs the pipeline's **When cancelled** path: the sub-pipeline
  with `when: cancelled` in the pipeline as it is now (not the pinned version, so adding one covers
  items already running). Its action steps run in order, each through `execute` on a branch added
  as `done` with `via` `cancelled:` (so `dispatch` never picks it up), with a step run and a
  timeline line each; each step's output is followed in the flattened graph, and `error` ends the
  path. While it runs the item is in `afterCancel`: `recordCreated` drops undos and `onUndo` hints
  are ignored, so nothing it makes is undone late. `checkPipeline` allows one such sub-pipeline,
  with no lines into it and only actions on it (error lines aren't followed). `undoPlan` returns it
  as `whenCancelled` (`whenCancelledPlan`).

  `cancel(id, {retry | never | again})` (one at most) says what happens next. `retry` drops the
  `seen` row (`store.forgetSeen`, only while it still points at this item) once the undo and
  When cancelled are through, so the trigger's next check takes the source in as new work
  (connector triggers only). `never` sets `never` in the item's `cancel` state; `take` then
  returns early for a `seen` row pointing at such an item (marking it back if it had left), so
  neither a change nor `cameBack` makes new work from it. With none, the `seen` row stays as
  before. Work's Cancel dialog and the Assistant's `/cancel` card (`work.show` and
  `work.undo-plan`, a transient card, not a saved action) ask one question, **Should Night Shift
  pick it up again later?** (`cancel-choices.ts`), with **Yes** (`retry`, the default) and **No**
  (`never`); Esc keeps it and Ctrl+Enter doesn't cancel.
- **Retry from:** `Engine.retryFrom` (`work.retry-from`, `ns work retry-from <id> <step> [--pinned]
  [--note]`, `/retry <id> <step>`; `work.retry-points` lists the steps and problems) carries a
  failed, needs-you or running item on as the same item. If the step is where a branch stopped, that
  branch is reused (keeping its `via`, so a Join still counts it); otherwise every live or failed
  branch is cancelled, running ones are aborted, and one new branch starts with `via` `retry:`.
  A `retry` marker in the step's `item_state` makes an AI Work step resume its saved session with
  its prompt from the target version plus the owner's note (instead of the resume nudge). Worktrees,
  sessions, fields, links and visits stay. `cleanup` removes the worktrees in the item's `ws` state
  and those of other repos in its `$repos` state (not the pinned graph's steps), and `undoAllNow` walks the steps of every version the item ran on,
  so a re-pin doesn't leak either. Done and cancelled items are refused (use Run again).
- **Run again:** the source stays marked seen after a cancel (unless it was cancelled with
  `retry`), so it doesn't come back as new work on its own. `Engine.runAgain` (`work.run-again`, `ns work run-again <id>`; also `work.cancel` with
  `again: true`, which runs it once the undo has finished) makes a new item from a done, cancelled
  or failed one: same origin connector/ref/url, title, body and data, fields re-taken by the trigger's
  `save` rules, pinned to the pipeline's current version. The `seen` row (or the schedule's trigger
  key) is pointed at the new item. Fails when the trigger that made it is gone.
- **Item stages:** `running`, `needs_you`, then `done`, `failed` or `cancelled`. Items made by the
  old stage engine are closed at start, their history kept.

### Several machines

Night Shift's own lease is local. Pipelines don't claim items in the source system, so two
machines watching the same source will both take its items. That includes a headless machine
(`ns run`) and a desktop one.

## 3. Modules and the SDK

The SDK is `src/sdk/index.ts`. The guide is [WRITING-MODULES.md](WRITING-MODULES.md).

- **Kinds of module:** connector types (`defineConnector`), functions (`defineFunction`) and
  provider modules (`defineProvider`).
- **Functions** are what a code Decide, action or monitor step runs when the built-in kinds aren't
  enough. A function declares its step kind, `outputs`, `configSchema` and `writes`, and its
  `run(ctx)` returns `{output, fields?}`, `{wait: seconds}` or a question. It may have `undo(ctx)`.
- **Built-ins** are listed in `src/builtin/index.ts`. Saved configs refer to them by name, so
  those names never change.
- **Folder modules** live in `<home>/modules/<name>/`. The default export is a module or a list of
  them.
  - A folder module loads only once the owner trusts its exact contents. The hash covers every file
    in the folder (`ns module trust <name>`), and any change needs trusting again. What runs is a
    checked copy of the trusted contents, `<home>/module-store/<name>-<hash>`; after a change the old
    copy keeps running until the new contents are trusted. A folder holding links can't be trusted.
  - A module of functions only never loads inside the app. It's read, and each of its steps runs,
    in a sandboxed process (`src/core/sandbox.ts`, `src/sandbox/fn-runner.mjs`): Node's permission
    model limits files to its folder, its step's workspace and what its `package.json` declares
    (`nightShift.permissions`: `network`, `read`, `write`; never Night Shift's data folder) and
    refuses child processes, workers and addons. Built-ins outside a short list (network, SQLite and
    the rest) are disabled before the module loads;
    `fetch` goes through the app, to declared hosts only. `ctx` calls (AI, connectors, state, log)
    are done by the app under the step's grants.
  - A module that provides a connector or provider loads inside the app, with full access, once
    the owner has approved that too (`module.trust` with `full`, kept as `full:<hash>`).
- **Functions never talk to an AI themselves.** Everything goes through `ctx`:
  - `ctx.ai.ask` and `ctx.ai.decide`;
  - `ctx.connectors` (the step's connector and read grants);
  - `ctx.state`, `ctx.once`, `ctx.created`, `ctx.workspace`, `ctx.log`;
  - `ctx.z`: the app's zod, so folder modules need no dependencies.
- **Code Decide step scripts** (`code.script`, a `.mjs` file) run in a separate Node process with its
  permission model: they may read only the script itself, get only `PATH` in their environment,
  get the fields the step `reads` on stdin, and print `{output, fields}`. They time out after
  `timeoutSec` (default 30).

## 4. AI

- **Gateway:** `src/core/ai.ts` routes every call and records it in `ai_calls`. A record holds:
  - provider, model, the task kind, and the reason that model was chosen;
  - pipeline, step, step kind, work item, step run and session;
  - tokens (input, output, cache read, cache write), images, duration;
  - cost in dollars and where the cost came from.
- **Full logs:** each step run records its input (fields, resolved prompt and config), its output
  and fields written. Each AI call records the complete request and response; each connector call
  its input, result and duration. Secret values are replaced with `[secret]` before writing: `scrub` (`src/core/store.ts`) knows every value the engine has read or saved through its `Secrets`, and runs on step runs, tool and AI calls, the timeline, questions and errors. A write waiting for your approval keeps its input as it is. Logs from before that (up to 2.2.19) are gone through once, in the background after start: `maskOldLogs` (`src/core/old-logs.ts`) masks the same columns, the transcripts and the host logs with the secrets saved then, waits for the transcript of a running step, and sets `logs.oldMasked` when nothing is left.
  `ns work step <run id>` shows one step run in full.
- **Where the cost comes from:**
  - `vendor`: a billed cost the vendor reported.
  - `api-equivalent`: a subscription (Claude Code or Codex) isn't billed. Claude Code reports what
    it would cost; Codex reports tokens only, priced like `price` below when a price is known, and
    still marked `api-equivalent`.
  - `price`: tokens × the model's price (`AiGateway.priceOf`), for the model id the call recorded
    (the version that answered), also tried without a date suffix. The owner's price (`models.price`)
    on that id, else on an alias pointing at it, else on the version an alias points to; then the
    listed prices in the same order. A question (one request) whose prompt, cache included, is over
    `price.longContext.above` tokens uses the long-context rates; run usage, a sum of many requests,
    never does.
  - `unknown`.
- **Totals:** a work item's cost is the sum of every call made for it, cache tokens included. The
  canvas shows each step's average and 90th-percentile time and cost, and the overview each
  pipeline's average cost per run.

### Model routing

No model ids are built into the core. Providers list their models at run time; the list is cached
for a day per provider (`models.list --refresh`).

- **Project accounts** (`workspace.providers`, `AiGateway.restrict`): the project of a call is its
  pipeline's, else `meta.project`. When the project lists accounts, `route()` drops candidates
  outside the list before trying any (not added to `skipped`, so no failover mark, no daily cap,
  no wait). With an override (step model, worker provider) naming only outside accounts it
  throws; otherwise fallbacks are filtered too. With no override and nothing left, the project's
  accounts (in listed order, default models) are used, except for a job turned off or an opt-in
  job (`advisor`). Held accounts make the work wait; nothing falls back outside the project.
  Resumed sessions are pinned only to an owner the project allows. `chainFor(task, project)`
  gives the advisor check its restricted chain. `Engine.check` reports a step Model outside the
  project as an error. Calls with no project (provider test, script writer, Assistant without a
  project, `ai.decide`) stay global. A removed account stays in the list (fail closed).

- **Prices and versions** (`src/providers/price-pages.ts`): the vendors' model endpoints carry no
  prices, so `listModels` also reads the vendor's price page (Anthropic's and Google's pricing pages; TypeSafe's
  models page) and sets `price` and `priceFrom: "vendor"`. When the page can't be read (or has no
  table it knows), the module uses its own copy of the current models' prices (`"built-in"`). On
  each refresh the core stamps vendor prices with `priceAt`. A list built from the copy keeps an
  earlier vendor read's prices (`"earlier"`), where its aliases pointed, and versions the copy
  lacks. `models.list` marks an owner's price `"owner"` and gives each provider's `listedAt` (older
  than a refresh: that refresh couldn't list). Pages are read with an 8-second limit and shared
  between providers for 10 minutes (a failure for 1); `NIGHT_SHIFT_NO_PRICE_PAGES=1` turns reading
  them off (the end-to-end smoke test).
- An alias carries `aliasOf` (the version it points to now) and `family`; its versions are listed
  too, with the same `family`. Claude Code's list is the one Claude Code itself gives the
  instance's sign-in (the configured program is started in stream-json mode and sent one
  `initialize` control request, whose response carries `models`; no user message is sent, so no turn
  runs and nothing is billed; see Programs): each alias (`opus`, `fable`, …) pointing at the version Claude Code resolves it to, then
  the versions, priced from the price page. No model names are built in. TypeSafe
  lists its API's names (the aliases) with the models page's alias table, then the page's versions.

- **Task kinds ("jobs" in Settings → AI):** `default` (Most work), `understand` (AI Decide steps,
  `ctx.ai.ask`), `build`, `quick`, `deliver`, `monitor`, `summarize`, `decide`, `image`,
  `advisor`.
- **A step's class** (`modelClass` on AI steps and AI triggers, no default so `graphHash` is
  unchanged): the task kind its own calls are made as (`Engine.taskOf`), which picks the chain and is
  what the call is recorded under. Left out: `defaultClass` in `src/shared/plan.ts` (AI Work and AI
  triggers `build`, AI Decide `understand`, AI Decision Maker `decide`). An AI Decide step with grants is an
  agent run: it's `build` when no account in `understand`'s chain can do those (`AiGateway.runsAgents`; one that's
  only held counts, and is waited for).
  `decide` is refused elsewhere (`classFits`). `Engine.check` reports it, and a class that is
  turned off or an opt-in one with no chain. Module functions have no class. `image` on a step that
  asks or runs an agent takes the image chain, then `build`'s; models tagged only
  `image-generation` are skipped for such calls.
- **`make_image`** (`src/core/image-tool.ts`): an own tool like `ask_advisor`, for agent runs whose
  tools include Write or Edit, when `image` has its own chain with a provider that has
  `generateImage` (`AiGateway.makesImages`). `{prompt, file?, shape?}` calls `AiGateway.image` on the
  image chain (task `image`) and writes the file under the run's folder (or scratch): no path out of
  it, links included, no dot folders, and never over a file the run's own calls didn't make. At most
  `IMAGE_MAX_CALLS` (10) per run. `ImageRequest.signal` ends it with the step.
- **The advisor** (`advisor`, opt-in: `OPT_IN_TASKS` in `src/core/ai.ts`): it never falls back to
  `default`'s chain, so with no chain of its own `chain("advisor")` is empty. When it has one, every
  agent run (`Engine.aiRun`; not one whose class is `advisor`) opens the MCP bridge (even with no grants) with an extra own tool,
  `ask_advisor {question, context?}` (`BridgeSession.extra`), and its system prompt says when to use
  it. A call is an `askFull` on the advisor chain with no step override, task `advisor`, logged on the
  item's timeline; at most `ADVISOR_MAX_CALLS` (5) per run.
- **Job chains** (setting `models.routing`, `src/core/chains.ts`): each task kind has an ordered
  list of steps `{provider, model?, maxDailyUsd?, switchBack = true}`; a kind without one uses
  `default`'s, then the default provider (`default`'s first step, else `isDefault`). An empty list
  turns the kind off. `models.routing` returns what's saved (`routing`) and what each kind uses
  (`chains`); `models.set-routing` sets one.
- **Candidates are tried in order**, and the first available one is used:
  1. The step's `model`, when it isn't `auto`: `provider` or `provider/model` (an override). The
     job's chain follows it (minus the same provider and model) and takes over for any reason a
     chain step is skipped, sign-in included. `modelOnly` (`RouteReq.only`) leaves the chain out; so
     does a provider test (`provider.test`).
  2. Otherwise the module's preference, then the job's chain.
- **A candidate is skipped** when:
  - its provider is missing, paused, signed out, not answering or over a provider budget;
  - it can't do the call (no `run`, no `generateImage`, or `canAsk` refuses the schema);
  - its model is no longer listed;
  - it would stand in for a held one and its `maxDailyUsd` is used up (below).

  The reason is recorded ("Claude Code / sonnet, because OpenAI is over its usage limit").
- **Models turned off** (setting `models.hidden`, `models.offer`) aren't offered in any model list
  and aren't picked by a module's capability request or by `newest:`. A chain that names one still
  uses it.
- **`newest:<prefix>`** as a model follows the newest listed model with that prefix.
- A saved model that disappears shows under Needs attention.
- **Capabilities** (`agent`, `ask`, `decide`, `vision`, `image-generation`, `long-context`,
  `fast`, `cheap`):
  - come from the provider where it can tell;
  - otherwise the owner tags them (`models.tag`).
  - The image-generation dropdown lists every model, not just tagged ones: vendors don't reliably
    say which models make images, so the owner picks. Picking one that can't make images makes
    image calls fail with the vendor's error.
- **Decision maker** (`ctx.ai.decide`, task kind `decide`):
  - picks one of a list of choices from a short context;
  - never gets tools or connectors;
  - a classifier provider like TypeSafe.ai fits here.
- **AI steps with read grants** run as an agent with only those connections (no file tools) and
  end with their answer as JSON; without grants they're a single structured call.

### Providers

- **Claude Code** (`claude-code`):
  - `ask` is `claude -p` with a JSON schema; `run` is an agent session.
  - A run (and a chat, which resumes one) loads no settings files (`--setting-sources ""`;
    managed policy settings may still apply), with `--permission-mode dontAsk`, so its tools and
    allow rules are exactly the request's. `project,local` isn't enough: allow rules in a trusted
    repo's `.claude/settings.json`, or in the folder's `settings.local.json`, would still widen it.
    This also leaves out user and repo hooks, `env`, plugins, skills, output style and model.
    Resumed sessions follow the new run's flags, not those they were started with.
  - That would drop the repo's CLAUDE.md too, so the run's folder is also passed with `--add-dir`
    and `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` is set: the top CLAUDE.md (with its
    `@imports`) and `.claude/rules` of the folder load, as do those of other added folders (without
    imports from outside the run's folder). CLAUDE.md files in subfolders no longer load as the agent
    reads there, so a run that has Read is told in its system prompt to read them (`CLAUDE_MD_NOTE`).
  - `ask` has no tools and loads no settings files either. A session opened by hand is the owner's
    own and loads them as usual.
  - Both kinds of call, and Codex's and the Anthropic provider's runs, are started by
    `src/providers/child.ts` (every stream has an error listener, an end is reported once, the whole process tree is
    stopped) with an allow-listed environment (`child-env.ts`; the account's `passEnv` adds names).
    Secret values are hidden in each line after it is parsed (`src/shared/mask.ts`). A system prompt
    that would make the command line longer than 20,000 characters goes in a temp file, and a command line Windows can't start fails with an
    error naming its longest part.
  - Every run gets deny rules for sign-ins, keys and Night Shift's own records, and for git options
    that leave the repo (`agent-access.ts`), and `Read` of its staged skills. When its shell rules
    allow only named git commands and plain read-only programs (`gitOnlyShell`), its git runs no hooks
    and no file system monitor (`GIT_CONFIG_COUNT` variables, after any the owner passes).
  - A result counts only with `subtype: success`; reaching `maxTurns` fails the run.
  - Auth: the local subscription sign-in, or an API key secret passed only to that run's
    environment.
  - Usage-limit detection pauses the provider until its reset.
  - Sign-in detection holds the provider's work (no retry used, never failed over) and tells the
    owner: a Windows notification ("Sign in to X: its work waits until you do."), a Needs
    attention row with a **Sign in** button, and `ns provider sign-in <id>`. Sign in opens
    `claude auth login` in its own window with the instance's config folder; once the provider
    reports signed in, the held work goes on. In API-key mode there is no sign-in window: the row
    says to enter the key in Settings → AI → Accounts & models.
  - Its model list is what Claude Code offers the sign-in (its aliases and versions, `default`
    left out), marked partial, so explicit ids it doesn't list still work. If Claude Code can't be
    asked (not installed, signed out, no answer in 60 seconds) the earlier list is kept.
- **Codex** (`codex`): OpenAI's Codex CLI.
  - `ask` is `codex exec --json --ephemeral --output-schema <file>` in a neutral folder and the
    read-only sandbox; the answer is the last `agent_message`. Codex's structured output is always
    strict, so the schema is made strict (objects closed, every property required, optional ones
    "or null") and the nulls are taken out of the answer. Schemas with open maps are refused
    (`canAsk`).
  - `run` is `codex exec --json` in the work's folder, streamed into the transcript. Every call has
    `--ignore-user-config`, `--skip-git-repo-check` and `-c approval_policy="never"`; on Windows also
    `-c windows.sandbox=…`, the account's own choice in `config.toml` or else `unelevated`
    (`windowsSandbox`): with none, Codex rejects every command, reads included. A run on Windows
    also gets a Temp folder of its own (`TEMP`, `TMP`), removed when it ends: the sandbox sets the
    permissions of everything in Temp first, which takes minutes on a full one. The system
    prompt is `developer_instructions` (over 20,000 characters: the head of the prompt, on stdin); MCP servers are `-c mcp_servers.<name>={…}` with
    `required=true` and `default_tools_approval_mode="approve"` (the bridge enforces grants).
    A server's secret variables (the bridge's token) go in Codex's own environment and are named in
    `env_vars`, never on the command line; `shell_environment_policy.exclude` keeps them from the
    agent's commands.
    Sandbox: `read-only` when every tool only reads (Read, Glob, Grep, LS, WebSearch, WebFetch) or
    for a dry run, otherwise `workspace-write`. Tool rules aren't enforced finer than that. In a
    project with a workspace, its read-and-write folders are `--add-dir` (when writing), its
    variables and secrets are in the environment, and secret values are hidden in the
    transcript; its shell rules don't apply (the sandbox decides what runs).
  - Codex chooses its thread ids, so Night Shift keeps its own session id and maps it to the thread
    (`providers/<id>/threads.json`, else the transcript's `thread.started`). A resume is `codex exec
    resume <thread>`; a session with no thread starts fresh, and so does a resume that ends without a
    `thread.started` for any reason but a usage limit or a sign-in (Codex's error for an unknown
    thread has no fixed text).
  - Usage: `turn.completed` gives the thread's running total; a run's usage is the difference from
    the total saved after its previous turn. Input excludes cached input (cache reads). It arrives
    only at the end of the run.
  - Auth: every call passes `-c cli_auth_credentials_store="file"`, so login, status and runs
    (which ignore config.toml) agree on where the sign-in is. Subscription uses the sign-in in
    `CODEX_HOME` (the **Account folder**);
    `CODEX_API_KEY`, `OPENAI_API_KEY` and `CODEX_ACCESS_TOKEN` are never passed on from Night Shift's
    environment; API-key mode sets `CODEX_API_KEY` for that child only. Status is `codex login
    status`; Sign in opens `codex login` in its own window.
  - "You've hit your usage limit … try again at <time>" is `usage_limit` with that local time as
    `resetsAt`; "Not logged in" and refresh failures are `signed_out`.
  - Models come from `codex debug models` (hidden ones left out), marked partial.
  - Connector `runTools` (the web-search native backend's WebSearch/WebFetch) have no Codex
    equivalent and are dropped, with a log line.
  - Unless configured explicitly, Codex uses the newest compatible CLI found by `findCodex`.
  - Codex's JSON output doesn't name the model; a call records the model it asked for, or none.
  - `test/codex-live.test.ts` runs against the real Codex when `CODEX_LIVE=1`.
- **Anthropic API** (`anthropic`), by API key. `ask`, the model list and `status` use plain HTTP
  (`fetch` with `x-api-key` and `anthropic-version: 2023-06-01`); `run` starts the user's own Claude
  Code. Night Shift bundles no Anthropic SDK or binary:
  - `ask` uses the Messages API with `output_config.format` (JSON schema). Constraints the API
    doesn't support (number ranges, string lengths, item limits) are removed from the schema sent
    and still checked when the answer is validated. Schemas with open maps are refused (`canAsk`).
  - Refusals and answers cut off at `maxTokens` (default 16000) are reported as errors. The
    API's beta refusal fallbacks (retrying a refused request on another model server-side) aren't
    sent: you choose the models through routing.
  - Optional `effort`. No thinking setting is sent, so each model uses its default.
  - Models come from the Models API, with capabilities from its metadata: structured outputs →
    `ask`, image input → `vision`, 500k+ input tokens → `long-context`. Retired models are left
    out and deprecated ones are marked.
  - The key is required before any call, so nothing falls back to `ANTHROPIC_API_KEY` or other
    credentials on the machine. A bad key (401, `authentication_error`) is `signed_out`; billing
    errors (402) and spend limits are `usage_limit`; network errors and 408/409/429/5xx/529 are
    retried up to `maxRetries` (after `retry-after`, at most 60 s, else an exponential wait with
    jitter), then 429/529 are `usage_limit` with a reset time. Messages never contain the key.
    Messages time out after 10 minutes (and aren't sent again, as they may have been billed), model calls after 60 s. Model lists page with `after_id`.
  - Usage includes cache reads and writes, priced from the owner's price (Accounts & models).
  - `run` (agent runs) spawns Claude Code (`claude -p --output-format stream-json`) with the same
    key, through the `agentCall` arguments and `runAgent` loop it shares with the `claude-code` provider:
    - The run's process gets the shared allow-listed environment, the project's variables, this key, the instance's `baseUrl`, and a config
      folder of the instance's own (`providers/<id>/claude` in the home). It loads no settings
      files (`--setting-sources ""`; managed policy settings may still apply), so no stored
      sign-in or project settings apply.
    - The run's tools, allow and deny rules and MCP servers (`--strict-mcp-config`, from a private
      temp file) are passed as given, with `--permission-mode dontAsk --permission-prompts none`:
      anything that would ask is refused.
    - Sessions use `--session-id`, then `--resume`; a session that was never written starts fresh.
      They live in the instance's config folder, so a failover to another instance hands off with a
      summary.
    - Live usage is reported per API message, so budgets can stop a run mid-way; the final cost is
      Claude Code's own figure. `rate_limit_event`s become limits events.
    - A refused key (typed `authentication_failed`, or "Invalid API key" on stderr) is
      `signed_out`; a rate limit or billing error is `usage_limit`.
    - The program is `claudePath`, else `findClaude` (Programs). When none is installed the run
      fails with a plain error holding the install steps: no `signed_out` code, which would hold
      the account's asks too. `runTimeoutMin` (default 60) and `maxTurns` limit a run.
    - `status` also checks Claude Code and says when agent runs lack it (the account stays ok).
    - Every model it lists is tagged `agent`.
- **OpenAI** (`openai`):
  - `ask` uses the Responses API with a strict JSON schema output.
  - `generateImage` uses the Images API (`gpt-image-*` models).
  - Models come from `/models`; capabilities are guessed from the id and can be retagged.
  - No agent runs.
- **Google Gemini** (`gemini`): the Gemini API over plain HTTP, the key in `x-goog-api-key`.
  - `ask` is `generateContent` with `responseJsonSchema`; `geminiSchema` keeps only the keywords
    Gemini documents (open maps are fine, so there is no `canAsk`). Thought parts are skipped, and
    thinking tokens count as output. The answer records the `modelVersion` that ran.
  - `generateImage` is `generateContent` with the image modality, one request per image; the size
    maps to an aspect ratio and a resolution (`imageConfigOf`). If some of `n` requests fail, the
    images that were made are returned.
  - Models come from `/models` (those that support `generateContent`); capabilities are guessed from
    the id. Prices are the Standard paid rates on Google's page: rates with a "through" or
    "starting" date follow Pacific time, and prompts over 200K tokens become `longContext`. An image
    model's output is priced at its image rate, so its few text and thinking tokens cost slightly less
    than recorded. Cache storage and cache writes aren't priced.
  - A refused key (Google answers 400 `API_KEY_INVALID`), 401 and 403 are `signed_out`; 402 and a
    per-day quota are `usage_limit` (the quota until midnight Pacific); other 429s wait for the
    body's `retryDelay`, and 503 is retried too.
  - No agent runs. `test/gemini-live.test.ts` runs against the real API when `GEMINI_LIVE_KEY` and
    `GEMINI_LIVE_MODEL` are set.
- **TypeSafe.ai** (`typesafe`): a classifier.
  - `ask` maps a schema of booleans, string enums and small integer ranges onto its
    `/v1/systemone` questions, and reports per-field confidence.
  - Other schemas are refused (`canAsk`), so routing moves on to the next choice.
  - The API key (from console.typesafe.ai/keys) is the only credential; it identifies the account.
  - 429 and 529 (overloaded) are retried with backoff, honouring Retry-After. 413 (over 32 MiB)
    and `max_tokens_exceeded` (longer than the model's context) get plain explanations.

### Budgets

All optional and off by default (`src/core/budgets.ts`; Settings → Budgets; `ns budgets`).
- **Budgets** (setting `budgets`): `{id, scope: app|project|pipeline|provider, target?, period:
  day|week|month, limitUsd, warnAt = 0.8, includeEquivalent = false, enabled = true}`. Periods are
  in local time; weeks start on Monday.
  - Past `warnAt` a budget shows under Needs attention.
  - At 100%, an app, project or pipeline budget holds every new AI call in its scope. A provider
    budget makes routing pass over that provider for the next choice; when no choice is left the
    call is held. A held step waits without using a retry and looks again every 5 minutes (or at
    the period's reset, if sooner), so raising the budget frees it soon.
  - Questions and images in flight are reserved at an estimate (their prompt plus 2,000 tokens of answer, or the
    images' price). A new call held only by those looks again after 30 seconds.
  - **Running agent runs stop at once.** Each run reports its usage as it goes (Claude Code: per
    API message; Codex only when the run ends); Night Shift prices it and adds it to what's recorded. When a budget in the run's
    scope is reached — by the run itself, by spend recorded elsewhere, or by a budget lowered
    (checked every tick) — the run is stopped, what it used is recorded, and its work is held like
    any budget hold. It resumes the same session later. A run whose usage can't be priced counts
    only once it ends with a reported cost. Structured `ask` calls are short and aren't stopped
    mid-call.
- **What counts:** cost the vendor reported, or priced from tokens at the owner's price (Accounts & models). A
  subscription's API-equivalent cost counts only when a budget's `includeEquivalent` is on. Calls
  with no known cost are counted and shown, never guessed.
- There is no per-item or per-step cost ceiling.
- `ns limits` lists what holds AI work now: usage-limit pauses, sign-in problems, providers that aren't
  answering and budgets.

### Standing in (failover)

A job's later chain steps stand in for earlier ones; waiting until a limit resets is always the
implicit last step. (The old per-provider `failover` lists are folded into the chains at start and
when a provider config with one is saved, e.g. imported: each entry goes right after its provider's
step in every chain it applied to, then the list is cleared. The first time, a step without a model
also gets the one its provider's Default model / Model for questions / Default image model picked.)
- **When it applies:** a step is used when every earlier one was skipped. If an earlier one was
  held (usage limit, provider budget, sign-in or an outage), the step stands in for the first held one:
  its `maxDailyUsd` applies (today's spend on its provider standing in for that one), and the call
  is recorded as failover. If nothing is left the step waits without using a retry.
- **Recorded:** every call made on a stand-in has `failover_from` set (the first held provider,
  whose spend counts against the step's cap), including later turns of a session kept there; the
  reason reads "Beta, failing over because Alpha …". Usage can be split by "failover".
  `ns limits` shows, for each provider, the accounts after it in some chain.
- **Outages:** `noteOutage` keeps, in memory, until when an account is left alone: `OUTAGE_FIRST_MS`, then
  `OUTAGE_RECHECK_MS` when the next look fails too. A call that works, or saving the account, ends it; calls
  failing together count once. `pastOutages` routes a question or an image again within the call, one try per
  account. When every choice is held, the block's code is `unavailable` only if all of them are outages: any other
  hold has no end. A `status()` with `unavailable` counts as an outage, not a sign-in problem.
- **Sessions in flight:** a step whose run hit a limit is retried within a minute, and one whose provider went
  down at once. If the new route
  is a different provider:
  - Same type and the same `sessionScope()` (Claude Code with the same config folder, Codex with the same account folder, e.g.
    subscription → API key on this machine): the same session resumes.
  - Otherwise a **handoff**: a new session in the same folder whose prompt has the work item, a
    summary of the old transcript (task `summarize`, or its last steps if that fails; marked
    untrusted) and the step's prompt. The timeline says "Continued on X because …".
- **Switching back:** with the stand-in step's `switchBack` on, the next resume after the original is
  free goes back to it (a handoff again unless the scopes match). Off, the session stays on the
  stand-in until it ends.
- Accounts must be ones you're entitled to use under the vendor's terms; Night Shift doesn't hide or
  rotate accounts.

### Agent runs and the MCP bridge

- For each run, Night Shift writes an MCP config holding only the step's read grants:
  - MCP connectors pass through as-is.
  - Built-in and folder connectors are served by the bridge (`out/main/bridge.js`, run as Node by
    the app's own executable). The bridge talks to the app over the pipe with a per-run token that
    ends with the run.
- Every tool call is recorded on the step run.
- Connectors can add run instructions, for example "Slack text is untrusted", and provider tools
  (web search's `WebSearch`/`WebFetch` with domain rules).
- **Tools:** an agent build gets its step's `tools`, else Read/Glob/Grep/Edit/Write in its folder;
  in a git worktree, those plus git status/diff/log/add/commit (no push).
- **Plugin skills** (`src/core/plugins.ts`): Night Shift keeps its own plugin cache in
  `<home>/plugins/`, independent of any AI program's installed plugins:
  - `marketplaces/<name>/`: a cloned marketplace repo (a folder marketplace is read in place).
    Settings `plugins.marketplaces` and `plugins.installed` record them (source, commit).
  - `sources/<marketplace>/<plugin>/`: a plugin with a git source of its own (`github`, `url`,
    `git-subdir`), cloned at the marketplace's `sha` when it pins one. Other source types (npm,
    command) aren't fetched. Relative sources must stay inside the marketplace.
  - A plugin's skills: `skills/*/SKILL.md`, plus the `skills` paths its marketplace entry or
    `plugin.json` lists (a skill folder or a folder of them); named by SKILL.md's `name`.
  - A step's `skills` (`plugin@marketplace:skill`, `plugin@marketplace`, `all`; unambiguous
    `plugin:skill` and `plugin`) are resolved when the pipeline is checked (missing ones are an
    error) and again when the step runs (missing ones fail it). Each run gets `staged/<hash>/<plugin>/`:
    a copy of the plugin with only the picked skills under `skills/`, its usual support folders
    (scripts, references, lib…) and any its skills name, and a `plugin.json` of just name and
    version. Names are compared without case; hooks, `.mcp.json`, `.lsp.json`, agents,
    commands, output styles, monitors, `bin` and `settings.json` are never copied. The hash covers the
    plugin's files and the picks, so a copy is reused until either changes.
  - The run request carries `skills` (`RunSkill`: id, name, description, skill folder, staged
    plugin folder). Routing gives a run with skills only to providers with `loadsSkills`; others
    are skipped ("can't use plugin skills"). Claude Code adds `Skill` to the tools and the allow
    list and `--plugin-dir` for each staged plugin. As no settings files are loaded, the account's
    plugins and personal skills and the repo's `.claude/skills` aren't. Claude Code's bundled skills
    can't be listed ahead of time, so they stay available. Ask-me chats resume with the same
    skills.
- **Project workspace:** in a project with a `workspace`, a run also gets `--add-dir` for each
  folder, read rules only for its own folder, the project's folders and its repos' checkouts, and
  edit rules only for its own folder and the folders marked `write` (bare `Read`/`Glob`/`Grep` and
  `Edit`/`Write` are replaced with path rules); the project's `shell` rules unless
  the step lists its own tools; and the project's `env` plus its secrets (scope `project`) in its
  environment. Logs show only the variable names. A worktree's setup command runs once, before
  the agent, with the same environment.
- **Sessions:** a build's session id is saved before the run starts. After a restart or retry,
  Night Shift resumes the same session (`--resume`; after a restart, by itself); when the build is reached again (a rework),
  it resumes with your `{{feedback}}`. A message other than the step's own prompt (rework feedback,
  a Retry from… note, the answer to "made no change") is saved with the session record (`pending`)
  until a run is done, and sent again when an unfinished session resumes. Transcripts are appended
  under `<home>/transcripts/`.
- **Usage limits (display only):**
  - TypeSafe credit: the `typesafe` provider's `status()` reads `credits_remaining_usd` from its
    balance endpoint (`TYPESAFE_CREDIT_PATH`, unconfirmed) and returns a `credit` `LimitWindow` in
    dollars; a failed read leaves `ok: true`. `checkStatus` stores it with `noteLimits`; the percent
    is derived at read time by `creditWindow(remaining, topOffUsd)` (shared/limits.ts), so a top-off
    change applies at once. `provider.limits` reports `kind: "prepaid"`. Credit never pauses an account.
  - Tones: green < 70%, amber ≥ 70%, red ≥ 90%, black when `state` is `limited` or used is 100%.
  - Claude Code's stream carries `rate_limit_event` lines with `rate_limit_info`:
    `status` (`allowed`, `allowed_warning`, else limited), `rateLimitType` (`five_hour`,
    `seven_day`, `seven_day_opus`, `seven_day_sonnet`), `resetsAt` (Unix seconds) and sometimes
    `utilization`. `limitOf()` (`src/providers/claude-code.ts`) maps one to a `LimitWindow`; the
    provider emits it as a `limits` run event, and never lets a bad field break a run. These fields
    are undocumented and were not verified against a live transcript in this change; a missing
    field leaves the percent unset. Questions (`--output-format json`) produce no such events.
  - Codex: no rate-limit data is read from `exec --json` (not verified); it is shown only as
    limited, with the reset time, when a `usage_limit` error is noted.
  - `AiGateway.noteLimits` keeps the latest windows per provider id in the setting
    `provider.limits.<id>` (merged by kind + label) and publishes `provider.limits` at most once
    per 5 s per account. Setting a pause (`noteError`, `usage_limit`) and `clearPause` always
    publish, past that throttle. The title bar's AI paused notice uses `allPaused()`
    (`src/shared/limits.ts`): every `provider.limits` entry has a `pausedUntil` after now; it
    counts down to the earliest one; `limitsOf` shows a window past its `resetsAt` as 0% and ok. `limits`
    events are consumed in the gateway and never reach workers. `provider.limits` returns them per
    account (`kind`: subscription, api or unknown); the app shows them in the side menu
    (`LimitsMeter`) and in Accounts & models (`UsageLimits`).

## 5. Built-in modules

| Type | Kind | Notes |
|---|---|---|
| `folder` | connector | Intake: `fs.watch` plus rescan, include/exclude globs, path+hash identity. Tools: list, read, write, append, move, copy, rename, delete, restore, each write with an undo hint. A hint carries `expect`, the SHA-256 the file had when the step was done with it (or `none`): undoing leaves a file that has changed since alone. |
| `mcp` | connector | stdio command or HTTP URL plus headers; the server's own tools. A session the server has forgotten (404, or 400 naming it) is started again and the call sent once more; a program that ended is started again. On Windows `startOf` (`src/connectors/program.ts`) starts `.cmd` files npm wrote through node, others through cmd.exe with arguments it can only read as text. |
| `script` | connector | Intake only: runs an owner-chosen program (argument list, no shell; a `.cmd` as in `mcp`) on each check and takes the items it prints as a JSON array or JSON lines of `{ref, title, body?, url?, version?, data?}`. Secrets reach it as environment settings and are scrubbed from logs. A non-zero exit, timeout or bad output takes nothing in. No AI. |
| `web-search` | connector | Backends: provider-native (Claude Code WebSearch/WebFetch), Brave, Tavily. Allowed and blocked domains, max searches per item; pages are untrusted. Pages are read through `outbound` (`src/core/outbound.ts`: each hop's name is looked up, private addresses refused, the checked address connected to, no headers of ours after a redirect to another site), which webhooks and MCP over HTTP use too. |
| `webhook` | connector | `send` posts JSON (Slack/Discord/Teams-style incoming webhooks or any URL). |
| `discord` | connector | `send` with a `channel` (name or ID) posts there as the bot and returns its undo (`delete_message`); without one it posts to the webhook in the secret `url`, which can't be undone. Mentions are off in both, and Test says which channel the webhook belongs to. Secret `botToken`: that, and intake over REST, one item per message that @mentions the bot or its own role (`tags.bot_id`; Discord withholds the text of a message that mentions only the role unless the Message Content intent is on, and then it is skipped and logged) (ref `channel:message`), so mentions of the bot itself don't need that intent; `live` (default on) opens a Gateway socket at the first check (`GUILD_MESSAGES` only) whose `MESSAGE_CREATE` for the bot in a watched channel calls `changed`, so the check runs at the next tick: text always comes from REST and `onePass` is false. A drop signs in anew (no resume) after 1 s, doubling to 5 min, and checks again; close codes 4004 and 4010–4014 stop it until the connection is saved or tested; it never uses the last 20 of the day's session starts; messages by bots and webhooks are skipped, and one the bot has replied to is marked answered. Each check reads back to the newest message the last one read (first check: `lookbackHours`), at most 10 pages. `reply` and `delete_message` (its undo). Reactable: `add_reaction` and `remove_reaction` (its undo), by common name, the emoji itself or `name:id`; both repeatable, and removing one that is gone is fine. A channel that is unknown or answers 403 or 404 doesn't stop the trigger's other channels: the check returns the rest with `problem` (PollResult), which `Intake.startCheck` puts on Needs attention; it throws when every channel fails, or for anything wider (401, a rate limit, no network). `list_channels` gives the text and announcement channels the bot can see (Discord leaves out those without View Channel), each with whether the bot can read its history and post in it (worked out from its server permissions and the channel's overwrites); the app offers them by name (`discord.channels`) in trigger queries, action inputs and a sample's channel question. Channels by name or ID. Replyable. |
| `email` | connector | `send` by SMTP (implicit TLS, STARTTLS, or plain to a local relay) to the configured recipients. |
| `freshdesk` | connector | Tickets in (filter or search); notes, replies, status, priority, tags. Notes and replies are escaped plain text. A search read only in part doesn't move the cursor. Replyable. |
| `slack` | connector | Bot token, plus an optional app token for Socket Mode; one item per thread, its version the latest message not from the bot, its body the latest request (the first message or a later @mention; `data.threadText` keeps the first, and a thread with replies carries `data.conversation`, its latest 50 messages with the bot's marked, so follow-ups are answered in context), marked answered when the bot has posted since the latest request (read from the thread itself, so it holds across restarts, pipelines and databases); channels, @mentions, messages without one (`notMentioned`: neither the message nor its thread's first message mentions the bot, so a mentions pipeline and a not-mentioned one split a channel), reaction trigger, DMs; live events are noted in a log kept for `lookbackHours` (those a check may want also in `connectors/<id>/events.jsonl`, read back at the next start), then acknowledged, and each poll picks from it by its own query, so pipelines sharing the connection don't take each other's; app manifest generator (`slack.manifest`); `mentions` says which marks in posted text work; channels picked by name (`slack.channels`) in connector settings, trigger queries and action inputs. Replyable and reactable (React to source reacts to the request the item was taken in for, `data.requestTs`; the bot's own reactions never trigger). |
| `github` | connector | One GitHub account (repos come from the pipeline's project); issues and PRs matching a search as intake; issue and PR tools. A code host. Replyable. See [GITHUB.md](GITHUB.md). |
| `azure-devops` | connector | One Azure DevOps organization or Server collection (repos `project/repo` come from the pipeline's project); work items (WIQL) and PRs matching the same search language as intake; the same tools as `github`. A code host. Replyable. `azure-devops.work-item-types` lists the organization's work item types (projects of its repos) for the New work item type dropdown. See [AZURE-DEVOPS.md](AZURE-DEVOPS.md). |
| `claude-code`, `codex`, `anthropic`, `openai`, `gemini`, `typesafe` | providers | See §4. |
| `reply-to-source` | action | Answers where the item came from, through the origin connector's `reply`. |
| `react-to-source` | action | Adds (or with `remove`, takes away) an emoji reaction on the message the item came from, through the origin connector's `react`. |
| `git-push` | action | Pushes the branch a git build made, never forcing. A branch with no commits beyond `origin/<base>` isn't pushed: the step returns `{kind: "end"}` and that branch of the item ends without following a line. On a shared branch "nothing to push" is against `origin/<branch>`, a rejected push fetches and merges `origin/<branch>` (`--no-edit`) and pushes again (a conflicting merge is aborted and fails the step), and after the push the worktree is removed when clean, releasing the lease. A worktree counts as there only when its folder holds `.git`: a folder left at its place without one is cleared before the worktree is made again. Before a worktree is removed or a leftover cleared, `stopStrayProcesses` (`src/core/stray-processes.ts`) stops process trees left running from inside it: processes whose command line names a path in it, each with its same-program parent when that parent's own parent is gone; nothing under the engine process is touched. `agentBuild` also calls it on the worktree before the setup and the run, unless another branch of the item is running. Every repo the item added with `add_repo` and changed is pushed too (`changed_repos`). |
| `open-prs` | action | Opens (or finds) a pull request in each of the item's `changed_repos`, the repo it started in last; `input: {title, body, draft?, closes?}`. Writes `prs`, `pr`, `pr_url`, `pr_count`, `pr_list`. A pipeline without it doesn't offer `add_repo` to its agents. See GITHUB.md. |
| `watch-prs` | monitor | Reads the pull requests of work on a shared branch in every repo it spans (`input: {branch?, repo?, pr?}`; no branch: the item's `prs`) and returns the one to act on, with `ready`, `count`, `left`, `partial`, `merged`, `progress`. |
| `close-prs` | action | Closes those pull requests and, with `deleteBranches`, deletes their branches (`input: {branch, repo?, comment?}`). |
| `cancel-items-for-ref` | action | `store.listWork({ref})` (input `ref`, template, else the item's `origin_ref`), keeps the project's items other than this one whose `origin_ref` matches (`refStringMatches`, case ignored), and `cancel`s those not done or cancelled (plain cancel, so shared-branch commits are kept). Returns `{kind: "wait", sec: 10}` while any of them is in `cancelling` (undo not finished), then writes `cancelled` (ids, kept in item state across the waits) and leaves by `done`. |
| `work-status` | action | `src/core/work-status.ts`. Reads the store only: the project's items by state, those that ended in the last `days` (14), the ones `about` names (references, ids, words in titles; the newest 2,000 are searched) with their step runs, and per pipeline what its triggers' last checks left at the source for want of space (`Intake.leftAt`, in memory). Titles, links, steps, times, reasons; no bodies, results, questions or costs. Leaves out test items, the item's own pipeline and any pipeline that has this step. Writes `work_status`, scrubbed. |
| `mark-blocked` | action | For items a `blockable` connector's trigger took: optionally `link_issues` (`blocked_by`), then reads `impl.blockers(ref)`; open blockers set the `seen` marker and output `blocked`, else `not blocked`. |

**Samples** (`samples/*.yaml`, `src/core/samples.ts`, `ns example list|show|add`): one pipeline file
each, plus a `sample:` block with its title, team and the questions it asks. `${question}` in its
strings is filled from the answers on the parsed document (`fillSample`), which also gives the
pipeline and the sample's own connections ids that aren't taken. `npm run samples` bundles the files
into `src/core/samples.generated.ts` (a test checks it is current; the host builds under Vite and
`ns` runs under tsx, so neither reads the files at run time). `example.add` checks the answers (on
disk too), works out the change to the project (a boundary gains the repo and connections; a project
without one gets one only when the sample needs a repo's checkout for worktrees), checks the pipeline
against the project as it would be, and imports through the same code as `pipeline.import`
(`importDoc`) in one transaction; `dryRun` writes nothing. Every sample except Folder organizer,
Status chatbot (it only reads Night Shift's own work, replies, and shows 👀 meanwhile) and the SDLC set puts an Ask me before each action. Folder organizer moves clear matches automatically
and asks when uncertain; the SDLC set (`sdlc-intent`, `sdlc-spec`, `sdlc-build`, `sdlc-mergeable`,
`sdlc-reset`) runs issues to merged pull requests on its own, held by labels and asking with `onSource` only when stuck, and uses the item's
`{{data.repo}}` everywhere but its trigger's search. `test/samples.test.ts` checks this (its `UNATTENDED`
list) and `test/e2e-samples.test.ts` runs the others against fakes.
**Sample groups** (`samples/groups/*.yaml`, bundled as `SAMPLE_GROUP_FILES`, parsed into
`SAMPLE_GROUPS`, `example.groups`): a title, description, team and Markdown guide; members are the
samples whose `sample.group` names the file (at least two). The SDLC set is the `sdlc` group.
`example.add` and `pipeline.copy` save the pipeline with `unreviewed: true`; `pipeline.overview`
passes it on, the Pipelines rows and the canvas show **Not reviewed**, and `pipeline.mark-reviewed`
removes it. `Engine.setRunning` refuses to start a pipeline that is `unreviewed`, `savePipelineSync` never turns
one on, and the Start buttons are off for it. `pipeline.upgrade` pauses each running pipeline it saves
(`setPipelinePaused(id, true, {forReview: true})`, recorded in the setting `reviewPausedPipelines`)
unless its owner had paused it; `pipeline.resume` refuses a paused `unreviewed` pipeline, and
`pipeline.mark-reviewed` resumes it only when the pause is still the upgrade's (`resumeAfterReview`).
Any other pause, resume or Stop makes the pause the owner's.
The upgrade dialog draws the dry run's before and after YAML with the canvas (`Preview` with `marks`):
`diffPipelines` (`src/renderer/pages/pipeline/upgrade-diff.ts`) compares triggers, steps and sub-pipelines
by id (positions ignored) and lines by ends and output, and lists the changes in words.
`pipeline.docs` returns the documentation for a pipeline's canvas (`docsFor`, `src/core/samples.ts`): its
sample's, or that of the sample's group: the sample its `origin` names, else the one `sampleOf` finds (the
largest share of its steps, id and kind, still there, at least half).
**Versions and origin.** Every sample has a required `sample.version`, and `samples/versions.json` records
each sample's version and a content hash (`sampleHash`, `src/core/sample-versions.ts`: the parts that decide
what runs and what setup asks; titles, descriptions, customization notes, names and positions don't count). `npm run samples`
(`checkVersions`) fails when a sample changed without a version raise, or a version went down, and
rewrites the record otherwise. `example.add` sets `PipelineConfig.origin` (`{sample, version, answers,
connectors?}`, owned by the host like `unreviewed`): `savePipelineSync` keeps the stored origin on every
save (only an upgrade or a restore sets it), copies and exports keep it, and `exportable` drops the folder and
checkout answers from exports and backups. `updateFor` (`src/core/samples.ts`) gives a pipeline's
`update` (`pipeline.overview`, `pipeline.update-status`): a higher bundled version than the origin's, or,
without an origin, a recognized sample at version 2 or more (`upgrade: false`); `pipeline.dismiss-update`
stores the version in the setting `samples.dismissedUpdates`. `pipeline.upgrade` (`planUpgrade`) refills
the sample from the stored answers plus the owner's (`fillSample` with `keep`: the pipeline keeps its id,
the sample's own connections keep theirs), merges it into the pipeline (id, name, project and running are
kept), and saves all the pipelines asked for in one transaction as a build with
source `upgrade`, Not reviewed. The merge is three-way (`mergeUpgrade`, `src/core/upgrade-merge.ts`, pure):
the untouched sample the pipeline was made from, the pipeline now, and the new version. What only the sample
changed is taken. Each place the owner changed is an `UpgradeChoice` (`src/shared/upgrade.ts`): one per box
setting, per entry of `tools`, `skills` and `grants`, per rewired output, and per connected set of added or
removed boxes with their lines. Positions, descriptions and customization notes don't count: the owner's
notes are put on the result whatever was picked (`carryNotes`), and the note of a box that is gone goes in `notes`. `choices` (`{pipelineId: {choiceId or
all: "mine" | "sample"}}`) answers them; a dry run draws an open one as kept, and an apply with one open saves
nothing. The untouched sample is kept in `graph_versions.sample_base` on each build made from a sample (the
build itself can hold kept edits, so it can't be the base of the next upgrade): NULL is a build from before,
which is its own base; `''` is a file import, whose base isn't known, so every difference is a choice
(`baseKnown: false`). A copy takes its original's base. A dry run returns the before and after YAML, the
`choices`, `notes` (lines that can't be kept), `customizations` (`{id, name, note, gone?}`, the customization notes to show again), `edited` (there are choices), the questions to answer and the
problems;
`example.add --from` is New from latest. A new pipeline never gets the id of a deleted one (`pipelineTaken`: an id with
version history is taken), since the deleted one's items are still under it; `pipeline.import` refuses such an id
in another project while it has unfinished items. An upgrade keeps the pipeline's project. Tests: `sample-versions`, `sample-origin`, `sample-upgrade`, `upgrade-merge`,
`sample-update-notice`.
`example.list` returns each sample's `codeHost` (`SampleCodeHostNeed[]`: `kind`, `name`, `connection`,
`description`, `usedBy`, `setting?`), worked out once per sample by `sampleRequirements`
(`src/core/sample-requirements.ts`): the sample is filled with stand-ins (connection inputs by their
ids, `owner/repo`, text inputs as markers swapped for their defaults) and read with `requirementsOf`.
The sample page's Requirements are built from it by `requirementSections`
(`renderer/pages/pipeline/sample-requirements-view.ts`). A canvas opened on a pipeline that is
`unreviewed` (or just made) runs `pipeline.requirements` once per open (`checkOnOpen`).
The format is in `samples/README.md`: `ask-the-bot`, `stuck-prs`, `folder-summarizer`, `folder-organizer`,
`support-reply-drafts`, `request-routing`, `weekly-digest`, `issue-to-pr`, `status-chatbot` and the SDLC set.

## 6. GitHub and Azure DevOps (code hosts)

The GitHub connector, git workspaces, `git-push` and the samples are described in
[GITHUB.md](GITHUB.md); the Azure DevOps connector in [AZURE-DEVOPS.md](AZURE-DEVOPS.md).

Both are **code hosts** (`codeHost` on the connector type): one contract in
`src/codehost/tools.ts` (tool names, inputs, result shapes, project access levels, the project
pipeline schema), so the engine (git workspaces, `git-push`, `repos`, `co_author`,
`delete_branch`), project validation (`project.put` checks the repo against the host's
`repoPattern`), `project.repo-choices`, the Projects page, the git workspace picker and the
trigger search designer treat them alike. A pipeline moves between them by changing connection
ids.

### Pipeline requirements (Setup)

What a pipeline needs on its code host (labels; GitHub issue types and Azure DevOps work item
types):

- `src/core/requirements.ts`: `requirementsOf(pipeline, connectors, projectRepos)` works the list out
  with no network, from trigger searches (`label:`, `type:` via `qualifiers`/`reposIn` in
  `src/shared/github-search.ts`), `add_labels`, `remove_label`, `create_issue`, `set_issue_type`, a
  schedule's `list_issues` and `labels contains '…'` rules, plus the optional `requirements` key of
  `PipelineConfig` (`Requirement` in `graph.ts`: `connector`, one of `label`/`issueType`, `repo?`,
  `color?`, `description?`). Names holding `{{…}}` are left out. `expandRows` makes one row per repo (`unresolved` when the repo can't be told). `normalize` drops an empty list.
- `src/shared/requirements-script.ts` (pure, also used by the window): `requirementsScript(rows,
  "bash" | "powershell")` writes one `gh label create` per missing GitHub label with per-shell
  single-quote escaping, and comments for what it can't create.
- `src/host/requirements-check.ts`: `checkRequirements` reads `list_labels` / `list_issue_types`
  once per connection and repo with `callAsOwner`, 4 at a time, and never throws for a failed read
  (`unknown`); `setupRequirements` checks again and calls `create_label` for labels still missing on
  GitHub.
- Commands: `pipeline.requirements` (read), `pipeline.setup` (write); `ns pipeline requirements
  <id> [--script bash|powershell]` and `ns pipeline setup <id> [--yes]` (y/N prompt in the CLI).
- `create_label` (write) is in the shared code host tool list; Azure DevOps throws.
- UI: **Setup…** (`pipeline/Setup.tsx`), and a notice after Start and after a sample import.

### Project backup

`ProjectConfig.backup` (`src/core/config.ts`) keeps a project's configuration in a folder of a
repo the owner has (`src/core/backup.ts`). `backupFiles` is pure: `project.yaml`, one
`pipelines/<id>.yaml` per pipeline (the `pipeline.export` document, from the shared `exportDoc`,
with `running: false`) and a README. `runBackup` works in a detached worktree at
`<home>/backups/<project>/<repo>` (never a named branch, so projects share a checkout), fetches,
rebuilds the folder from the database, commits with the checkout's git identity (`--no-verify`,
`[no ci]` in the subject; `***NO_CI***` in the body for Azure DevOps) and pushes without force. A
non-fast-forward push is rebuilt on the new tip (3 tries); in PR mode with no open PR it moves to a
timestamped branch. PR mode calls `find_pr` and `create_pr` as the owner (`callAsOwner`).

`Backups` owns the debounce timers and a queue per checkout. The engine's single `store.onConfig`
calls it (`touched(kind, id)`) next to publishing `config.changed`; `budgets.set` calls
`touchedAll()` because budgets live in settings. The status is the setting `backup.state.<id>` and
the topic `backup.changed`; it never goes through `putConfig`, so it can't trigger itself. Commands:
`project.backup`, `project.backup-status`; CLI: `ns project backup|backup-status`. Validation in
`validate("project")` never touches the disk; a bad checkout is reported when the backup runs.

## 7. Notifications

- **Desktop** (`src/host/notifier.ts`):
  - New questions and approvals, a provider that needs a sign-in, and failed work become Windows
    notifications. Clicking one opens the app on that page.
  - The first notice is sent at once; the rest within a minute are combined into one.
  - Quiet hours hold notices until they end.
  - Settings: `notify.settings` / `notify.set` (`enabled`, `quiet`, `flash`).
  - Taskbar flash: the notifier posts `attention` (open needs count, `flash` setting) to main when
    either changes. `src/main/attention.ts` flashes the taskbar button while needs are open, the
    window is unfocused and it has been shown once (a hidden start waits); focus or zero needs
    stops it. It ignores quiet hours and `notify.enabled`. Main sets the AppUserModelID
    (`com.ianlee74.night-shift`, or the exe path in a dev run) so notifications show.
- **The owner** (Settings → App → You, `owner.get` / `owner.set`): a name, and optionally a
  connector tool that each Ask me question is sent through (a Slack DM, an email). Its `input` may
  use `{{question}}`, `{{title}}`, `{{id}}`, `{{pipeline}}` and `{{url}}`. A failure is noted on the item and
  never affects the work.
- **Anything else is an action step.** A notice to a channel or a person is a write in the
  pipeline, like any other. By convention any connector with a write tool `send {text, title?}`
  carries messages: `discord` (the notice's own `channel`, else its webhook's), `email` (recipients come from its settings only), `slack` (the
  notice's own `channel`, else the connector's `notifyChannel`), `webhook`. Settings → Connectors
  can send a test message (`connector.test-message`). A folder module can add another the same
  way; see [examples/notify-channel](examples/notify-channel/README.md).

## 8. Processes, CLI and security

- **Main** (`src/main`): the window (size and place restored; `titleBarStyle: "hidden"`, so the
  renderer draws the title bar (including the AI paused notice) and drives minimize/maximize/close over `ns:window`, with close
  going through the same confirm), single-instance lock, close = quit
  (with a confirm when steps are running), login item (`--hidden` starts minimized), notifications,
  secrets (Electron `safeStorage`), opening a file with its default app for the host's `open.path`
  desktop op (only folders and allow-listed document types, `opensInApp`, checked again in main), updater. `ns:update` (`state` / `install` / `check`, same sender check as
  `ns:window`) serves the title bar's Update Now; main pushes the `update.state` topic.
  Main holds a quit until the host has stopped (`stopHost`, 4 s at most), and stops it before an update's
  installer starts. A host that stops by itself is started again after 1, 2, 5, 15 and 30 s
  (`HostRestarts`); after that a dialog says why (**Try again**, **Open the logs folder**, **Quit**).
- **Host** (`src/host`, a utilityProcess): store, modules, engine, command table, pipe server.
  - Secrets are asked from main per use. They are never sent to the renderer, logged, or passed to
    the CLI.
- **Renderer:** reaches the app only through `window.nightShift.call/on`. It has no Node and is
  sandboxed.
- **CLI** (`ns`): the named pipe `\\.\pipe\night-shift-<user>-<random>`, a new name each start that the
  host writes to the home's `pipe` file (`newPipeName`, `currentPipe`), with the install token from the
  home folder. A request may be 1 MB, or 40 MB once its token is known to be good; a longer one is
  answered `too_large`. `ns` takes control characters out of what it shows (`plain` in `src/cli/format.ts`).
  - Every app command is reachable with `ns call <command> [json]`; `ns commands` lists them.
  - Exit codes: 0 OK, 1 error, 2 not allowed, 3 not running (or the engine went away during
    `ns run`), 4 (`EXIT.waiting`) `ns run --until-idle` ended with items waiting on an answer.
  - **Headless mode.** `Night Shift.exe --headless` (`parseMode` in `src/main/mode.ts`) is the same
    Main and host with no window and no updater: closing a window doesn't quit (and skips the
    confirm), a second `--headless` launch is a no-op (a plain second launch still calls
    `showWindow()`, so `ns start` attaches a window), and `app.stop` or the host's `quit` message
    ends it. Main passes `NIGHT_SHIFT_HEADLESS=1` to the host; a pipe failure then posts `fatal`,
    and Main prints it and exits 1. Secrets stay in Main (`safeStorage`), so they're per Windows
    user. `AppStatus.headless` and `AppStatus.focus` report the mode.
  - **Focus.** `pipeline.focus {ids|null}` (`Engine.setFocus`) is a session-only hold in memory:
    `holdOf` returns `"focus"` for a pipeline outside it, after `all`, `project` and `pipeline`. It is part of the step hold too (a focused-out pipeline doesn't drain).
    The engine publishes `app.paused {focus}`; the host posts `{type:"focus"}` to Main, which keeps
    it and returns it as `NIGHT_SHIFT_FOCUS` on every `startHost()`, so it survives a host restart
    and ends when Main quits.
  - **`ns run`** (`src/cli/run.ts`, `src/cli/dashboard.ts`) is a pipe client: it attaches (`app.ping`)
    or spawns the app headless, calls `pipeline.start` (and `pipeline.focus` for `--only`), then
    polls `app.status`, `pipeline.overview`, `work.list`, `needs.list` and `limits.list`. `diffEvents`
    turns two polls into events. `--until-idle` tracks the items it sees active and exits 0, 1 or 4
    (an error need, kind `error`, is a failure; other needs are waiting on a person). There is no
    auto-approve.
  - `ns pipeline export <id> > p.yml` writes a pipeline file (`nightShift: 3`): the pipeline, the
    connectors and presets it uses, and secret names but never values. `ns pipeline import p.yml
    --project <id> [--dry-run]` (into that project, or the one the file names) checks it against the file's own connectors and those already here, makes what's
    missing (existing connectors are kept as they are), stops the pipelines, and prints the
    secrets to set. A `nightShift: 2` file is upgraded on import (`upgradeFile`); a `nightShift: 1`
    file is refused. A `kind: project` file is refused with a
    pointer to project import.
  - **Project files** (`src/core/project-export.ts`, commands in `engine-commands.ts`): a
    `nightShift: 3` document with `kind: project`, `project`, `connectors`, `presets`, `pipelines`
    (stopped), `versions`, `budgets` (the project's own), `secrets` (names) and `needs`. `needs`
    lists values left out because they only make sense on one computer (`{at, kind, repo?,
    connector?}`: repo `path`, `folders[].path`, `worktrees.folder`, and per connector type the
    `MACHINE_KEYS`: folder `dir`, mcp `cwd`/`command`/`args`, script `command`); `backup` and the
    project's AI accounts are never exported. `project.export` scans the whole document with
    `SECRET_VALUE` and refuses (bad_args, with each path) on a hit. `project.import-plan` (read)
    lists, per file connection, same-type candidates; `matchKey(type, config)` decides a strong
    match (the same GitHub sign-in kind/app, ADO organization, Freshdesk domain, Slack base URL,
    MCP url, Folder dir, e-mail host+user, web-search provider; other types match on type alone).
    `project.import` rewrites the document (`rewriteImport`: a new project id if taken, free
    pipeline ids that also have no version history, connection ids mapped everywhere including
    workspace and secrets, `model: provider/x` of a provider that isn't here becomes `auto` or the
    chosen one, the `needs` values put in place, budgets re-targeted) and writes project,
    connections, presets, pipelines, versions and budgets in one transaction. A dry run does the
    same inside the transaction and rolls it back. A connection whose type isn't loaded blocks the
    import (untick its pipelines). Existing connections are never changed; secrets are asked after
    the import (filtered by the module's `secretWhen`). The wizard is
    `settings/wizard/ProjectImport.tsx`, the modal `settings/ProjectExport.tsx`.
  - **Project zip and icon.** The exported file is a zip (`src/core/zip.ts`, on `node:zlib`; host
    and core only, never imported by the renderer): `project.yaml` (the document above) plus
    `icon.png|jpg|webp|svg` at the root; `project.icon` in the YAML holds the entry name, never
    bytes. It is named `<id>.night-shift-project.zip`; the format stays `nightShift: 3`. Import
    takes a zip or bare YAML (older files); bare YAML that names an icon imports without it, with
    a note. `readZip` parses the central directory and refuses encryption, zip64, methods other
    than stored and deflate, unsafe names (absolute, `..`, backslash, drive letter, NUL),
    duplicates, more than 200 entries, entries over 10 MB (20 MB in total), a deflate that runs
    past its declared size (zip bomb) and CRC or size mismatches; entries are only looked up by
    known name and never written to disk. The host caps the input at 25 MB. The icon lives in the
    `project_icons` table (migration 16: `project`, `mime`, `data`, `updated_at`), not in
    `ProjectConfig`, so `project.put`, `project.list` and the repo backup don't carry it. The host
    accepts PNG, JPEG and WebP by magic bytes, and SVG by its root element, up to 256 KB
    (`src/core/project-icon.ts`). An SVG must also pass `src/core/svg-icon.ts`: UTF-8, well-formed,
    in the SVG namespace, no internal DTD subset, no scripts. The app sends an SVG unchanged, and
    scales any other image to fit 256×256 and saves it as PNG. SVG icons are shown only through
    `<img>` with a `data:` URL, never inlined: that is what stops scripts and external loads, and the
    host's check is not a sanitizer. Commands: `project.icons` (read,
    `{id: data URL}`), `project.icon-set` `{id, data}`, `project.icon-clear` `{id}`; `project.export`
    also returns `zip` (base64), `fileName`, `icon`; `project.import-plan` and `project.import` take
    `{zip}` or `{yaml}` and return `notes` (the plan also `icon`, a data URL). `project.import`
    stores the icon inside the import transaction, so a dry run leaves none. `project.remove`
    deletes the icon. `ns project export --out <file> | --yaml`, `ns project icon <id> <file> | --clear`.
  - `ns pipeline copy <id> --project <id> [--name "…"] [--dry-run]` (`pipeline.copy`) saves a copy of a
    pipeline in a project: a fresh id from the name (taken ids get `-2`, `-3`…), stopped and `unreviewed`, the same
    graph and connections; it returns the copy's problems in that project. `dryRun` returns the
    copy (repos moved) and its problems, and saves nothing; the New pipeline wizard calls it
    (debounced) for an existing target project to draw the Preview and list problems.
    `Engine.check` in a project with a workspace also flags, as errors with `at`: each box using a
    connection the project can't, literal `input.repo`/`input.ref` repos outside the project, a
    git worktree needing `branch`, `git-push` needing `push` for upstream git workspaces, and
    `NEEDS` tools (`delete_branch`, PR and merge tools) above the repo's access.
  - `ns pipeline test <id> "title"`, `ns pipeline start|stop|pause|resume|check <id>`, `ns overview`,
    `ns work step <run id>`, `ns work release <branch id>`.
  - Ask me: `ns ask list`, `ns answer <id> --choice C` (or `ns answer <id> "text"`),
    `ns ask preview|open|session <id> [--stop]`, `ns ask chat <id> "message" [--stop]`.
  - **Tab completion:** `ns completion powershell` prints a completer for command words (taken
    from the help text) and for pipeline, preset, connector, provider and project ids (asked of
    the running app, with a short timeout; nothing when it's down). **On by default:** the
    installer runs `ns completion install`, which adds the script in a marked block to PowerShell
    7's profile (created if missing) and to Windows PowerShell's profile if one exists (a new one
    would only error under that shell's default Restricted execution policy, which Night Shift
    doesn't change). The uninstaller runs `ns completion uninstall`, which removes only that block.
    Installing again replaces the block; the profile's own lines and encoding are kept.
- **Processes** are spawned with argument arrays only, never through a shell, except a project's
  setup command (owner's text, `shell: true`, in the new worktree, with the project's env; its
  output has the project's secret values replaced) and the project's `shell` Bash rules for agents.
- **Threat model:** `SECURITY.md` (repo root) is the published one: reporting, supported versions,
  agents, tools and grants, credentials, untrusted input (the trust gate above and its residual
  risks), plugins and modules, and the local pipe. Change it in the same commit as any change to
  what those parts can do.

**Home:** `%LOCALAPPDATA%\night-shift`, or `night-shift-dev` for unpackaged runs, or
`NIGHT_SHIFT_HOME` when set. Up to v2.0.8 the names ended in `-2`: at start (after the single-instance
lock, never for `NIGHT_SHIFT_HOME`) `moveHome` (`src/main/home-move.ts`) renames an old home to the new
name and leaves a link at the old one; a Night Shift 1 `night-shift` folder is renamed `night-shift-1`
first; if anything fails the app keeps using the old folder and retries next start. `resolveHome` (used
by the CLI) is read-only. It holds:
- `night-shift.db` (SQLite);
- `secrets.json` (encrypted values) and `secrets.json.bak` (the copy before the last save, used when the
  file is damaged; the damaged one is kept as `secrets.json.damaged-<time>`);
- `modules/`, `transcripts/` and `workspaces/`;
- `connectors/<id>/` (what a connection keeps itself, `ctx.dataDir`; removed with the connection);
- `window-state.json`;
- `update.json` (the app update found but not yet installed, and the one declined; main only);
- `update-backups/` (database copies taken before each update, 10 newest; main only);
- `install-token` (the CLI's key to the pipe) and `pipe` (its name);
- `logs/`.

### Worktree folders

A git workspace's worktree goes in `<folder>/<item>-<step>` for a project with `worktrees.where:
folder`, in `<checkout>.worktrees/<item>-<step>` for `beside`, and otherwise (`data`, the default)
in the app's default worktree folder: the `worktrees.defaultFolder` setting (Settings → App;
`worktrees.get`/`worktrees.set`; CLI `ns worktree-folder [path|--clear]`) as
`<defaultFolder>/<project id>/<item>-<step>`, or `<home>/workspaces/<item>/<step>` when it isn't
set. The worktree's folder is saved with the item, so changing a setting only moves new ones and
clean-up always finds the old ones.

When an item is done or cancelled, `cleanup` removes its worktrees, then the emptied
`dirname(ws.dir)` (`<item>-<step>`), then every empty folder under `<home>/workspaces/<id>`
(`src/core/workspace-folders.ts`; `rmdir` only, never recursive, links are not followed). A
cancel repeats the pass after undo. `prune()` also sweeps `<home>/workspaces/<id>` of done,
cancelled or unknown items that aren't busy, undoing or chatting; failed items are skipped.

### Data retention

Cost, timing, the run's path and timeline records are kept forever. Settings → App shows both
settings and the disk the transcripts use; CLI: `ns retention [days] [--logs days]`.
- **Transcripts** of finished work (done, cancelled or failed) are removed after
  `retention.transcriptDays` days (default 90, 0 keeps them); a failed item retried after that
  starts a fresh session. Only folders named by a work id directly under `<home>/transcripts` are
  removed, never one whose work has a step running.
- **Full logs** (step inputs and outputs, AI requests and responses, tool calls) are removed after
  `retention.logDays` days (default 30, 0 keeps them).
- **Project log** entries (`project_log`, below) are removed after `retention.projectLogDays` days
  (default 0: kept forever). Removing a project deletes its entries.
- The engine checks every 6 hours and when a setting is saved.

### Project log and the Projects page

- **Table** `project_log` (migration 15): `id`, `project`, `at`, `level` (`info`, `success`,
  `warning`, `error`), `title`, `text`, `pipeline`, `work_id`, `step`, `step_run`, `test`; index
  `(project, at)`. The project is the one the pipeline was in when the entry was written, so a
  pipeline moved later leaves its old entries behind. `Store.addProjectLog`, `projectLog` (keyset
  on `id`, `q` is an escaped `LIKE` on title and text), `deleteProjectLog`, `pruneProjectLog`.
- **Function** `project-log` ("Write to the project log", in `BUILT_IN_FUNCTIONS`; `Engine.projectLog`).
  Input `{text, title?, level?}`; `text` and `title` are filled with `fillTemplate`, scrubbed with
  `scrub()` and clipped to 20 000 and 300 characters. It needs no Ask me: nothing leaves the PC, so
  `checkPipeline`'s public-repo warning skips it (and only it). It notes `{log}` as the step input,
  logs a `night-shift/project-log` tool call, publishes `project.log.changed {project, id}` and leaves
  by `done`. Test items write too (`test = 1`); cancel doesn't undo it.
- **Commands:** `project.log` ({id, before?, limit?, level?, pipeline?, q?} → `{entries, more}`),
  `project.log-write` ({id, text, title?, level?}; no pipeline or item), `project.summary`
  ({id, from?, to?}; `projectSummary` in `reports.ts` reads `work` and `ai_calls` for the project's
  pipelines, with the Spend project rule, and `project_log`; its `recent[]` rows carry `ref`, an `ItemRef | null` from `itemRef()`). CLI: `ns project log | log-write | summary`.
- **Page** `projects` (side-menu section after Home): cards, then tabs Summary, Log and Settings
  (`tab`, `id` and `add` params). `src/renderer/pages/Projects.tsx`, `projects/Summary.tsx`,
  `projects/Log.tsx`; the settings editor is `settings/Projects.tsx` (`ProjectSettings`),
  with its parts in `settings/Project*.tsx` and the cards in `settings/ProjectCards.tsx`. Settings' old `tab: "projects"` links redirect.

### Programs (Claude Code and Codex)

Night Shift uses these two programs when the user has installed them, and never installs them.
`src/providers/programs.ts` (Node built-ins only, so the CLI bundle stays light) is the one
resolver:

- `findClaude(env)` (async) runs `--version` on every copy it finds and takes the newest that runs,
  with discovery order breaking ties: `claude.exe` on the PATH, `%USERPROFILE%\.local\bin\claude.exe`
  (where Claude Code's own installer puts it), the real program behind an npm `claude.cmd` shim, then
  the Claude desktop app's own copy, `%LOCALAPPDATA%\Claude-Data\*\claude-code\<version>\*\claude.exe`
  (an undocumented location; the version folder changes with each app update, so the path is never
  stored). With none that runs, the first found, else the bare name. Versions are remembered per file
  until the file changes. `findCodex(env)` probes PATH entries and, on Windows, npm, local desktop builds
  and the registered Codex Store app. The highest CLI version supporting `debug models --help`
  wins, with discovery order breaking ties. A configured command overrides discovery. Saved
  Claude Code and Codex accounts show the chosen executable and version in provider settings
  (engine command `provider.program`).
- `userPath()` (Windows) merges the process PATH with the user and machine `Path` read with
  `reg.exe query` (no shell, 5 s limit, `%VAR%` expanded), because a running app's PATH doesn't
  see a program installed afterwards. The result is cached and used by the providers' resolvers.
- `checkPrograms({ freshPath })` resolves each program and runs `<program> --version` (10 s limit);
  it is found only if that exits 0. It returns the id, title, path, version, `installUrl` and
  `installSteps`. `PROGRAMS` holds the steps and official links (shown, never run).
- The `claude-code`, `anthropic` and `codex` providers resolve the program on each call unless the
  user set one. A missing program gives the install steps in the error or status text.
- Surfaces: the engine command `programs.check` (`{ fresh? }`), Home's first-run block **AI
  programs on this computer** with **Check again**, `ns programs [--fresh] [--ini FILE]` (run in the
  CLI process, so it works while the app is closed; the installer uses it), and the installer page.
- Claude Code's model list uses the stream-json control protocol: spawn
  `claude --output-format stream-json --verbose --input-format stream-json --setting-sources ""`,
  write one `{"type":"control_request","request_id":…,"request":{"subtype":"initialize"}}` line,
  read stdout until a `control_response` with that `request_id`; `response.response.models` is the
  list and an error response is the error. The protocol is undocumented, so a change in a Claude
  Code version shows as a failed list (60 s limit); `CLAUDE_LIVE=1` tests check it against the real
  program. `setSpawn` swaps how programs start, for tests with a fake Claude Code.
- Terms of use for subscription sign-in through Night Shift: see `docs/VENDOR-TERMS.md`.

### Packaging

- `npm run dist` builds a per-user NSIS installer into `dist/` (after `npm run installer:programs`,
  which writes `build/programs.nsh` from `src/providers/programs.ts`; a test fails when it is stale).
  - It bundles no vendor SDK or program: `@anthropic-ai/*` and `@openai/*` aren't dependencies, and
    there is no `asarUnpack`. `npm run installer:check` (`scripts/check-installer.ts`, run by the
    release workflow after electron-builder) fails if `dist/win-unpacked` holds a `claude`/`codex`
    program, an `@anthropic-ai` or `@openai` path, `app.asar.unpacked`, or such a package in `app.asar`.
  - The installer is an assisted wizard (`oneClick: false`, `perMachine: false`,
    `allowElevation: false`): Welcome, Install, **AI programs**, Finish. `customInstallMode` forces
    the current user, so the "all users" page is skipped. The AI programs page (`build/installer.nsh`)
    runs the installed `ns programs --fresh --ini <file>` and shows what it found, with the install
    steps and links from `programs.nsh`, and a **Check again** button; it never blocks Next and is
    skipped for silent installs (`/S`, Update Now, winget) and updates. The installer never downloads
    or runs a vendor installer.
  - The installer adds `resources\bin` (`ns.cmd`) to the user's PATH and removes it on uninstall.
  - Bundled skills go in `resources\skills`.
  - `LICENSE.txt` and `THIRD-PARTY-NOTICES.md` go in `resources` through `extraResources`. `npm run notices` generates the notices from `package-lock.json` and `node_modules`; `test/third-party-notices.test.ts` fails when they are stale.
- The updater (`UpdateController`, `src/main/update-state.ts`) always checks the GitHub release
  feed (`ianlee74/night-shift`): 5 s after start (retried every 30 s while the engine can't say
  whether `update.auto` is on) and every hour. `check()` returns a `CheckResult`
  (`up-to-date` / `available` / `error` / `unavailable`) taken from the updater's events, shares
  one in-flight check, and skips the feed while downloading or installing. Background errors are
  only logged. `update.auto` (off by default) gates the background download and the idle
  install (only when nothing is running). Update Now in the title bar runs
  `quitAndInstall(silent, runAfter)` right away, after a confirm when steps are running.
  Settings → About's Update now (`ns:update` `update-now`, `updateNow()`) checks, then does the
  same as Update Now when a newer version is found, and returns an `UpdateNowResult`.
  A found version is remembered as `pending` in `update.json` (dropped on `update-not-available`
  or once the running version is not older). If it is still pending at the next start, the first
  `update-available` shows the startup prompt (Update now / Later, waiting for the window to be
  restored after a `--hidden` start); Later stores `declined` so that version doesn't prompt
  again. With `update.auto` on, a downloaded update installs silently on quit
  (`autoInstallOnAppQuit`, set in `beforeQuit()`); when it is off, or the engine can't say, it doesn't.
  Before any install the controller calls its `backup()` dependency
  (`writeUpdateBackup`, `src/main/update-backup.ts`): `VACUUM INTO` a `.tmp` file in
  `<home>/update-backups/`, renamed to `night-shift-v<version>-<YYYYMMDD>-<HHMMSS>.db` (UTC, `-n`
  on a clash), then pruned to the 10 newest by the name's stamp. `start()` backs up when the
  `backedUp` flag is false; `beforeQuit()` (called first in `before-quit`) does the same in `ready`
  or `error` with `downloaded`, covering install on quit. A failure is logged
  (`update backup failed: …`) and never blocks the update; the flag stays false so a later attempt
  retries. Only `night-shift.db` is copied.
- CI (`.github/workflows/ci.yml`): on every pull request and push to `main`, on `windows-latest`,
  in parallel jobs: `typecheck` (`npm ci`, `npm run typecheck`) and four `tests` shards
  (`npm test -- --shard=i/4`). A last `test` job, the check `main`'s ruleset requires, passes only
  when all of them passed.
  - Test databases skip SQLite's flush after each write (`test/setup.ts` mocks `node:sqlite` with
    `synchronous = OFF`); those flushes were most of the engine tests' time on the runner. The
    app's own database is unchanged.
  - `vitest.config.ts` marks tests slower than 800 ms (`slowTestThreshold`); that's the goal for
    each test.
- Releases are automatic (`docs/RELEASING.md`). Four workflows:
  - Release now (`.github/workflows/release-now.yml`): every push to `main` (and Run workflow). Its
    `plan` job runs `npm run release:plan` (`scripts/release-plan.ts`): the commits on `main`'s
    first-parent history since the latest GitHub Release, each mapped to its merged pull request
    (`collectChanges`), and the biggest bump among them (`releaseLevel`, `plannedVersion` in
    `src/shared/release.ts`): a `release:none|patch|minor|major` label wins, else a conventional
    title (`feat:` minor, `!` or `BREAKING CHANGE:` major, `docs:`/`chore:`/`test:`/`ci:`/`build:`
    none), else patch. With a version it sleeps 1800 s (not on Run workflow), plans again from a
    fresh fetch, and calls Build installer with target `candidate`. The concurrency group cancels
    the run on a newer push, so releases wait for 30 quiet minutes. Read-only token, plus
    `id-token: write` on the candidate job for signing.
  - Build installer (`.github/workflows/build.yml`, `workflow_call` only): the one build, in two
    jobs. `prepare` installs packages with their scripts, tests and compiles the app, with a read-only
    token. `build` packs, signs and checks it, in the GitHub Environment `release` (deployment rule:
    `main`) with `id-token: write`, and installs with `--ignore-scripts`. Actions are
    pinned to commit SHAs (Dependabot keeps them fresh) and there is no npm cache.
  - Order: for a version input, `npm run release:check -- X.Y.Z` (plain) and
    `npm version X.Y.Z --no-git-tag-version`. Then a signing-variables check, typecheck, tests,
    `electron-vite build`, `azure/login` (OIDC, right before the build), and
    `electron-builder --win --publish never`. The signing steps run only when the job's `SIGNED` is
    `true`: always for `dry-run`, never for `unsigned`, and for `candidate` or `test-feed` once any
    `SIGN_*` repository variable is set (then the check needs all of them). Until then a release is
    built and published unsigned, with a warning in the run and a SmartScreen note in the release
    notes.
  - Signing is release-only: `electron-builder.yml` has none, so `npm run dist` and CI build
    unsigned. The workflow passes Azure Trusted Signing settings as `-c.win.azureSignOptions.*`
    overrides from repository variables (`SIGN_ENDPOINT`, `SIGN_ACCOUNT`, `SIGN_PROFILE`,
    `SIGN_PUBLISHER`, `AZURE_*`) plus `-c.forceCodeSigning=true`, so a signed run that can't sign
    fails.
    electron-builder installs the `TrustedSigning` PowerShell module at build time, unpinned
    (an accepted risk).
  - `publisherName` is the certificate's CN only. It is written to `resources/app-update.yml`, and
    electron-updater requires an installed app's update to be validly signed with that CN. Changing
    the identity breaks updates for existing installs. An unsigned build has no `publisherName`, so
    its installs accept any update, and moving from unsigned to signed later keeps updates working.
  - Checks before anything is public: `npm run installer:check` (no vendor code; `app-update.yml`
    has the feed and the `publisherName`), `npm run release:signatures` (every `.exe` in
    `dist/win-unpacked` and the installer: Status Valid, CN equals `SIGN_PUBLISHER`, timestamped;
    signed runs only)
    and `npm run release:smoke` (`scripts/smoke-install.ps1`: silent install, files and PATH,
    signatures, silent uninstall).
  - The installer, blockmap and `latest.yml` are the run's artifact `night-shift-installer-<version>`
    (14 days). Build installer never uploads a release.
  - Publish (`.github/workflows/publish.yml`): `workflow_run` of Release now on `main`, its own
    concurrency group, never cancelled. `npm run release:candidate` (`candidateVersion`) takes the
    version from the run's artifact name, or nothing if the run built none or `main` has moved past
    its commit. It downloads the artifact, checks it (`candidateAssetsProblem`: `latest.yml` is for
    that version and names files that are there), checks `main` is still the run's commit, commits
    `package.json`/`package-lock.json` as `chore(release): vX.Y.Z [skip ci]` and pushes `HEAD:main`
    (with the deploy key `RELEASE_DEPLOY_KEY` when set, else `GITHUB_TOKEN`; main's ruleset must
    allow it), then runs `gh release create vX.Y.Z --target
    <commit> --generate-notes` with the three files and a signed/unsigned note, and checks with
    `gh release view` that the release is published (not a draft or prerelease) and has all three.
    The `version` output (which gates the check, `website` and `winget`) is set only once the
    release exists. A Publish that pushed the commit but failed to create the release is recovered by
    running Release now by hand: it plans and builds the same version, and an unchanged version makes
    no commit.
  - Release (`.github/workflows/release.yml`, Run workflow only) takes `target`: `dry-run` (signed,
    no upload, installer attached as an artifact), `unsigned` (no signing or signature checks, no
    upload) or `test-feed` (signed once signing is set up, built as the plain `version` input with
    `-c.publish.repo=night-shift-test-feed`, and uploaded to `ianlee74/night-shift-test-feed` with
    `TEST_FEED_TOKEN` by a separate job). The test feed lets an installed app update between two
    test versions without touching the real feed.
- winget (`winget` job in Publish, after `publish`; `needs.publish.outputs.exe` is the installer name
  from `latest.yml`): runs only after a release, with the repository variable `WINGET_PACKAGE_ID`
  set, on `windows-latest`, with no checkout and no npm. It downloads `wingetcreate.exe` from a
  versioned URL, checks a SHA-256 written in the workflow, and runs `wingetcreate update` with the
  secret `WINGET_TOKEN` (a classic PAT) to open a PR in `microsoft/winget-pkgs`. The manifest is
  `nullsoft`, user scope, default `/S` switches, so a winget install shows no pages and doesn't start
  the app. winget and the updater agree on the version because the uninstall key
  (`HKCU\...\Uninstall\<UUIDv5(appId)>`, DisplayName `Night Shift` from `nsis.uninstallDisplayName`) never changes and every install, including an in-app
  update, rewrites its `DisplayVersion`. `winget upgrade` closes a running app (the installer's
  `/SD IDOK` prompt) and doesn't restart it. `release:smoke` checks exit code 0, `DisplayVersion`
  against `latest.yml`, and prints the `ProductCode` for the manifest.
- Version numbers: `package.json` on `main` holds the latest released version; only Publish changes
  it. electron-builder takes the version from `package.json`, which Build installer sets to the
  planned version before building.
- The local scripts (`npm run dist`) keep `--publish never`.
- A published release reaches installed apps through the updater above within about an hour.
  Builds at `2.0.0-dev.*` use electron-updater's `dev` channel and never see a plain release, so the
  first release must be installed by hand.
- Releases are unsigned until signing is set up (see above), so SmartScreen warns about them. Once
  signed, SmartScreen may still warn about a new identity until it builds reputation. The owner runbook is `docs/RELEASING.md`.

## 9. UI

Pages (`src/renderer/pages`), all fed by app commands and push topics:
- **Home:** totals, Needs attention (grouped problems, each with one action), and one row per
  pipeline (`pipeline.overview`, sorted by name with `byPipelineName` in `shared/pipeline-order.ts`, id breaking ties; while all projects are shown and some pipeline is in a project, `groupByProject` puts them under one heading row per project, A to Z, with **No project** last): a state dot (green running, amber paused, red stopped), the description, problems to fix, Start/Stop, Pause/Resume (Pause disabled when stopped), items in flight, needs you, today's runs and average
  cost and run time, each with a trend arrow (`RunStore.versionTrend`: the current build's average per finished non-test item against the newest earlier build that has finished items; ▼ green / ▲ red, none under 1% or on a first build; `trendOf` in `shared/trend.ts`). On Spend, `usage.summary` and `api.usage` breakdown rows carry `prev` (the same key in the comparison range, null when absent) while compare is on, and tiles colour their delta when lower is better. A row opens the pipeline's canvas.
- **Work:** every item across pipelines, with search and filters, and Needs you. An item's page
  shows its fields, branches, step runs and timeline, and the Ask me card. Its header has a summary card (Stage, Cost, Run time, and Attempt when retrying) and a step bar of run time per step; Steps lists runs one per line with running totals, folding back-to-back repeats. The sums are pure helpers in `pages/work/totals.ts` (`itemCost` also feeds the AI calls tab; run time follows the ledger's `runMs` rule). `work.list` returns `ref` (an `ItemRef` from `shared/reference.ts`: `label`, `full`, `url`; null when the source has no number) and `needs.list` returns `workRef`. `work.list` and `work.ledger` take a `ref` filter, run in `Store.listWork` over the origin ref, the release tag and every link's ref (exact; a digits value matches a `#N` or `!N` suffix), so a `ref:` search on the Work page reaches past the loaded rows. Both also take `project` (its pipelines via `workScope` in `reports.ts` → `Store.listWork({ pipelines })`; a project with no pipelines returns nothing, and a `pipeline` outside the project returns nothing) and, for `work.ledger`, `active`. The Work page pages with a growing limit: `work.list`/`work.ledger` with `limit: shown + 1` (`PAGE` = 25, `pages/work/paging.ts`; the extra row says whether there is more). A sentinel below the list is watched by an `IntersectionObserver` (root `.main`, 300px margin); `wantMore`/`nextShown` grow `shown` by `PAGE`, re-checked after every load so a page can't be requested twice. The All chip has no count, and the count beside the search reads "N shown". Plus an `active: true, limit: 500` pair merged in by `mergeRows` so old active items stay under the Active, Running and Waiting chips. Opened plainly (page `work`, no params) it starts on the Needs you chip if any open need is in scope (project and pipeline), else All. This is decided once, when `needs.list` first answers (`pages/work/chips.ts`).
- **Pipelines:** the canvas (`pipeline.live`), whose top bar names the pipeline's own project (the
  draft's while editing; `pipelineProjectLabel` in `project-avatar.tsx`), with **Live** (a strip of whole-pipeline totals under the top bar: `pipeline.live` returns `summary` from `RunStore.liveSummary`, counts of items not branches: active, running, waiting, needs you, done and failed in the last 24 hours; each count links to Work or Needs you; counts per step, with the items behind each count on hover: `pipeline.live` returns `items` beside `live`; items per line,
  time and cost per step) and **Edit** (add steps from the Add panel on the left of the canvas, by click or by dragging a kind onto the canvas; draw lines, select several boxes (Shift/Ctrl/⌘-click, Shift-drag a rectangle) and drag them or a sub-pipeline's frame border as one, Auto-arrange (each sub-pipeline in a band below the main flow), an inspector per step; Save
  checks the graph). A code host trigger's search (GitHub, Azure DevOps) is built as a sentence (the search designer, widget `code-search`; Azure DevOps offers its own subset, `conditionsFor`), with
  **Matches now** (a preview) from `trigger.preview`, a countdown above each trigger and **Check now** on it (`trigger.check-now`) and the repo's labels from `connector.read` (`list_labels`). Also the pipeline file, Test item on a trigger, examples, and the **New pipeline** wizard (`pipeline/NewPipeline.tsx`: Project, Start, then Choose, Set up, Review for samples or Details, Review for the rest, with a shrink-to-fit preview and the footer pinned; nothing is written until the last button; Home's first run opens it with the `new` param). Samples go in a cart (`SampleChooser.tsx`: a list by team with groups, and a sample or group page); Set up (`SampleSetup.tsx`, `sample-cart.ts`) merges the cart's questions by kind, label and what they refer to (`questionKey`), skips inputs with a default, puts samples with nothing new on the page where their questions were asked (`planPages`), fills in connections, repos and checkouts from the chosen project (`autofill`: worked out again when the project changes, and never over an answer the user gave or cleared), and dry-runs `example.add` for each sample on the page; Create adds them one by one, dropping each from the cart once made. Its **Describe it to the Assistant** start opens the Assistant in design mode (below) and sends the optional brief (`designInAssistant(brief)`) once. **Copy a pipeline** calls `pipeline.copy`, opens the
  copy in Edit and, when it went to another project, asks the Assistant (`askInAssistant`: a new
  conversation, sent once that canvas is open so the editor's pipeline is attached) to review it
  for the new project.
- **Spend:** usage (`usage.summary`: range, compare, breakdowns, CSV), AI providers (`usage.summary` with `providers: true` also returns `providers`: a cost series by provider and one row per provider with its models nested, built from the same rows as the totals, by the provider that answered; Summary's **Cost by AI provider** chart uses it too, and its link opens the tab on Summary's range), AI calls (`runs.list`) and API usage (`api.usage`: connection calls from `tool_calls`, plus trigger checks and blocker lookups counted per hour in the `api_counts` table by `Runs.countApi`, recorded in `Engine.pollConnector` and `recheckBlocked`; `markBlocked` logs a `blockers` tool call). The charts are drawn at the width measured for them, 320 to 760 units (`pages/spend/chart-size.ts`), so their text keeps its size in a narrow card.
- **Settings:** connectors, providers, models, budgets, projects, modules, app (You, theme,
  global pause, steps at once, starting and updates, retention).
- **Help:** the user guide ([USER-GUIDE.md](USER-GUIDE.md)) with contents and search; `/guide
  [topic]` and `ns guide [topic]` open or print it, and command `help.guide` returns it.
- **Ctrl+K** opens the Assistant; **Pause all** is the global pause. Every Assistant question
  carries the user guide as trusted reference, plus the catalog's file shape and the named
  modules' sections when the question is about pipelines. It also carries what the owner is
  looking at: pages report the pipeline open on its canvas (and the selected step or trigger) or
  the work item in the inspector through `useViewing`, and the Assistant attaches that pipeline's
  `pipeline.show`, `pipeline.live`, `work.list` and `runs.list`, or the item's `work.show`, with a
  note naming it. A plain question also attaches `pipeline.show` (optional, so a pipeline deleted
  since doesn't fail the ask) for up to two pipelines not on screen: ones named in the question by
  name or id (`mentionedPipelines`), then ones the conversation's earlier answers were about
  (`discussedPipelines`, read from each answer's `attached`, `editing` and `item`), both in
  `src/renderer/assistant/context.ts`, within the attach limit. Each ask's provider, model, tokens and cost are written to the host log.
  With a pipeline's canvas open, the canvas registers itself (`useEditorHandle` in `lib.ts`) and a
  plain question sends `editor: {pipeline, config}`, the config as it is in the editor (unsaved
  changes included), in place of `pipeline.show`. The host then attaches it as `editor.pipeline`
  with `connector.list`, `function.list` and `connector.tools` (each connection's tools by id:
  name, access, description; the error for one that can't be listed), always sends the catalog, adds the editing rules to
  the system prompt and asks for `changes: [{label, pipeline}]` (the whole pipeline as YAML) next
  to the answer. Each change is read with the editor's id and running state, positions filled in
  (`placeNew`), checked against `PipelineConfig` and the graph checker, and returned with its
  problems; invalid ones are dropped with the reason (`dropped`). Nothing is saved: a change's
  button puts its config in the canvas's draft in Edit mode (opening the canvas if needed), after
  checking the pipeline hasn't changed since the ask (a fingerprint of the config); a closed
  canvas takes it once the pipeline has loaded (`src/renderer/waiting-change.ts`), and refuses it if
  it changed by then. Save or Discard there decides. Both the owner's messages and the answers render as markdown.
  **Comparisons** are worked out in code (`diffSettings`, `src/core/pipeline-diff.ts`: settings by
  box and line with old and new values, secrets removed, at most 36,000 characters of JSON,
  shortened and said to be `incomplete` beyond that), so the AI only explains them. A plain question
  with an editor always carries `editor.changes` (the draft against the saved pipeline, with the
  checker's problems), also when the draft is too big or secret-shaped to send whole
  (`draftAttached: false`, `withheld`; the saved `pipeline.show` goes instead, outside the attach
  limit). Versions a question names are found by `versionTokens` and `planComparison`
  (`context.ts`): the pipeline named, on screen or discussed that knows the most of them, attached as
  `pipeline.diff` (at most two, three versions); one version is compared with the saved pipeline
  and, when the draft has unsaved changes, sent as `editor.since`, which the host attaches as
  `editor.changes-since`.
  A question goes to the AI as soon as it's sent (Ctrl+Enter); there is no confirm step for AI, only for
  `/run` of a write command. Conversations are saved as they go in the `assistant_sessions` table
  (schema 8) through `assistant.session-save`, with the panel's entries (their buttons are data:
  a page to open, text to run, a command, or a change for a pipeline's editor) and the AI history; `assistant.sessions`,
  `assistant.session`, `assistant.session-archive` and `assistant.session-delete` back History.
- **Pipeline versions** (`major.minor.build`): `graph_versions.version` is the build (the number work
  and step runs pin to); migration 12 adds `major`, `minor`, `content_hash`, `source` (`save`,
  `import`, `bump`, `restore`, `run`, `migrated`, `describe`) and `note`, and `graph_version` on `ai_calls` and
  `tool_calls`. `Runs.saveVersion` normalizes, then makes a build when `contentHash` (everything but
  `running`) differs from the newest; `putPipeline` and `pipeline.import` call it, and `versionOf`
  (item start, retry) is the safety net. Commands: `pipeline.versions`, `pipeline.version`,
  `pipeline.version-raise`, `pipeline.restore` (through `putPipeline`), `pipeline.compare`
  (`Runs.compare`: item figures by the item's final version, step figures by each run's own),
  `pipeline.diff` (read: the settings that differ between two builds, or one and the saved pipeline).
  `exportDoc` adds a top-level `versions` map; import reads major.minor from it.
- **Trigger descriptions**: `Trigger.description` (up to 500 characters) is written by people only;
  `graphOf` leaves it out, and `boxes()` shows it as the box's hover text, or `tipOf` text made from the
  trigger's settings when there is none (steps fall back to their kind's help the same way).
- **Customization notes**: `customizationNote` on `Step` and `Trigger` (up to 2,000 characters) is the
  owner's note on how it differs from the sample. Like a description, `graphOf`, `stepHash` and
  `sampleHash` leave it out and `contentHash` keeps it. Presets don't hold one (`preset.from-step` drops it,
  `preset.update-step` keeps the step's). `boxes()` gives it as `note`; the canvas draws its icon and note
  with `CustomizationNote.tsx` (a popover outside the canvas's zoom, placed by `note-place.ts`). Upgrades
  show it again (`UpgradeReview.tsx`), and `keepNotes` (`src/host/assistant.ts`) puts back one the Assistant's
  AI left out of a change. Test: `customization-note`.
- **Step descriptions** (`src/host/step-describe.ts`, `StepDescriber`): `Step.description` is for
  people, so `graphOf` and `stepHash` leave it out (a description change is not a new graph and
  doesn't flag a preset) while `contentHash` keeps it (it still saves a build). The engine calls
  `onPipelineChanged(id)` from its `store.onConfig`; the host sets it to `describer.queue` (3 s
  debounce, one pipeline at a time). `describer.sweep()` runs at host start and every 10 minutes,
  and `pipeline.describe` ({id} or {all}, `ns pipeline describe`) runs it now. One `ai.askFull`
  per pipeline (task `quick`, stage `step-describe`, up to 20 steps per call) with the name, kind,
  prompt, question, rule `if`s, outputs, `writes` keys and neighbours of each empty step, never
  `input`, `config`, scripts or item data; a prompt or question matching `SECRET_VALUE` is
  dropped. The write-back runs in `store.tx` and sets only steps that are still empty and still
  have the `stepHash` they had when asked, then `putConfig` and `saveVersion(…, "describe")`;
  it skips `putPipeline` (no problem check, `running` unchanged). No provider, a paused app or
  project, or a failing call skips without error and retries on the next sweep; a step asked for
  and not answered is remembered (`tried`) until it changes. The canvas merges a description that
  lands while there are unsaved edits into the draft (`mergeDescriptions`).
- **AI Analysis** is the built-in skill `/ai-analysis` (the canvas's **AI Analysis** button calls
  `askInAssistant({pipeline, text: "/ai-analysis"})`). The renderer first runs the read command
  `pipeline.analysis-data` (`Runs.versionAnalysis(pipeline, saved)`: matches every `graph_versions` row whose
  `graphHash(normalize(parse(data)))` equals the saved pipeline's (recomputed per build, not the stored
  `hash` column, which is written once and goes stale when schema defaults or migrations change; a row
  that won't parse falls back to its stored hash), so A→B→A counts both A's; test items, `origin_ref` `test-…`,
  are counted apart; Ask me waits come from the gap between a `needs_you` step run and the next on
  the same branch). With nothing finished it stops, with no AI call. Otherwise one `assistant.ask`
  carries `pipeline.analysis-data`, `models.prices` (compact price list, async) and `models.routing`,
  plus `editor`, so one combined change is offered; when the editor config can't be sent
  (too large, secret-shaped) the answer has `changesOff` instead.
- **Research** is the built-in skill `/research [work id]` (kind `ai`, one `assistant.ask` with no
  tools). `researchTarget` (`slash.ts`) takes the id typed, else the open item. The renderer attaches
  `work.research-data` (read: the item, branches, failed and last 15 step runs, failed AI calls, open
  and recent needs, the Ask card, the last 30 timeline events, the last 40 events of the newest AI
  session, fields; every part cut, whole result kept under one attachment's 40k so the failure
  isn't lost to the cut from the end; the transcript reader is shared with `work.transcript`),
  `pipeline.version` (or `pipeline.show`), and, when `connector.tools` lists them, `connector.read`
  `get_issue` and `list_comments` for the origin. Those two are **optional attachments**
  (`Attach.optional`): a failure becomes `{unavailable: message}` in the data instead of failing the
  ask; `attachProblem` still refuses write commands up front, and optional ones count toward
  `MAX_ATTACH`. For `research` the schema gains `fixes: [{kind, step?, branch?, label, why}]`
  (`kind` from `FIX_KINDS`). `validateFixes` checks each against the live item (stage, running,
  branches, open needs, the pipeline's step ids), mirroring the Work panel's buttons, keeps at most
  3 without duplicates and returns `fixes` and `droppedFixes` on the answer; no AI text is ever a
  command. The renderer's `fixAction` turns a fix into a button: changes via `/run <command>` (which
  confirms), cancel via `/cancel N`, opens via navigation. The Work panel's **Research** button
  calls `researchInAssistant(id)` → `runInAssistant("/research N")` (`ns:run-in-assistant`); the shell
  opens the panel and the Assistant starts a new conversation (or reuses an empty one), closes the
  History view and submits. Above the answer a card says which item it is about: a `research`
  conversation entry (`ResearchSummary.tsx`), a snapshot of the item's number, title, pipeline, stage
  and source saved with the conversation. `askAi` adds it right before the call, so a failed call
  keeps it and a refused one leaves none. The source comes from `item.ref` in `work.research-data`
  (`itemRef`, null without an origin connector; worked out on the host because `originData` is cut);
  made-up refs (test and scheduled items) aren't shown, and only http(s) URLs become links.
- **Reporting an issue** (`/report`, a skill of kind `report`) is another mode, exclusive with
  designing. The title bar's `ReportButton` starts it with `runInAssistant("/report")`, the same path
  as **Research**, and ignores the second click of a double-click. Each message is one
  `assistant.report-draft` call (write; one AI call, stage `assistant`, task `default`, sharing
  `ask`'s lock) that returns a scrubbed structured draft and `ready` (the AI's word, and
  `reportReady`). The AI still never writes: filing is `assistant.report-file`, run only from
  the card's File issue button (it refuses any origin but `ui`). It uses a `github` connection through `callAsOwner` (`list_labels`, `list_issue_types`,
  `create_issue` on the fixed repo `REPORT_REPO`), keeps only `ALLOWED_LABELS` (`src/shared/report.ts`),
  and uploads the screenshot with the connector's non-tool `uploadImage` (logged by the gateway as
  `upload_image`) to the `report-screenshots` branch; an upload failure doesn't stop the filing.
  Screenshots come from `desktop.capture` (main's `window.capture`, `capturePage` of the page area,
  PNG plus a thumbnail in `<home>/reports`, pruned after 30 days); `desktop.copy-shot` and
  `desktop.reveal-shot` serve the fallbacks. `assistant.report-context` and `assistant.report-shot`
  are reads (the latter is never attached to an ask).
- **Designing a pipeline** is a mode of an Assistant conversation, started by `/design-pipeline`
  (a skill of kind `design`) in the open conversation; by Pipelines → New pipeline → Describe it to the Assistant
  (`designInAssistant` in `lib.ts`, which the shell and the panel listen for) in a new one (and the panel goes full screen; a successful import docks it and opens the first pipeline's canvas), unless
  nothing's been typed in the open one; or by `assistant.ask` returning a `design` brief (its
  schema's `design` field, filled when the owner asks for a new pipeline to be made), which turns
  the conversation the answer landed in into a design and sends the brief as its first message. A `design` entry (`on: true|false`) marks where it
  starts and stops; while on, plain text goes to the host's design chat (`src/host/designer.ts`)
  instead of `assistant.ask`. That chat is the night-shift-pipeline skill run as an agent with only
  Night Shift's own tools over the MCP bridge (read modules, examples and the catalog; list an
  existing connection's tools (`list_tools`, i.e. `connector.tools`) and the projects (with their
  repos), connectors, presets and pipelines set up (`list_existing`); read an existing pipeline's
  whole file (`read_pipeline`, i.e. `pipeline.export`, key-shaped values masked); write one
  draft file into `<home>/pipelines`, checked at once with a dry-run `pipeline.import`). The panel
  calls `design.start` lazily with `{project, history, draft, pipelines, onScreen, editing}` (the
  conversation so far; the id of a draft written earlier in it, which the new chat may rewrite;
  the pipelines the conversation's answers were about or the owner named, at most 3; the one open
  on its canvas, whose file goes as context only unless it is also one of those; and which has
  unsaved changes in the editor); the history, the draft's YAML and those pipelines' exported files
  go with its first message, later ones resume the AI session. `design.say` returns
  at once; the panel follows `design.changed` / `design.show` until the reply ends, then adds the
  reply and any notes as entries and the turns to the conversation's AI history. The draft shows
  as a `draft` entry (moved under the reply that checked it); its Import calls `design.import`
  only when the check on the card is the chat's latest, and the import itself refuses a file
  changed since that check. A chat imports its draft once while what it made exists: the
  `imported` mark (in `design.show` too) counts only while one of its pipelines is still saved, so
  after they're deleted the draft imports again, and the card shows Import again.
  Diagrams (display only; they never change what Import, the draft hash or the editor guards do):
  `DraftSummary.pipelines[].graph` holds `{triggers, steps, edges, subpipelines?}` with only the fields the diagram
  reads (ids, names, kinds, method, function, outputs, rules' `then`, `else`, x/y, edges), never
  settings, prompts or secret names; it is built from the parsed file in `summarize`, and a failed
  check whose YAML parsed still carries a graph-only summary (entries saved before it have none and
  draw nothing). The Assistant and the designer write a flow sketch as a fenced block with the
  language `night-shift-pipeline` (one pipeline's `{name?, triggers, steps, edges}`, x/y optional);
  The parser (`src/shared/markdown.ts`) reads headings, paragraphs, lists (`-`, `*`, `+`, numbered,
  `[ ]`/`[x]` task items), fenced code, tables (outer pipes optional; a table, rule or heading ends a
  paragraph or list item's text), quotes and rules. `inlineTokens()` is the one inline tokenizer
  (code, strong, em, del, links, `<br>`, escapes; `_` is not emphasis inside a word) used by the app,
  the website and `plain()`. `tidyAnswer()` unwraps a whole-answer ```` ```markdown ```` fence and turns
  literal `\n` into line breaks when the text has no real ones; the Assistant applies it to AI entries.
  `Markdown` takes a `blocks` map that only the Assistant fills, so Help shows it as code, and a
  sketch that doesn't parse stays a code block. Change offers draw `changes[i].config` with marks
  from `diffMarks(editing.config, config)`. All three use the shared pure model
  `src/renderer/pages/pipeline/diagram-model.ts` (`diagramOf`, `describeDiagram`, `diffMarks`), which
  the website's static diagrams (`scripts/site/diagram.ts`) use too; the app's `PipelineDiagram`
  builds React elements only (no raw HTML). Chats live in memory, at most 20 (the oldest idle ones go, with their
  folders under `<home>/designer`; folders left from a previous run go at start). The chat's id
  is kept on the `design` entry, so a conversation reopened from History goes back to its chat
  when it's still running and starts a new, seeded one when it isn't.

## Not built yet

These parts of the plan aren't built yet:
- placing and saving presets in the app (presets exist in the CLI, the commands and pipeline
  files; there's no Presets tab or palette yet);
- screenshots on the Ask me card;
- copying a session's transcript between Claude Code accounts (config folders): failover to
  another account always hands off with a summary instead of resuming;
- Windows notification action buttons (Electron supports them only on macOS);
- Slack DM approvals;
- module functions for build steps (a build is always a text or agent build).
