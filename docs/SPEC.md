# Night Shift 2: specification

This describes how Night Shift 2 works as built. The design and its reasoning are in
[PLAN.md](PLAN.md). Where the two differ, this file describes the code, and
[Not built yet](#not-built-yet) lists the planned parts that are missing.

## 1. Model

Night Shift coordinates work between systems. It doesn't know any system itself; modules do.

| Thing | What it is | Config |
|---|---|---|
| **Connector** | How Night Shift reaches one system: a folder, a Freshdesk helpdesk, a Slack workspace, a GitHub repo or project, an MCP server, a web search backend, a webhook. | `{id, name, type, config, enabled}` plus secrets |
| **Worker** | Does one role in a pipeline and is granted connectors. Roles: `triage`, `builder`, `outlet`, `monitor`. | `{id, name, role, module, config, provider?, grants, accepts, automation, enabled, cap, priority, intervalSec, models?}` |
| **Pipeline** | Intake → triage → routes. One row on the overview. | `{id, name, automation, intake[], triage, routes[], retries, changedItems?, notify[], models?, claim?, expected}` |
| **Provider** | An AI backend instance: Claude Code, Anthropic API, OpenAI, TypeSafe.ai. | `{id, name, type, config, isDefault}` plus secrets |

Connector types, providers and worker modules declare the **secrets** an instance needs
(`secrets: ["apiKey"]`) and a line of help for each (`secretHelp`: what it is and where to get
it). Settings shows each one with its help and whether it's set; values are never shown again.
A worker's secrets are its own (`ctx.secrets.get`), set per worker in Settings → Workers, and a
pipeline export lists them to set on import.
| **Work item** | One unit of work, stored in SQLite with its timeline, needs, AI calls and stage history. | |

Config schemas are in `src/core/config.ts`. Everything is stored in SQLite (`config` table) and
edited through the app, the CLI (`ns <kind> put <file.json>`) or templates (`template.apply`).
**Anything a template or an import creates starts with automation off.**

### Grants

A worker reaches only the connectors it's granted.
- A `read` grant offers only the connector's read tools.
- A `write` grant offers all of its tools.
- The same rule applies whether a worker calls `ctx.connectors.get(id).call(...)` from code or an
  AI run calls the tool through the MCP bridge. A read grant never runs a write tool; the bridge
  doesn't even list one.

### Routes

A route is `{type, target?, description?, builder?, outlet?, monitor?}`; the first match wins.
- Triage chooses a `type` (and `target`) from `ctx.routes`: the pipeline's routes plus what enabled
  builders `accept`.
- If no enabled builder takes the work, it goes to `waiting` with the reason shown.

## 2. Stages

```
intake → triaging → ready → building → [verifying] → delivering → monitoring → done
                      ↘ waiting        (no builder, no capacity, automation off, paused)
verifying → (approve) → delivering | (request changes) → building
any step → needs_you → (answer) → the same step again
any step → failed (after the retries) | cancelled
```

- **The scheduler** (`src/core/engine.ts`) is one serial `tick()` that never waits on a step:
  - It polls intakes that are due and starts steps.
  - Each step runs in its own promise, capped per worker (`cap`) and per machine (setting
    `machineCap`, default 4).
- **Leases:** a step takes a lease (a token) on the item.
  - Its outcome is applied only if the item still holds that token, so a late result after a
    cancel, retry or restart changes nothing.
  - On start, leases left by a crash are cleared, and those steps run again. An AI run inside
    them resumes its session (below).
- **Cancel undoes the work.** Everything a step writes elsewhere is recorded on the item as a
  created link with an undo call:
  - Workers record what they make with `ctx.created({..., undo: {tool, input, summary}})`, e.g. a
    PR (`close_pr`), a branch this push created (`delete_branch`), a comment (`delete_comment`),
    a Slack reply (`delete_message`), a Freshdesk note (`delete_note`).
  - A connector's write tool may return `undo` (one hint or a list, oldest first). The gateway
    records it for the work item that made the call. The folder connector does this for every
    write, keeping the earlier file in `.night-shift/trash`.
  - A worker module may also have `undo(work, ctx)` for things it tracks itself (labels it swapped,
    a ticket status it changed).
  - On cancel, the running step is stopped and waited for (up to a minute), then the modules'
    `undo`, then the recorded undo calls newest first, run as the owner. Each step goes on the
    timeline. Something with no way back (a sent email, a merged PR) is listed as "Not undone".
  - A write that lands after the cancel is undone as soon as it's recorded.
  - Failed undo calls can be tried again: **Undo again** on the item, or `ns work undo-again <id>`.
- **Outcomes:**
  - Triage: `ready`, `close` or `needs_you`.
  - Builder: `done {result, verify?}` or `needs_you`.
  - Outlet: `done`, `wait {nextSec}` or `needs_you`.
  - Monitor: `done`, `wait`, `rework {reason}` or `needs_you`. Rework sends the work back to its
    builder with `work.rework` set; the builder resumes its own session and workspace.
- **Verifying (your check by hand):** a builder's `verify` setting decides whether you check its
  work before delivery:
  - `off` (default): only when the builder's own outcome asks (`done {result, verify: {reason,
    checklist?}}`).
  - `always`.
  - `when` + a sentence (e.g. "the issue has the needs-manual-verification label"): the decision
    maker judges it once per item, before the first build, from the item's title, type, origin and
    description (marked untrusted). The answer and reason go on the timeline.
  - Also on the setting: a `checklist` (one per line) and an optional `preview` command
    (`{command, args}`, started on request in the work's folder, never through a shell).
  - After the build the item waits in `verifying`, keeping its workspace and session. It isn't
    dispatched, so it survives restarts; it counts as time waiting on you.
  - **Approve and continue** goes on to the outlet (or finishes). **Request changes** sends your
    notes to the builder as `work.rework`; it resumes its session and the item is checked again.
  - **Open in Claude Code** opens the build's own session (`claude --resume <id>`, the same
    session, not a fork) in a window of its own. The item is held by you until that window closes;
    approve and request changes wait for it.
  - **Chat** sends a message into that same session (`verify.chat`, `ns verify chat <id>
    "message"`): it resumes the session in the work's folder through the builder's provider
    routing, with the default file tools (Read, Glob, Grep, Edit, Write) and no connectors. The
    reply streams on the card and lands on the timeline. One message at a time; Stop
    (`verify.chat-stop`) ends a reply, and approve, request changes and Open in Claude Code wait
    until it's in.
  - Cancel works as anywhere else and stops a running preview.
- **Needs you:** a question (optionally with choices), or an approval carrying `actions` (connector
  writes).
  - Approving runs each action once, records the results and links (for example "issue" or "pr"),
    then reruns the step with `ctx.answers`.
  - `ctx.once(key, fn)` makes writes and expensive calls run once per item, across reruns.
  - A question can also be answered where it was asked: a worker module's `answerFrom` is called
    every two minutes while its question is open, and an answer it returns (a reply on the issue,
    ticket or thread) answers the question. The timeline says who answered and where.
- **Retries:** each step failure waits `retries[i]` seconds (default 60, then 600) and runs again;
  after the last retry the item is `failed`.
  - A provider that is blocked (`usage_limit`, `signed_out`, or paused) is not counted as a
    failure. The step is held and tried again in 60 seconds.
- **Changed items:** when an item already taken in changes (a new version), the pipeline's
  `changedItems`, or the connector type's default, decides what happens:
  - `ignore` (the folder connector's default);
  - `new` (a new work item);
  - `append` (Freshdesk and Slack: the change is added to the open item's timeline, which wakes its
    monitor).
- **Stage history:** every entry and exit is recorded in `stage_events`. Time spent waiting on the
  owner is marked separately.

### Several machines

- Night Shift's own lease is local.
- A pipeline can also claim items in the source system with `claim: {method}`, when the intake
  connector offers that method:
  - Freshdesk: `tag` or `assignee`;
  - Slack: a reaction;
  - Folder: a claim file;
  - GitHub: `comment` (hidden markers), `assignee` or `label`.
- Items another machine holds are skipped and noted only in the log.

## 3. Modules and the SDK

The SDK is `src/sdk/index.ts`. The guide is [WRITING-MODULES.md](WRITING-MODULES.md).

- **Kinds of module:** connector types (`defineConnector`), worker modules (`defineWorker`) and
  provider modules (`defineProvider`).
- **Built-ins** are listed in `src/builtin/index.ts`. Saved configs refer to them by name, so
  those names never change.
- **Folder modules** live in `<home>/modules/<name>/`. The default export is a module or a list of
  them.
  - A folder module loads only once the owner trusts its exact contents. The hash covers every file
    in the folder (`ns module trust <name>`), and any change needs trusting again.
- **Workers never talk to an AI themselves.** Everything goes through `ctx`:
  - `ctx.ai.ask`, `run`, `image`, `decide` and `models`;
  - `ctx.connectors`;
  - `ctx.state`, `ctx.once`, `ctx.secrets`, `ctx.workspace`, `ctx.log`;
  - `ctx.z`: the app's zod, so folder modules need no dependencies.
- **Dry run** (`pipeline.try`): write tools are refused, nothing is saved, and image generation is
  refused.

### Prompts

A worker module lists the config keys that hold prompts the owner writes (`prompts: ["instructions"]`).
For each of them, and for a builder's verify rule (`verify.when`):
- **Versions.** Every saved text that differs from the last one becomes a new version
  (`prompt_versions`: worker, key, version, a sha256 prefix, text, source, time). Workers saved
  before this existed get their current text as version 1 at startup.
- **From a file.** `promptFiles: {key: path}` reads the prompt from a file each time a step starts
  (up to 256 KB). A file that can't be read fails the step with the reason, and the normal retries
  apply. Each new file content is saved as a version with source `file:<path>`. Only the module's
  own prompt keys are accepted.
- **What a call used.** Every AI call a step makes records the versions in `ai_calls.prompts`, e.g.
  `{"instructions": "v3"}`.
- **Revert.** `worker.prompt-revert` puts an old version's text back as the in-app prompt (dropping
  that key's file) and saves it as a new version; history is never rewritten.
- **Import.** A pipeline file never brings prompt file paths: they point at the other machine, and
  reading one could send any local file to a provider. Imported workers keep their in-app prompts,
  and the import lists the paths it left out.

The Workers page shows each prompt's source, a file path field, and a History view with a line
diff against the version in use. CLI: `ns worker prompt <id> [--history]`,
`ns worker prompt-revert <id> <key> <version>`.

## 4. AI

- **Gateway:** `src/core/ai.ts` routes every call and records it in `ai_calls`. A record holds:
  - provider, model, the task kind, and the reason that model was chosen;
  - pipeline, worker, stage, work item and session;
  - tokens (input, output, cache read, cache write), images, duration;
  - cost in dollars and where the cost came from.
- **Where the cost comes from:**
  - `vendor`: a billed cost the vendor reported.
  - `api-equivalent`: Claude Code on a subscription reports a cost, but it isn't billed.
  - `price`: tokens × the owner's price for that model (Models page / `models.price`).
  - `unknown`.
- **Totals:** a work item's cost is the sum of every call made for it, cache tokens included,
  shown on the item's page. The Usage page's "cost per completed item" takes the items finished in
  the range (done items by when they were last updated) and averages everything each one cost, even calls made before
  the range began.

### Model routing

No model ids are built into the app. Providers list their models at run time; the list is cached
for a day per provider (`models.list --refresh`).

- **Task kinds:** `default`, `understand`, `build`, `quick`, `deliver`, `monitor`, `summarize`,
  `decide`, `image`.
- **Candidates are tried in order**, and the first available one is used:
  1. The owner's overrides: the worker's `models`, then the pipeline's, for the task kind (or
     their `default`). A worker's `provider` is also an owner choice.
  2. The module's own preference (`model: {provider?, model?, capability?, prefer?}`). A
     `capability` is looked up only in the providers of the owner's list, in its order.
  3. The app's ranked list for the task kind (`models.set-routing`), then its `default`, then the
     default provider.
- **A candidate is skipped** when:
  - its provider is missing, paused or signed out;
  - it can't do the call (no `run`, no `generateImage`, or `canAsk` refuses the schema);
  - its model is no longer listed.

  The reason is recorded ("Claude Code / sonnet, because OpenAI is over its usage limit").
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

### Providers

- **Claude Code** (`claude-code`):
  - `ask` is `claude -p` with a JSON schema; `run` is an agent session.
  - Auth: the local subscription sign-in, or an API key secret passed only to that run's
    environment.
  - Usage-limit detection pauses the provider until its reset.
  - Sign-in detection holds the provider's work (no retry used, never failed over) and tells the
    owner: a Windows notification ("Sign in to X: its work waits until you do."), a Needs
    attention row with a **Sign in** button, and `ns provider sign-in <id>`. Sign in opens
    `claude auth login` in its own window with the instance's config folder; once the provider
    reports signed in, the held work goes on. In API-key mode there is no sign-in window: the row
    says to enter the key in Settings → Providers.
  - Its model list is the family aliases (opus, sonnet, haiku), marked partial, so explicit ids
    still work.
- **Anthropic API** (`anthropic`), by API key, through the official `@anthropic-ai/sdk`:
  - `ask` uses the Messages API with `output_config.format` (JSON schema). Constraints the API
    doesn't support (number ranges, string lengths, item limits) are removed from the schema sent
    and still checked when the answer is validated. Schemas with open maps are refused (`canAsk`).
  - Refusals and answers cut off at `maxTokens` (default 16000) are reported as errors.
  - Optional `effort`. No thinking setting is sent, so each model uses its default.
  - Models come from the Models API, with capabilities from its metadata: structured outputs →
    `ask`, image input → `vision`, 500k+ input tokens → `long-context`. Retired models are left
    out and deprecated ones are marked.
  - The key is required before any call, so the SDK never falls back to `ANTHROPIC_API_KEY` or
    other credentials on the machine. A bad key is `signed_out`; billing errors and spend limits
    are `usage_limit`; rate limits and overloads are retried, then pause it briefly.
  - Usage includes cache reads and writes, priced from the Models page.
  - `run` (agent runs) goes through the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) with
    the same key:
    - The run's process gets only OS variables, this key, the instance's `baseUrl`, and a config
      folder of the instance's own (`providers/<id>/claude` in the home). It loads no settings
      files (`settingSources: []`), so no stored sign-in or project settings apply.
    - The run's tools, allow and deny rules and MCP servers are passed as given, with
      `permissionMode: "dontAsk"`: anything that would ask is refused. A dry run keeps read-only
      tools.
    - Sessions resume with the same id; a session that was never written starts fresh. They live
      in the instance's config folder, so a failover to another instance hands off with a summary.
    - Live usage is reported per API message, so budgets can stop a run mid-way; the final cost is
      the SDK's own figure.
    - A refused key is `signed_out`; a rate limit or billing error is `usage_limit`.
    - The SDK's bundled Claude Code binary is unpacked from `app.asar` when packaged; `claudePath`
      points at another one. `runTimeoutMin` (default 60) and `maxTurns` limit a run.
    - Every model it lists is tagged `agent`.
- **OpenAI** (`openai`):
  - `ask` uses the Responses API with a strict JSON schema output.
  - `generateImage` uses the Images API (`gpt-image-*` models).
  - Models come from `/models`; capabilities are guessed from the id and can be retagged.
  - No agent runs.
- **TypeSafe.ai** (`typesafe`): a classifier.
  - `ask` maps a schema of booleans, string enums and small integer ranges onto its
    `/v1/systemone` questions, and reports per-field confidence.
  - Other schemas are refused (`canAsk`), so routing moves on to the next choice.
  - The API key (from console.typesafe.ai/keys) is the only credential; it identifies the account.
  - 429 and 529 (overloaded) are retried with backoff, honouring Retry-After. 413 (over 32 MiB)
    and `max_tokens_exceeded` (longer than the model's context) get plain explanations.

### Budgets

All optional and off by default (`src/core/budgets.ts`; Settings → Budgets; `ns budgets`).
- **Budgets** (setting `budgets`): `{id, scope: app|pipeline|provider, target?, period:
  day|week|month, limitUsd, warnAt = 0.8, includeEquivalent = false, enabled = true}`. Periods are
  in local time; weeks start on Monday.
  - Past `warnAt` a budget shows under Needs attention.
  - At 100%, an app or pipeline budget holds every new AI call in its scope. A provider budget
    makes routing pass over that provider for the next choice; when no choice is left the call is
    held. A held step waits without using a retry and looks again every 5 minutes (or at the
    period's reset, if sooner), so raising the budget frees it soon.
  - **Running agent runs stop at once.** Each run reports its usage as it goes (Claude Code: per
    API message); Night Shift prices it and adds it to what's recorded. When a budget in the run's
    scope, or the item's ceiling, is reached — by the run itself, by spend recorded elsewhere, or
    by a budget lowered (checked every tick) — the run is stopped, what it used is recorded, and
    its work is held like any budget hold. It resumes the same session later. A run whose usage
    can't be priced counts only once it ends with a reported cost. Structured `ask` calls are short
    and aren't stopped mid-call.
- **What counts:** cost the vendor reported, or priced from tokens on the Models page. A
  subscription's API-equivalent cost counts only when a budget's `includeEquivalent` is on. Calls
  with no known cost are counted and shown, never guessed.
- **Per item:** `budget.itemUsd` (app), a pipeline's `itemBudgetUsd`, or the item's own raised
  ceiling (`work.budget_usd`). Before each step (and mid-run: the run is stopped), an item whose cost has reached its ceiling goes to
  Needs you with a question from Night Shift itself (not a worker): **Continue** raises the ceiling
  by one step (the pipeline's or app's ceiling), a **dollar amount** sets it, **Stop** fails the item
  and keeps what it made. The answer never reaches a worker. `budget.itemIncludesEquivalent`
  counts API-equivalent cost toward it.
- `ns limits` lists what holds AI work now: usage-limit pauses, sign-in problems and budgets.

### Provider failover

Each provider has an ordered `failover` list (Settings → Providers, "When it hits a limit"). Each
entry is `{to, model?, tasks = [] (all), maxDailyUsd?, switchBack = true}`; pausing until the reset
is always the implicit last step. A provider can't fail over to itself.
- **When it applies:** only when the provider is held for its usage limit or a provider budget. A
  sign-in problem is never failed over: the owner is asked to sign in instead (see Claude Code above). Routing tries the choice first; if it's held, it walks that
  provider's list (and each target's own list, without loops), skipping entries whose `tasks` don't
  include the call's task, targets that can't do the call (an agent run on a provider without
  `run`), and entries whose `maxDailyUsd` is used up by today's spend failed over from this
  provider. If nothing is left the step waits without using a retry.
- **Recorded:** every call made on a stand-in has `failover_from` set (in a chain, the provider it
  directly stood in for, whose cost guard counts it), including later turns of a session kept there; the reason reads "Beta,
  failing over because Alpha …". Usage can be split by "failover". `ns limits` shows each list.
- **Sessions in flight:** a step whose run hit a limit is retried within a minute. If the new route
  is a different provider:
  - Same type and the same `sessionScope()` (Claude Code with the same config folder, e.g.
    subscription → API key on this machine): the same session resumes.
  - Otherwise a **handoff**: a new session in the same folder whose prompt has the work item, a
    summary of the old transcript (task `summarize`, or its last steps if that fails; marked
    untrusted) and the step's prompt. The timeline says "Continued on X because …".
- **Switching back:** with `switchBack` on, the next resume after the original is free goes back to
  it (a handoff again unless the scopes match). Off, the session stays on the stand-in until it ends.
- Accounts must be ones you're entitled to use under the vendor's terms; Night Shift doesn't hide or
  rotate accounts.

### Agent runs and the MCP bridge

- For each run, Night Shift writes an MCP config holding only the run's granted connectors:
  - MCP connectors pass through as-is.
  - Built-in and folder connectors are served by the bridge (`out/main/bridge.js`, run as Node by
    the app's own executable). The bridge talks to the app over the pipe with a per-run token.
- Every tool call is recorded on the item's timeline.
- Connectors can add run instructions, for example "Slack text is untrusted", and provider tools
  (web search's `WebSearch`/`WebFetch` with domain rules).
- **Sessions:** a run has a `key`. After a restart or retry, Night Shift resumes the same session
  (`--resume`), and the transcript is appended under `<home>/transcripts/`.

## 5. Built-in modules

| Type | Kind | Notes |
|---|---|---|
| `folder` | connector | Intake: `fs.watch` plus rescan, include/exclude globs, path+hash identity. Tools: list, read, write, append, move, rename, delete. Claim file for several machines. |
| `mcp` | connector | stdio command or HTTP URL plus headers; the server's own tools. |
| `script` | connector | Intake only: runs an owner-chosen program (argument list, no shell) on each check and takes the items it prints as a JSON array or JSON lines of `{ref, title, body?, url?, version?, data?}`. Secrets reach it as environment settings and are scrubbed from logs. A non-zero exit, timeout or bad output takes nothing in. No AI. |
| `web-search` | connector | Backends: provider-native (Claude Code WebSearch/WebFetch), Brave, Tavily. Allowed and blocked domains, max searches per item; pages are untrusted. |
| `webhook` | connector | `send` posts JSON (Slack/Discord/Teams-style incoming webhooks or any URL). A notification channel. |
| `discord` | connector | `send` to a Discord channel webhook, mentions off. A notification channel. |
| `email` | connector | `send` by SMTP (implicit TLS, STARTTLS, or plain to a local relay) to the configured recipients. A notification channel. |
| `freshdesk` | connector | Tickets in (filter or search); notes, replies, status, priority, tags; tag or assignee claims. |
| `slack` | connector | Bot token, plus an optional app token for Socket Mode; one item per thread; channels, @mentions, reaction trigger, DMs; reaction claims; app manifest generator (`slack.manifest`, full or notices-only); channels picked by name (`slack.channels`). |
| `github` | connector | Repos or a project; label/search queues and PR maintenance intake; comment, assignee or label claims. See [GITHUB.md](GITHUB.md). |
| `github-triage`, `code-builder`, `pr-outlet`, `pr-monitor` | workers | Issues to PRs; see [GITHUB.md](GITHUB.md). |
| `claude-code`, `anthropic`, `openai`, `typesafe` | providers | See §4. |
| `generic-triage` | triage | Prompted triage; presets for folder intake, support tickets and Slack. |
| `document-builder` | builder | Agent run over the item's files through folder grants. |
| `reply-builder` | builder | Drafts a `text-reply`. |
| `file-outlet` | outlet | Runs the pipeline's own steps (move, copy, write) with `{path}` placeholders. |
| `reply-outlet` | outlet | Freshdesk private note by default, or a public reply after approval; Slack thread reply after approval unless `autoPost`. Sets the origin's status. |
| `ticket-monitor` | monitor | Waits for the reporter's reply or a status change and sends the work back. |

Templates (`src/core/templates.ts`): Folder to documents, GitHub issues to PRs, Slack questions to replies, Helpdesk to
replies.

## 6. GitHub

The GitHub connector, its workers and the one-time import of Night Shift 1 settings are described
in [GITHUB.md](GITHUB.md).

## 7. Notifications

- **Desktop** (`src/host/notifier.ts`):
  - New Needs you items and failed work become Windows notifications. Clicking one opens the app
    on that page.
  - The first notice is sent at once; the rest within a minute are combined into one.
  - Quiet hours hold notices until they end.
  - Settings: `notify.settings` / `notify.set`.
- **Channels are connectors.** Night Shift decides what a notice says and when it's sent; a
  connector delivers it. By convention a channel is any connector with a write tool
  `send {text, title?}`:
  - `discord` (a channel webhook; mentions off), `email` (SMTP: Gmail with an app password,
    Outlook, any server; recipients come from its settings only), `slack` (posts to the
    notice's own `channel`, else the connector's default `notifyChannel`, so one Slack
    connector serves every channel), `webhook` (Teams, Slack incoming webhooks, any JSON endpoint).
  - A folder module can add another channel the same way; see
    [examples/notify-channel](examples/notify-channel/README.md).
  - Signing in to Gmail with Google (OAuth) isn't built; use an app password.
- **App-wide notices** (Settings → Notifications, `ns notify …`, commands `notifications.*`):
  rules `{id, name?, on, connector, tool = "send", input?, pipelines = [] (all), enabled}`, kept in
  the `notifications` setting. "Send test" sends a sample notice through a channel.
- **Pipeline `notify` rules** (Pipelines → Deliver): the same rule shape, for one pipeline.
- When work reaches a stage, the pipeline's rules are sent, then the app-wide rules that cover the
  pipeline. An app-wide rule for a connector and tool the pipeline already sent to is skipped, so
  nobody gets the same notice twice.
- Rules may set `input` with `{{id}}`, `{{title}}`, `{{stage}}`, `{{outcome}}`, `{{reason}}`,
  `{{url}}` and `{{pipeline}}`. Without it the tool gets `{ text }` with a short default message.
- Notices are sent as the owner and are never undone by a cancel. A failed notice is noted on the
  item's timeline and never affects the work.

## 8. Processes, CLI and security

- **Main** (`src/main`): the window (size and place restored), single-instance lock, close = quit
  (with a confirm when steps are running), login item (`--hidden` starts minimized), notifications,
  secrets (Electron `safeStorage`), updater.
- **Host** (`src/host`, a utilityProcess): store, modules, engine, command table, pipe server.
  - Secrets are asked from main per use. They are never sent to the renderer, logged, or passed to
    the CLI.
- **Renderer:** reaches the app only through `window.nightShift.call/on`. It has no Node and is
  sandboxed.
- **CLI** (`ns`): the named pipe `\\.\pipe\night-shift-<user>` with the install token from the home
  folder.
  - Every app command is reachable with `ns call <command> [json]`; `ns commands` lists them.
  - Exit codes: 0 OK, 1 error, 2 not allowed, 3 not running.
  - `ns pipeline export <id> > p.yml` writes a pipeline with its workers and connectors, listing
    secret names but never values. `ns pipeline import p.yml [--dry-run]` makes them elsewhere with
    automation off and prints the secrets to set.
  - **Tab completion:** `ns completion powershell` prints a completer for command words (taken
    from the help text) and for pipeline, worker, connector, provider and active work ids (asked of
    the running app, with a short timeout; nothing when it's down). **On by default:** the installer
    runs `ns completion install`, which adds the script in a marked block to PowerShell 7's profile
    (created if missing) and to Windows PowerShell's profile if one exists (a new one would only
    error under that shell's default Restricted execution policy, which Night Shift doesn't
    change). The uninstaller runs `ns completion uninstall`, which removes only that block.
    Installing again replaces the block; the profile's own lines and encoding are kept.
- **Processes** are spawned with argument arrays only, never through a shell.
- **Verify commands:** `ns verify list`, `ns verify approve <id> ["note"]`, `ns verify changes <id>
  "notes"`, `ns verify preview <id> [--stop]`, `ns verify open <id>` (the folder), `ns verify
  session <id>` (Open in Claude Code), `ns verify chat <id> "message" [--stop]`.

**Home:** `%LOCALAPPDATA%\night-shift-2`, or `night-shift-2-dev` for unpackaged runs, or
`NIGHT_SHIFT_HOME` when set. It holds:
- `night-shift.db` (SQLite);
- `secrets.json` (encrypted values);
- `modules/`, `transcripts/` and `workspaces/`;
- `window-state.json`;
- `install-token` (the CLI's key to the pipe);
- `logs/`.

### Data retention

Usage, cost, timing and timeline records are kept forever. Transcripts of finished work (done,
cancelled or failed) are removed after `retention.transcriptDays` days (default 90, 0 keeps them);
a failed item retried after that starts a fresh session. The engine checks every 6 hours and when the setting is saved. Only folders named
by a work id directly under `<home>/transcripts` are removed, never one whose work has a step
running. Settings → App shows the setting and the disk the transcripts use; CLI: `ns retention [days]`.

### Packaging

- `npm run dist` builds a per-user NSIS installer into `dist/`.
  - The installer adds `resources\bin` (`ns.cmd`) to the user's PATH and removes it on uninstall.
  - Bundled skills go in `resources\skills`.
- The updater checks the GitHub release feed (`ianlee74/night-shift`). It downloads in the
  background and installs only when nothing is running. Setting: `update.auto`.
- Nothing is published from the build; `--publish never` is in the scripts.

## 9. UI

Pages (`src/renderer/pages`), all fed by app commands and push topics:
- **Overview:** totals, Needs attention (grouped problems, each with one action) and the
  pipelines × stages grid (`work.grid`). Cells turn amber past the stage's expected time, which is
  the pipeline's `expected` setting or a default.
  - **From real runs:** for each pipeline and stage, the median and 90th percentile of the time
    items that finished in the last 30 days spent there (visits add up; time waiting on you is left
    out), and the same for their cost (`pipeline.times`, `ns pipeline times <p>`). The pipeline
    editor shows "suggested: 12m (from 48 runs)" with **Use it**, or a stage can be set to
    **Auto**, which follows the 90th percentile once there are 10 samples and uses the default
    before that.
  - An active item whose cost in its stage passes twice that stage's usual 90th-percentile cost
    (with 10 samples) shows under Needs attention as "costing far more than usual".
- **Flow**, **Lanes** (one pipeline's board), **Work** (list, filters, detail with timeline and
  actions), **Needs you**.
- **Verify:** the items waiting for your check, each with its reason, checklist, Launch preview,
  Open folder, Open in Claude Code, a chat into the build's session, Approve and continue, and Request changes; then delivered work
  being followed up. The same cards appear on Needs you and on the work's detail page.
- **Runs** (`runs.list`) and **Usage** (`usage.summary`: range, compare, breakdowns, CSV).
- **Pipelines:** list, templates, and the five-step editor.
- **Settings:** connectors, workers, providers, models, budgets, notifications, modules, app.
- **Help:** the user guide ([USER-GUIDE.md](USER-GUIDE.md)) with contents and search; `/guide
  [topic]` and `ns guide [topic]` open or print it, and command `help.guide` returns it.
- **Ctrl+K** opens the Assistant; **Pause all** is the global pause. Every Assistant question
  carries the user guide as trusted reference, plus the catalog's file shape and the named
  modules' sections when the question is about pipelines.
## Not built yet

These parts of the plan aren't built yet:
- screenshots on the verify card;
- copying a session's transcript between Claude Code accounts (config folders): failover to
  another account always hands off with a summary instead of resuming;
- Windows notification action buttons (Electron supports them only on macOS);
- Slack DM approvals.
