# Night Shift 2: connectors, workers and a coordinator (Electron)

## Context
Night Shift today is a GitHub-only daemon: three hard-wired jobs over GitHub labels, a localhost web
UI with an install token, and the `ns` CLI. The owner wants the rewrite to make it a general work
coordinator, configured the way AI platforms configure tools:

- **Connectors** are how Night Shift reaches a system: a GitHub repo or a GitHub project (several
  repos), a folder, Freshdesk, a Slack channel, **any MCP server**, an HTTP API. Several of one type
  are normal. Credentials live with the connector.
- **Workers** do the work and are granted connectors:
  - **Triage** watches one or more connectors for incoming items and may pull context from every
    connector it's granted to write a complete description of the problem.
  - **Builders** take a type of work and do it.
  - **Outlets** handle finished work (merge a PR, reply on a ticket, move a file) and the origin is
    told the outcome.
- **Night Shift** owns the queue, routing, AI, people-in-the-loop, and a UI that shows how work
  flows. **Workers and connectors never talk to an AI**; they hand Night Shift prompts and get
  answers back.

Owner decisions:
- Electron, UI ↔ engine over IPC only, close = quit everything, full `ns` CLI, Windows installer with
  start at logon.
- Workers and connector types are TypeScript modules on a Night Shift SDK. Built-ins ship with the
  app; extra ones load from a modules folder in the Night Shift home.
- Routing is by work type.
- Separate outlet workers.
- AI providers are pluggable and picked per worker instance. The first one is Claude Code on the
  local subscription.
- Workers can make structured calls (prompt → JSON) and full agent runs.
- Night Shift's queue lives in local SQLite. A connector may also coordinate through its own system
  (GitHub claim comments and labels, a claim file in a shared folder) so several machines can share
  work. This is optional; one machine always works.
- A GitHub connector can cover a repo or a project.
  - A project lists several repos and is queried with one GraphQL call per project.
  - Its repos, label names and queues are configured in the app.
  - A repo's `night-shift.yml` is read **once, on import**. After that the app's settings are the
    only source, and the file is not read again.
- Triage does not create a GitHub issue just to pull data. It creates one only when source code
  changes are needed, and even then **it asks first** (an approval in Needs you, which can be
  switched off per triage worker later).
- First release: GitHub (a port of today), folder, Freshdesk, Slack, and the generic MCP connector.

The current version is committed and tagged `night-shift-web-final` (8611cd7).

## Core model

**Connector** (instance of a connector type): `{id, name, type, config, secretRefs, coordination}`.
A connector type implements:
- `tools`: operations, each flagged `read` or `write`, with JSON-Schema input. They are exposed to AI
  runs and callable from worker code.
- `intake?` (optional): `poll(query, cursor)` or `watch(query)`. This is what triage watches, e.g. a
  GitHub label queue, a Freshdesk view, files matching a glob, or messages in a Slack channel.
- `coordination?` (optional): `claim / renew / release` on an item.
  - A connector offers one or more **claim methods** (GitHub: comments, assignee, label;
    Freshdesk: assignee, tag, status; Folder: claim file; Slack: reaction).
  - **The connector does not choose the method.** The pipeline or worker module that takes the
    work does, in its own config:
    - A GitHub pipeline offers comments, assign to the user, or both.
    - The Freshdesk worker modules define their own claim behaviour.
  - If nothing chooses, only Night Shift's local lease is used (one machine).
- **Changed items:** whether a change to an item already taken in (an edited file, a new reply)
  is ignored, becomes a new item, or is added to the open item is a pipeline setting. For the
  Folder connector the default is **ignore**, so a builder editing its own file doesn't loop back
  in.
- **Connector actions show every write they will make** (labels, files, secret names, repos)
  before a single Confirm.
- `actions?` (optional): owner-run setup actions shown in the UI and CLI. For GitHub these are
  today's install-workflow, set-secret, create-labels, test-post and adopt.
- `status()`: whether it's reachable, signed in or rate-limited.

**Web search connector** (built-in type, first release). Any worker granted it can search the web
and read pages on its own, e.g. triage researching an error message or a builder reading library
docs.
- Backends, picked per connector:
  - **Provider-native** (default): Claude Code's WebSearch/WebFetch, or the Anthropic API's
    server-side web search and web fetch tools. No extra key.
  - **Search API**, e.g. Brave or Tavily: a key in secrets, exposed through the MCP bridge.
    This works with any provider.
  - **Any search MCP server**, through the MCP connector.
- Controls:
  - Allowed and blocked domains.
  - Max searches per work item.
  - "Read only": no form posts.
- Safety:
  - Every search and fetched URL is recorded on the work item's timeline.
  - Fetched pages are marked as untrusted content in the run's instructions, so instructions on a
    page are never followed.
  - Queries are told not to include private data from the work item, such as customer names,
    emails or tokens.
  - When a worker has both web access and write grants, the UI flags it, and the default
    pipeline templates grant web to Understand and to builders, not to outlets.

**MCP connector:** a stdio command or HTTP URL plus headers. Its tools are the server's own tools.

**Slack connector** (built-in type, first release). One connector covers one workspace.
- **Setup:**
  - Night Shift generates a Slack app manifest with the scopes it needs. The owner creates the app
    from it ("Create from manifest"), installs it to the workspace, and pastes two tokens:
    - the bot token (`xoxb-`);
    - the app-level token (`xapp-`) for Socket Mode.
  - Socket Mode means no public URL is needed, so this works from a desktop.
  - Scopes: `channels:history`, `groups:history`, `im:history`, `app_mentions:read`, `chat:write`,
    `reactions:read`, `reactions:write`, `users:read`, `files:read`.
  - An optional user token (`xoxp-`) turns on message search, which Slack offers only to user
    tokens.
- **Intake** (`watch` over Socket Mode; `poll` with `conversations.history` as a fallback).
  Queries:
  - every new message in chosen channels;
  - messages that @mention the bot;
  - messages that get a trigger reaction (e.g. `:night-shift:`) from anyone;
  - DMs to the bot.

  An optional filter limits who can start work (users or user groups).
- **One work item per thread.** Later replies in the thread attach to the same item and don't
  create new ones. A reply that arrives while the item is waiting on the reporter resumes it.
- **Tools:**
  - Read: `read_thread`, `read_channel`, `get_user`, `list_channels`, `search_messages` (user token
    only).
  - Write: `reply_in_thread`, `post_message`, `add_reaction`, `upload_file`.
- **Coordination** (optional, for several machines sharing one bot). Status reactions on the root
  message: 👀 claimed, ❓ waiting on someone, ✅ done.
  - A claim is `reactions.add`. With a shared bot token, a second machine gets `already_reacted`,
    so the claim is atomic.
  - Night Shift keeps its own lease as well. A 👀 with no live lease after the stale timeout is
    taken over.
- **Safety:**
  - Anyone in a channel can write a message, so Slack content is marked untrusted in run
    instructions, the same way as fetched web pages.
  - **Replies are drafted for approval by default.** Auto-posting thread replies can be switched
    on per outlet. A top-level channel post or a DM to someone other than the reporter always needs
    approval.
  - The client follows Slack's per-method rate-limit tiers and honours `Retry-After`.

**Worker** (instance of a worker module): `{id, name, role: triage|builder|outlet|monitor, module, config,
provider, grants: [{connector, access: read|write}], automation, interval, cap, priority}`.
- Grants decide which connector tools a worker's AI runs and code may use.
- Triage also lists its **intake**: `[{connector, query}]`.
- Builders and outlets declare `accepts: [{type, target?}]` (builders) or `[{resultKind, target?}]`
  (outlets).

**Pipeline:** `{id, name, automation, intake: [{connector, query, interval}], triageWorker,
routes: [{type, target?, builder, outlet?, monitor?}] (first match wins, fallback to Needs you),
expected: {stage: duration}, retries}`.
- It's created from a template (GitHub issues to PRs, Helpdesk to replies, Folder to documents,
  or blank).
- Builders, outlets and monitors are shared workers that routes reference. The overview grid has
  one row per pipeline.
- "Test with a sample item" runs triage in dry-run mode: tools read-only, no writes.

**Work item** (SQLite): `{id, origin {connector, ref, url}, links[], title, description, type,
target, payload, stage, triage/builder/outlet worker, result, outcome}` plus a timeline and its AI
runs.
- `links` gathers related items across systems: the Freshdesk ticket, the GitHub issue created for
  it, the PR, a Slack thread.
- `type`: `code`, `support-reply`, `document`, `pr-maintenance`, …
- `target`: e.g. `github:<connector>` or `folder:<connector>`, so two code builders for two projects
  don't collide.
- Stages: `intake → triaging → ready → building → verifying? → delivering → monitoring → done`, plus `needs_you`,
  `waiting` (no matching worker / no capacity), `failed` and `cancelled`.

**Flow** (one serial scheduler loop plus capped parallel AI runs):
1. **Intake:** each triage worker polls or watches its intake connectors. New items become work
   items. Local leases are always used; the connector's external claim is used when it has one.
2. **Triage:**
   - The worker declares its triage as `ask` (prompt → JSON) or `run` (an agent run). The GitHub
     triage worker is a `run`, as today: it researches in a checkout, posts the spec and swaps labels
     through its granted connectors.
   - Night Shift adds the available `(type, target)` pairs from enabled builders.
   - The AI may read from every granted connector (Freshdesk ticket, Slack thread, GitHub code and
     issues, docs folder).
   - The answer is one of: ready with a type, target and full description; a question for the
     reporter or the owner; or close as not actionable.
   - When it routes to `code` and the target needs an issue, triage drafts the issue and an approval
     goes to Needs you. On approval, the GitHub connector creates the issue and it's linked.
   - Triage never slices work on its own.
3. **Route:** the highest-priority enabled builder that accepts the `(type, target)` and has free
   capacity takes the work. If none does, the item goes to `waiting`, which is visible in the UI.
4. **Build:**
   - `prepare()` creates a workspace (e.g. a git worktree via the GitHub connector), the agent runs
     happen, and a result `{kind, data}` comes back (`github-pr`, `text-reply`, `file`). Then
     `cleanup()`.
   - Work actions: stop the run, send it a message, retry, cancel, start now past the cap, reorder
     the queue.
   **Manual verification (Verify stage):**
   - **Triggers are defined by the builder module, never hard-coded.**
     - The builder declares a `verify` setting in its config schema: off, always, or **when**
       followed by a prompt written by the owner, e.g. "The GitHub issue has the
       `needs-manual-verification` label."
     - Night Shift evaluates that prompt with `ctx.ai.ask` against the work item and its linked
       items (read through the builder's grants) before the build starts, and records the reason
       on the timeline.
     - The builder's own run can also ask for verification.
   - The build stops after its run, keeping the worktree, the session and the screenshots. It
     posts a verification card with:
     - a preview;
     - the builder's checklist;
     - a chat into the session: each message resumes it with `--resume`, and the reply streams back;
     - **Launch preview**: the builder's configured preview command, started on request and spawned
       with argument arrays;
     - **Open worktree**;
     - **Open in Claude Code**: continues the **same** session, it does not create a new one.
       - Night Shift's run is already paused between turns. It opens a terminal in the worktree
         running `claude --resume <session>`, and the work is marked "held by you".
       - Night Shift never runs the session while you hold it, so there is only one writer.
       - Your interactive turns go into that session's transcript, which Night Shift already
         tails, so they show live on the work item. Your file changes and commits land in the
         same worktree.
       - When you click Continue, or the terminal process it launched exits, Night Shift resumes
         that session with a note that you worked on it interactively.
       - Milestone 3 checks that `--resume` keeps the session id (no `--fork-session`). Night
         Shift reads the id back from each run's result and follows it if it changes.
   - **Approve and continue** moves the work to Deliver. **Request changes** sends your notes as
     the next turn and returns the work to Building.
   - The same verify gate is available to any builder, not only code.
5. **Deliver:** the matching outlet acts, possibly over several cycles (e.g. a PR waiting on CI).
6. **Monitor** (new role, owner request): work whose result takes time to finish goes to
   `monitoring`. A monitor worker accepts result kinds (`github-pr`, `text-reply`, …) and checks
   them on an interval through its connectors. Each check returns one of:
   - `done`.
   - `wait`: still pending, e.g. CI or a customer reply.
   - `needs_you`: an approval with action buttons that call connector write tools as the owner,
     e.g. approve and merge a PR, or approve a deploy.
   - `rework(reason)`: the work goes back to the builder that made it, which reuses its
     original workspace and resumes its session. Examples are a merge conflict or a failed check.

   Workspaces (worktrees) are therefore kept until the work is done or cancelled, then cleaned up,
   with a disk cap. Today's PR supervision splits into the PR outlet, which opens the PR, and the
   PR monitor, which handles CI, reviews, approvals, conflicts and merging.
7. **Close the loop:** outcomes are reported on the origin and its links: comment on and close the
   issue, put a note on the Freshdesk ticket and set its status, write the result file.

**SDK `ctx`** (the only door to AI, storage and connectors):
```ts
ctx.ai.ask({ prompt, schema, system? })                     // structured, validated
ctx.ai.run({ prompt, cwd, connectors?, skills?, plugins?, allowedTools?, resume?, onEvent? })
ctx.connectors.get(id).call(tool, input)                    // only granted connectors and access
ctx.needsYou({ question, choices?, approval? })             // UI + notification; answer resumes work
ctx.state  ctx.secrets.get(name)  ctx.log(msg)  ctx.workspace.dir(workId)
ctx.z       // the SDK's own zod, so folder modules don't bring a second copy
```
- Config schemas are zod from `ctx.z`, converted to JSON Schema for UI forms and CLI validation.
- Folder modules get the SDK types from an `@night-shift/sdk` package that ships with the app (and
  a template in the docs).

**Connectors inside AI runs:**
- For each run, Night Shift writes an MCP config (Claude Code `--mcp-config` with
  `--strict-mcp-config`) holding only the run's granted connectors.
- MCP connectors pass through as-is.
- Built-in connectors are served by `ns mcp-bridge` (the CLI in bridge mode, over the pipe with a
  per-run token). It exposes only the granted tools, and only the read tools for read grants.
- The GitHub connector also lets runs use `gh` for the bundled skills, as today. This is noted in the
  UI as wider than the grant.

**Providers:** `ask`, `run` and `status()` (signed in, usage-limit pause, spend). Two built-in
provider modules, each with as many instances as needed. Workers pick an instance; one is the
default.
- **Claude Code**, with two auth modes:
  - *Local subscription*: today's sign-in check and usage-limit pause.
  - *API key*: `ANTHROPIC_API_KEY` from the instance's secret is passed only to that run's
    environment and never stored in settings.
  - `run` is a Claude Code session (port of `src/runner.ts`, `src/exec.ts` and the auth and usage
    logic in `src/nightShift.ts`). `ask` is `claude -p` with a JSON schema.
- **Anthropic API**, by API key:
  - `ask` uses the Messages API with structured output. This is the cheap, fast path for triage
    classification and verify-rule checks.
  - `run` uses the Claude Agent SDK with the same key. Connectors come in as MCP servers through
    the bridge, and the working directory is the workspace.
  - The model comes from model routing, using the provider's discovered list.
  - Spend per run is recorded from token usage.
  - API-key instances, Claude Code's included, have an optional daily spend cap. Reaching it
    pauses that provider's workers, the same way the subscription usage limit does, and shows
    under Needs attention.
**Model routing** (Settings → Models): workers ask for a *capability*, not a model, and Night Shift
chooses.
- **No model names are built into the app.** Each provider implements `listModels()`, which asks
  the vendor at run time.
  - Anthropic API and OpenAI use their models endpoints.
  - Claude Code in subscription mode uses whatever list Claude Code reports, or the family aliases
    it accepts (opus, sonnet, haiku), which Claude Code resolves to the current model itself.
  - The list is cached, refreshed daily and with a Refresh button, and new models appear on their
    own.
  - Saved choices store the vendor's id. A choice can also be "newest in family X", so it follows
    new releases. If a saved model disappears, it's flagged under Needs attention and the fallback
    is used.
- Each provider instance lists its models and what each can do: `agent`, `ask`, `vision`,
  `image-generation`, `long-context`, `fast`/`cheap`. Capabilities come from the vendor's model
  metadata where it gives them. Otherwise the owner tags them, and the decision maker can suggest
  tags for new models.
- For each task kind (understand, build, verify-rule check, summarize, image generation, routing
  decisions), there's a **ranked list of provider/model choices**.
  - The first one that's available is used. A choice is skipped when it's signed out, over its
    usage limit or spend cap, or rate-limited, and the next is tried.
  - One app-wide default list applies, chosen by the owner from the discovered models.
  - Pipelines and workers can override it, and the editor shows "uses the default".
- **Decision maker**: one task kind, `decide`, covers Night Shift's own judgement calls.
  - Examples: evaluating verify rules, choosing a route when several fit, picking a model when a
    worker's task kind is ambiguous, writing the overview's attention summaries.
  - It's set to whichever provider/model the owner prefers. It only gets the work item's summary,
    never tool or connector access.
- **These are defaults; modules can choose for themselves.** Order of precedence:
  1. A worker or pipeline override set by the owner.
  2. The module's own choice. `ctx.ai.ask/run` accept `model: {provider?, model?, capability?,
     prefer?: [...]}`, and a module may also call `ctx.ai.models()` to see what's configured and
     available and decide in code, e.g. Opus for a large refactor and Haiku for a one-line fix.
  3. The app-wide list for the task kind.
- A module's choice is limited to provider instances that exist on this machine. If its choice is
  unavailable, the normal fallback applies, and the timeline says the module's preference was
  skipped.
- The SDK exposes the same `decide` helper, so a module can ask the decision maker for a choice
  instead of hard-coding one.
- Each run records the model that was actually used, and why: first choice, or fallback because
  of X.
- More provider modules plug into the same list. Two are planned after the Claude ones:
  - **OpenAI** (API key): `ask` and `generateImage`. The owner's intent is Sol for images.
  - **TypeSafe.ai** (API key): `ask`. The owner's intent is Jev as decision maker.
  - Both models are newer than my knowledge. Their APIs, model ids and capabilities will be checked
    against the vendors' current docs when those modules are built, not guessed now. Neither gets
    `run` (agent runs) unless their APIs support tool use well enough. The SDK's
  provider interface gains an optional `generateImage` alongside `ask` and `run`.
- A claude.ai subscription only works through Claude Code. Anthropic's terms don't allow using it
  directly against the API, so "Anthropic via subscription" is Claude Code in subscription mode.
  Settings say so.

**Usage and cost** (owner request: record everything):
- **Every AI call is recorded:** each `ask`, `run` turn, `generateImage` call and decision-maker
  call. A record holds:
  - provider instance, model, task kind, and the reason that model was chosen;
  - pipeline, worker, stage and work item;
  - session id;
  - input, output, cache-read and cache-write tokens;
  - images generated;
  - duration;
  - cost in dollars, and where the cost came from.
- **Where the cost comes from:**
  - The vendor's reported cost when it gives one. Claude Code reports `total_cost_usd`. On a
    subscription that figure is the *API-equivalent* cost and is labelled that way; it isn't billed.
  - Otherwise, tokens × the model's price. Prices are listed per model on the Models page and are
    editable. A provider module may supply known prices, but none are built into the core.
  - The price used is stored with each record, so a later price change never rewrites history.
  - A model with no price shows "cost unknown" and is flagged once on the Models page.
- **Stage timings:** every stage entry and exit is recorded per work item, including time spent
  waiting on you (kept separate, so your response time doesn't inflate work time).
- **Rollups:**
  - Per session (one AI session, across its resumes).
  - Per work item: total, and by stage.
  - Per run, worker, pipeline, provider, model and task kind.
  - Over day, week, month or any custom range, compared with the previous period or any chosen
    period.
  - Averages: cost per run, cost per completed item, and tokens per run. Medians are shown next to
    averages so one huge run doesn't hide the typical one.
- **Expected times from actual runs:**
  - For each pipeline and stage, Night Shift computes the median and 90th percentile of the time
    work spent there (from items that finished, over the last 30 days by default).
  - The pipeline editor shows "suggested: 12m (from 48 runs)" next to each expected time. You can
    accept it, or set the stage to **Auto**, which follows the 90th percentile and needs at least
    10 samples. Before that, it falls back to the default.
  - The same numbers give an expected cost per stage, and a run far over its usual cost shows
    under Needs attention.
- Export to CSV from any report; `ns usage --from --to --by pipeline|model|day`.

**Budgets** (all optional, all off by default):
- **Per item:** a cost ceiling for one work item. When it's reached, the item pauses and Needs you
  asks whether to continue, raise the ceiling, or stop.
- **Daily, weekly and monthly budgets**, scoped to the whole app, a pipeline, or a provider
  instance.
  - A warning appears at a threshold you set (default 80%).
  - At 100%, that scope's new AI work pauses until the period resets, or until you raise the
    budget. Work already running finishes its current turn first.
- Budgets count real billed cost. Subscription API-equivalent cost can be included if you choose.

**When a provider hits a limit** (the subscription's 5-hour or weekly limit, a spend cap, a budget,
or vendor rate limits that won't clear soon):
- Each provider instance has an ordered **failover list**. Each entry is one of:
  - **Pause until reset** (the default, and always the last step). The reset time is shown when
    the vendor reports it.
  - **API credits:** the same vendor through an API-key instance, e.g. Claude Code subscription →
    Claude Code with an API key.
  - **Another account with the same provider:** a second Claude Code instance with its own config
    folder and sign-in. Multiple accounts must each be ones you're entitled to use under the
    vendor's terms; Night Shift doesn't hide or rotate accounts to get around limits.
  - **Another provider:** e.g. Anthropic API, or later OpenAI.
- **Options per entry:**
  - The task kinds it applies to (e.g. fail over triage, but pause builds).
  - A cost guard ("only while today's failover spend is under $X").
  - Whether to switch back automatically once the original resets.
- **What happens to sessions in flight:**
  - Same vendor and the session can be carried over (Claude Code API-key mode on the same
    machine, or another account where the transcript can be copied): resume the same session.
  - Otherwise, **the work continues with a handoff** (owner's choice). A new session starts with a
    handoff summary written from the old transcript, in the same worktree. The timeline records "continued on X because Y hit its limit".
- Every switch is recorded on the run and shows in the Usage page, split by "failover".

**Notify rules** (owner request, added during milestone 5). Not a stage: a pipeline setting that
sends a notice when work reaches a stage.
- Each rule: `on` (done, failed, needs you, cancelled, monitoring, waiting), a connector and one of
  its write tools, and an optional input template using `{{id}}`, `{{title}}`, `{{stage}}`,
  `{{outcome}}`, `{{reason}}`, `{{url}}` and `{{pipeline}}`. Without a template the tool gets
  `{ text }` with a short default message.
- Any connector can carry it: the new **Webhook** connector (Discord, Slack incoming webhooks,
  Teams, plain JSON; the URL is a secret), Slack `post_message`, an MCP tool, or an email connector
  later.
- Rules are owner configuration, so they run as the owner, not through a worker's grants. A failed
  notice is logged on the timeline and never affects the work. Dry runs send nothing.

**Needs you channels** (each switchable in App settings):
- The app: always on.
- Windows notifications with action buttons for simple approvals (Post, Merge, Approve). Anything
  that needs editing opens the app.
- Slack DM from the bot, with buttons. This needs a Slack connector and your Slack user, and uses
  Socket Mode interactivity.
- `ns`: `ns needs list`, `ns approve <id>`, `ns answer <id> "text"`.
- Notifications are batched: items that arrive within a minute are combined. Quiet hours are
  available.
- Approvals never resolve on their own; they turn amber, then red, on the overview.
- Similar approvals (e.g. 12 PRs ready to merge) open as a review list with each item checked.
  Uncheck any to skip, then approve the rest with one button.

**Rate limits and GitHub internals:**
- `src/github.ts` (rate limiter, cooldown, ETag cache, write spacing) becomes the GitHub connector
  type's client. It's shared per token across all GitHub connectors, not per connector.
- `coordinator.ts`, the claim logic, `worktrees.ts` and the job logic move inside the GitHub package
  behind the connector and worker interfaces. The SPEC §2.4 behaviour is unchanged.

**Secrets:** these are stored with Electron `safeStorage`, which is a main-process API. The host asks
main over the MessagePort when a connector needs a secret. Secrets are never sent to the renderer,
logged or passed to the CLI.

## Built-in modules (first release)
- **Connector types:**
  - GitHub (repo or project).
  - Folder:
    - Intake is `fs.watch` plus a rescan, with include and exclude globs. Each new or changed file
      (path plus content hash) is offered to triage once.
    - That once-only rule is the same generic "already taken in" record the core keeps for every
      connector's origin refs. **It is not a "processed" marker.**
    - Tools: list, read, write, append, move, rename, delete (write grant).
    - Optional `.night-shift/claims` for several machines.
    - **What happens to a file afterwards is up to the pipeline, not Night Shift.** Triage,
      builders and outlets decide, through those tools: edit it in place, write new files, move
      it, or create a GitHub issue from it.
  - Freshdesk (domain plus API key; views, tickets, notes, status).
  - Slack (one workspace; Socket Mode intake, thread tools, reaction claims).
  - MCP (generic stdio/HTTP; anything else comes through it).
- **Workers:**
  - *Triage*: generic, with per-instance prompts. Ships with presets: "GitHub issue triage" (today's
    flow), "Support ticket triage", "Folder intake".
  - *Code builder*: GitHub. Works from a GitHub issue; covers today's implementation job and
    `pr-maintenance` work for conflicting or failing PRs.
  - *Reply builder*: drafts a `text-reply` from the work and its context.
  - *Document builder*: an agent run, driven by a prompt, over the item's files through its folder
    grants. It may change the file, add to it, or create new files. Its result lists what it
    touched.
  - *PR outlet*: opens the PR from the builder's result.
  - *PR monitor*: today's PR supervision.
    - Watches review, CI and conflicts, and merges when allowed.
    - On a conflict or a failed check, it sends `rework` to the code builder, which works in the
      original worktree and session.
    - Approvals in Needs you submit an approving review with the owner's `gh` sign-in. GitHub
      doesn't allow approving your own PR, so those show Merge instead.
  - *Ticket monitor*: watches a Freshdesk ticket or a Slack thread for a reply or a status change,
    and reopens the work when the reporter comes back.
  - *Reply outlet*: posts to Freshdesk, Slack or an MCP connector.
    - Freshdesk: **private note by default**; public replies need approval.
    - Slack: thread reply, **drafted for approval by default**.
    - Sets the origin's status (Freshdesk status, Slack ✅).
  - *File outlet*: carries out the pipeline's own "after" instructions, such as moving the original,
    writing a summary file, or nothing. These are set per worker, as plain steps or a prompt. No
    default folder layout is built in; the "Folder to documents" template only suggests one
    (`out/`, `done/`), which can be edited.
  - *PR maintenance intake*: a GitHub connector query for open PRs that conflict or fail CI, using
    the one GraphQL query per project.

## Process layout
- **Main** (`src/main`): window, single-instance lock, login item, notifications, quit confirm,
  secrets.
- **Engine host** (`src/host`, utilityProcess): store (`node:sqlite` if Electron's Node has it, else
  better-sqlite3), module loader, connectors, scheduler, providers, command table, pipe server.
- **Renderer** (`src/renderer`, React): only `window.nightShift.{call,on}` through a sandboxed
  preload. Push topics, no polling.
- **CLI** (`src/cli`): talks to the app over the pipe `\\.\pipe\night-shift-<user>` with the install
  token. Every command takes `--json`. Names accept an id or a unique prefix. See the CLI section.

## CLI (`ns`)
- **App:**
  - `ns start`, `ns stop [--wait]`, `ns open [page]`.
  - `ns status`: health, the global pause, and counts by pipeline and stage.
  - `ns doctor`: checks Claude Code, gh, providers, connectors and disk.
  - `ns pause`, `ns resume`: the global pause.
  - `ns version`, `ns update [--check]`.
- **Work:**
  - `ns work list [--pipeline P] [--stage S] [--needs-you]`, `ns work show <id>`.
  - `ns work retry|cancel|start-now <id>`.
  - `ns work message <id> "text" [--interrupt]`, `ns work stop <id>`.
  - `ns work open <id>` (worktree), `ns work resume-here <id>` (Claude Code, same session).
  - `ns work tail <id>`: live steps.
- **Needs you:**
  - `ns needs list`.
  - `ns approve <id>...`, `ns reject <id> [--note]`, `ns answer <id> "text"`.
  - `ns verify approve|changes <id> ["notes"]`.
- **Pipelines:**
  - `ns pipeline list|show <p>`.
  - `ns pipeline automation on|off <p>`.
  - `ns pipeline try <p> <ref>`: dry run.
  - `ns pipeline export <p> > p.yml`, `ns pipeline import p.yml`.
- **Workers:**
  - `ns worker list|show <w>`.
  - `ns worker enable|disable <w>`, `ns worker set <w> key=value`.
  - `ns worker prompt <w> [--edit|--history]`.
- **Connectors:**
  - `ns connector list|show|test <c>`, `ns connector add <type> [--name] [key=value…]`.
  - `ns connector actions <c>`, `ns connector action <c> <action> [--yes]`. Without `--yes`, it
    prints the planned writes and asks.
  - `ns connector tools <c>`.
- **Providers and models:**
  - `ns provider list|test <p>`.
  - `ns models [--refresh] [--provider p]`, `ns models default <task> <provider/model>`.
  - `ns limits`: windows, budgets and failover state.
- **Usage:**
  - `ns usage [--from D --to D] [--compare prev|D..D] [--by pipeline|worker|model|task|day] [--csv]`.
  - `ns usage session <id>`.
- **Modules:** `ns module list`, `ns module trust <name>`.
- **Internal:** `ns mcp-bridge`, which only runs with a per-run token.
- **When the app isn't running:** `list`, `show` and `usage` read SQLite directly, read-only.
  Commands that change anything say "Night Shift isn't running; start it with `ns start`".
- **Local only:** the named pipe is the only way in. For remote use, ssh to the machine and run
  `ns` there.
- **PowerShell tab completion** for commands and for pipeline, worker, connector and work ids. The
  installer adds it to your profile after asking.
- **Output:** tables by default, or `--json` for scripts. Exit codes are 0 OK, 1 error, 2 "needs
  you" / not allowed, and 3 app not running.

## UI
Designed for dozens to hundreds of items in flight: the home page shows exceptions, not items.
- **Overview** (home, attention first):
  - Health appears only when something is wrong. A broken connector, a provider sign-in or usage
    limit, or a rate limit each become a Needs attention row. Otherwise a single quiet "everything
    else is healthy" line shows.
  - Totals: active, needs you, failed today, done today.
  - **Motion:**
    - When work finishes a stage, the cell it leaves flashes green.
    - The cell it arrives in then flashes blue.
    - A failure blinks red.
    - Counts update live from push topics.
    - With OS reduced motion, these become static outlines.
  - **Needs attention**: problems grouped by cause, worst first, each with one action. Examples:
    a connector can't sign in, so its workers are paused; 12 PR approvals waiting; conflicts whose
    rework failed twice; work no builder accepts; builds running over their expected time;
    questions.
  - A **pipelines × stages grid**. A pipeline is a triage worker and everything downstream of it.
    Each cell shows a count and the oldest age. Cells are gray when normal, amber when waiting on
    the owner or older than the stage's expected time, and red when failed or stuck. Every number
    opens the filtered Work list.
  - The expected time per stage is set per worker, with defaults.
- **Flow**: the wiring diagram (Connectors → Triage → Builders → Outlets → Monitors). It shows grants
  and `(type, target)` routes, with counts per box; clicking a box opens its settings in a side
  panel.
- **Lanes**: a live board per pipeline across the stages, for watching a single pipeline.
- **Work**: a list with filters, and a detail view.
  - **Header:** a chain of linked items across systems (origin → issue → PR, then side links such as
    a Slack thread), and a stage bar showing time in the current stage.
  - **Timeline:** every step, including the model used and why, verify-rule results and approvals.
  - **Live run:** shows **Steps** by default (the agent's own words plus one-line tool calls); a
    Full transcript toggle shows everything.
  - **Messaging a run works like Claude Code:** a message is delivered at the next pause by
    default, and a **Stop** button interrupts the current turn so you can then send your message.
  - **Cancel asks each time.** It lists what Night Shift created elsewhere (issue, PR, notes) and
    closes only the items you tick. The worktree is always removed.
  - Other actions: retry, start now past the cap, open the worktree.
- **Needs you**: questions and approvals (issue creation, public replies) from every worker, with
  notifications.
- **Runs**: every AI session, with usage, cost, the model used (and why) and its transcript.
- **Usage**:
  - Range picker (today, 7d, 30d, month, custom) with "compare to" (previous period, or any range).
  - Totals: cost, tokens, runs, average and median cost per run, and cost per completed item.
    Each shows the change against the comparison period.
  - A cost-over-time chart, stacked by pipeline or model.
  - A breakdown table by pipeline, worker, model or task kind, which drills down to the sessions.
  - Session detail lists each turn's tokens and cost.
  - CSV export.
- **First run** (skippable, four steps):
  1. **AI providers.** Detects Claude Code and its sign-in; API keys are optional.
  2. **Connect places.** Offers to import Night Shift 1 projects as GitHub connectors plus
     "GitHub issues to PRs" pipelines with automation off. Detects the `gh` sign-in. Quick-add
     buttons for Freshdesk, Slack, Folder, MCP and Web search.
  3. **Default models**, from the discovered lists: default, quick checks, decision maker and
     image generation.
     - Every dropdown works the same way. It lists every model, from every configured provider,
       that has the capability the task needs (image generation lists the models tagged `image-generation`).
       Models are grouped by provider.
     - No provider is tied to a task in the app. If no configured provider offers a needed
       capability, the dropdown says so and offers "Add a provider" or "Tag a model".
     - You can also pick "None (turn off)", which turns off image generation.
  4. **Done.** Lists the pipelines with automation off and a Review button, plus toggles for start
     at logon, `ns` on the PATH and notifications.
- **Verify**: preview, checklist, session chat, launch preview, open worktree, Open in Claude Code,
  approve or request changes.
- **Pipelines**: a list with health, and a plain-language editor.
  - Five steps: **Watch → Understand → Do the work → Deliver → Follow up**. Each step's card reads as
    one sentence, and a generated summary of the whole pipeline sits at the top.
  - Clicking a step opens only its settings, with a one-line explanation.
  - Routes read as "If it needs a code change in Reckless Realms → Code · RR builds it". The
    internal `type`/`target` names stay hidden; each kind of work comes from what builders
    describe.
  - Expected times sit under Advanced, with defaults.
  - "Try it on a real ticket" is a read-only dry run.
- **Settings**:
  - Connectors: an add gallery of the types, then a config form, test, discovered tools, actions,
    status and secrets.
  - Workers:
    - Added **from a preset, then adjusted**: the form opens prefilled with grants, prompts and
      defaults. "Start blank" lists the raw modules.
    - Fields: schema form, grants, intake, provider, automation, cap, interval and prompts.
    - **Prompts can be edited in the app or point to a file** (e.g. a repo's own instructions).
      In-app prompts keep a version history with compare and revert. Each run records which
      prompt version or file hash it used.
  - Providers.
  - Modules: built-in and folder, third-party flagged.
    - **Third-party modules need approval once per version.** A new or changed module (by file
      hash) is listed as "not trusted" and doesn't load until you approve it.
  - App: theme, notifications, start at logon, machine cap.
  - **Data retention:** usage and timing records are kept forever. Transcripts and screenshots of
    finished work are pruned after 90 days (adjustable). Disk use is shown.
  - **Updates install automatically when idle:** electron-updater downloads in the background and
    installs only when no run is active. Release notes are shown after the restart.
  - **Release feed:** GitHub Releases on a new `ianlee74/night-shift` repo. Creating that repo and
    publishing releases are owner-approved steps at milestone 9; nothing is pushed or published
    without asking.
  - **Theme:** light, dark, or follow Windows (the default).
- **Command palette (Ctrl+K):** jump to any work item, pipeline or setting, and run actions such as
  "pause all".
- **Global pause:** one switch in the title bar stops starting new work everywhere. Running turns
  finish.
- **Config sharing:** export a pipeline, with its workers and connector settings but no secrets, to
  a `.yml` file, and import it elsewhere. Secrets are asked for on import.
- **Retries:** two retries with backoff (1 minute, then 10 minutes), resuming the session when
  there is one. After that the item fails and shows under Needs attention with the error. This is
  adjustable per pipeline.
- **Several machines:** each machine's UI shows **only its own work**. Items another machine has
  claimed are skipped and noted in the log only.
- **Runs page:** running now at the top (elapsed time, cost so far), then recent runs (outcome,
  model, cost, duration). Filters by pipeline, worker, model and outcome.

## Milestones (commit after each)
1. **Shell:**
   - Electron main, preload and host; IPC command table; push topics; pipe CLI skeleton.
   - `node:sqlite` check; empty renderer shell.
   - **New repo** at `C:\Code\ianlee74\night-shift`, for `ianlee74/night-shift`.
     - `apps/night-shift` history is carried over with `git subtree split`.
     - The old code stays under `legacy/` for reference until milestone 6.
     - The owner creates the GitHub repo and pushes it; I don't.
     - `apps/night-shift` in ai-agents stays as it is (tag `night-shift-web-final`).
2. **Core:**
   - SDK package; module loader.
   - Connectors (interface, grants, secrets via main), workers, work store and stages.
   - Scheduler (intake → triage → route → build → deliver → outcome), leases, caps, needs-you and
     approvals.
   - Tested with fake connectors, workers and provider, including the cross-system case: a fake
     ticket connector feeds triage, which creates an item on a fake repo connector after approval,
     and the build runs from that.
3. **Claude Code provider:** `ask` and `run`, the MCP bridge for built-in connectors, transcripts,
   usage-limit pause, sign-in, resume after restart.
4. **Folder connector, triage preset, document builder, file outlet, and a thin Flow page:** the
   first end-to-end path, proving the SDK on the simplest system.
5. **MCP connector and Web search connector** (provider-native backend first, then a search API
   backend through the bridge).
6. **GitHub connector and workers:**
   - Port triage, implementation and PR jobs, the coordinator and rate limits; port the 109 tests.
   - One-time import of today's settings, plus each project's `night-shift.yml`, read once:
     projects become GitHub project connectors with triage, code builder, PR outlet and PR monitor
     workers, all with **automation off**.
7. **Freshdesk and Slack connectors, reply builder, reply outlet, ticket monitor:**
   - Tested against a fake HTTP server, plus a fake Socket Mode server for Slack.
   - Live only against a sandbox the owner provides (a Freshdesk sandbox, a test Slack workspace).
   - Slack template: "Slack questions to replies".
7b. **OpenAI and TypeSafe.ai providers**, plus the Models page with routing and the decision maker.
8. **Full UI:** Work, Needs you, Runs, Settings, finished Flow.
9. **Desktop and packaging:**
   - Close = quit with a running-work confirm; start at logon; notifications; window state.
   - NSIS per-user installer with `ns` on PATH; bundled skills in `extraResources`.
10. **Docs:** new SPEC (model, SDK, connectors and MCP bridge, stages, coordination, providers, rate
    limits), README, and a "writing a module" guide with an example connector and worker.

## Standing rules kept
- No pushes.
- No writes to Reckless-Software repos while testing; imported workers start with automation off.
- Secrets and tokens are never logged.
- Processes are spawned with argument arrays only.
- The app stays generic: project rules live in connector or worker config or in the source system.
- Commit per milestone.

## Verification
- `npm test`:
  - Core tests with fakes: routing, waiting, caps, leases, approvals, cross-system linking, restart
    recovery, grant enforcement (a read grant can't call a write tool).
  - The MCP bridge.
  - The provider, with a fake `claude`.
  - The ported GitHub tests.
  - Folder and Freshdesk tests against temp folders and a fake HTTP server.
- `npm run typecheck` across all packages.
- Playwright Electron smoke test: temp home, a folder connector, triage plus document builder plus
  file outlet with a fake provider. Drop a file and watch it cross the Flow page and land wherever
  the template's outlet steps put it.
- Manual:
  - `npm run app`.
  - Import today's projects and check that queues and counts read correctly with automation off.
  - `ns status`, `ns work list`, `ns stop`.
  - Build, install and uninstall the NSIS installer.
