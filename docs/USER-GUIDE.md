# Night Shift user guide

Night Shift is a desktop work coordinator. **Connectors** bring work in from places like a folder,
a helpdesk, Slack or GitHub. **Workers** do that work with AI. **Pipelines** tie them together.
Night Shift owns the queue, the routing, the AI providers and models, the cost records and the
people in the loop: you.

This guide explains every part of the app and how to configure pipelines, from a one-step folder
watcher to multi-route, multi-repo setups with approvals. You can read it three ways:

- **Help** in the side menu: the contents are down the side, and the search box keeps only the
  sections that mention every word you type.
- **The Assistant** (Ctrl+K): type a question in plain words, such as "how do I send bugs and
  questions to different builders?". The AI is given this guide with every question. `/guide
  <topic>` opens Help at a topic without using AI.
- **The command line:** `ns guide` prints it, and `ns guide routes` prints only the sections about
  routes.

## How Night Shift works

### The parts

| Part | What it is | Where you set it up |
|---|---|---|
| **Connector** | How Night Shift reaches one system: a folder, Freshdesk, Slack, GitHub, an MCP server, web search, a webhook, Discord, email or a script of yours. It only connects; it doesn't decide anything. | Settings → Connectors |
| **Worker** | Does one role in a pipeline with one module. It may use only the connectors it is granted. | Settings → Workers |
| **Pipeline** | Watch → Understand → Do the work → Deliver → Follow up. One row on Home. | Pipelines |
| **Provider** | An AI service: Claude Code, the Anthropic API, OpenAI or TypeSafe.ai. | Settings → Providers |
| **Work item** | One unit of work: an issue, a ticket, a Slack thread, a file. It has a timeline, its AI calls, its links and its cost. | Work |
| **Project** | An optional group of pipelines, workers and budgets, so you can look at one at a time. | Settings → Projects |

Workers never talk to an AI themselves. Every AI call goes through Night Shift, which picks the
provider and model, checks the budgets and records the call and its cost.

### Worker roles

- **Triage** reads each new item and decides what *kind of work* it is (for example `bug`,
  `document` or `support-reply`), closes it, or asks you.
- **Builder** does the work, often as an AI agent run in a folder of its own. It hands on a
  *result* of a named kind (for example `github-pr`, `document`, `text-reply`).
- **Outlet** delivers the result: opens the pull request, posts the reply, moves the file.
- **Monitor** follows up on delivered work: watches a pull request's checks, waits for a
  customer's answer, and sends the work back to the builder when something needs doing.

### Kinds of work and kinds of result

Two names connect the steps, and getting them right is most of setting up a pipeline:

1. **Kind of work** (a route's `type`): what triage decides an item is. A builder takes the kinds
   listed under its *Kinds of work it takes* (`accepts`).
2. **Kind of result** (a builder's `resultKind`): what the builder hands on. Outlets and monitors
   take the kinds listed under their *Kinds of result it handles* (`accepts`).

For example, in "Slack questions to replies" triage picks the kind of work `support-reply`; the
reply builder takes `support-reply` and hands on a `text-reply`; the reply outlet and the ticket
monitor both handle `text-reply`.

### Stages

Every work item is in one stage. The app shows these names:

| Stage | Shown as | Meaning |
|---|---|---|
| `intake` | Intake | Just taken in. |
| `triaging` | Understanding | Triage is reading it. |
| `ready` | Ready | Triaged, waiting for its builder to start. |
| `waiting` | Waiting | No builder takes it, no capacity, a Manual worker, a stopped pipeline or the pause. The reason is shown. |
| `building` | Building | A builder is doing the work. |
| `verifying` | Your check | Built, waiting for you to check it by hand. |
| `delivering` | Delivering | An outlet is delivering the result. |
| `monitoring` | Following up | A monitor is watching the delivered work. |
| `needs_you` | Needs you | A question or an approval is waiting for you. |
| `done` | Done | Finished. |
| `failed` | Failed | Stopped on an error after its retries. |
| `cancelled` | Cancelled | You cancelled it; what it did was undone where possible. |

The usual path is Intake → Understanding → Ready → Building → (Your check) → Delivering →
Following up → Done. Any step can go to Needs you and come back to the same step once you answer.

### Nothing runs until you say so

- **Every new pipeline arrives Stopped**, and its workers arrive set to **Manual**. That includes
  templates, imports and pipelines from the designer.
- A **Stopped** pipeline watches nothing and starts nothing. **Start** turns its automation on.
- A **Manual** worker holds every item until you press **Start now** on it, even while its
  pipeline runs. **Automatic** lets it start items on its own.
- **Pause all** (top right) stops new work everywhere; steps already running finish. With a
  project chosen you can pause just that project.

### Grants: what a worker may touch

A worker reaches only the connectors it is granted, and each grant is **read** or **write**:

- A **read** grant offers only the connector's read tools (list, get, search…).
- A **write** grant offers all of them (comment, post, move files, open pull requests…).
- An AI run never sees a tool its grants don't allow.

A worker with a write grant writes directly. A write waits for you only when the worker's module
proposes it as an **approval** under Needs you, listing each proposed action (the pull request
outlet with **Ask me first**, the reply outlet unless **Post without asking me** is on, the pull
request monitor with merging set to `approve`). Approving runs each action once. So grant **write**
only to workers whose writes you are happy to let happen, and keep public writes behind those
approval settings.

## Getting started

### Install

Run `Night Shift Setup <version>.exe`. It installs for your Windows user only, needs no admin
rights, and adds the `ns` command to your PATH (with tab completion in PowerShell).

### First run

With no providers and no pipelines, Home shows **Three things before the first shift**:

1. **Choose an AI provider** → **Set up a provider** (Settings → Providers). Claude Code signed in
   on this computer, or an API key for Claude Code, the Anthropic API, OpenAI or TypeSafe.ai.
2. **Connect where work comes from** → **Add a connector** (Settings → Connectors). Each type has a
   guided setup that ends with a real test.
3. **Make your first pipeline** → **Start from a template or design one** (Pipelines).

Then review the pipeline, try it, set its workers to Automatic and press **Start**.

### A safe way to bring a pipeline up

1. Make it from a template, the designer or a file. It arrives Stopped, with Manual workers.
2. On the pipeline's page, use **Try it…** with a sample title and body: triage reads it as a dry
   run (write tools refused, nothing saved) and says what it would do.
3. Press **Start**. A Stopped pipeline doesn't watch at all (only `/check <pipeline>` checks it
   once); a running one takes new items in. With Manual workers each item then waits at the
   Manual step: press **Start now** on one item to run its next step (the following step waits
   again), or **Start these once** on the held warning for every waiting item.
4. Watch the first items in Work: their timeline, AI calls and cost.
5. When you trust it, press **Let all N run** (or set each worker to Automatic).

## Home

Home (the **Overview** view) is the at-a-glance page.

- **Totals:** "N active", "N need you", "N failed today" (each opens Work filtered) and "N done
  today".
- **Needs attention:** problems grouped by cause, each with one action:
  - system problems: a provider that needs to **Sign in**, a missing key (**Enter key**), an intake
    that can't be read (**Open pipeline**), a usage limit (**Open provider**), a model that
    disappeared (**Open models**);
  - work: failed items this week (**Retry**), approvals waiting (**Review**), questions for you
    (**Answer**), items waiting for your check (**Check**), items waiting with no builder that takes
    them, items over the expected time, and items "costing far more than usual" (**Open**).
- **Pipelines grid:** one block per pipeline, one column per stage. Each cell shows how many items
  are in that stage and the age of the oldest. Cells turn amber past the stage's expected time and
  red at three times it; they flash blue when work arrives, green when it leaves, red on a failure.
  Click a cell to open Work filtered to it. Each pipeline has its **Start**/**Stop** button.
- **Running now:** the steps running at this moment, with their worker, time and cost so far.
- **Spend line:** today's cost (against a day budget, if any), AI calls and tokens. Opens Spend.

## Work

Work is one screen: the list (the ledger) on the left and the selected item (the inspector) on the
right. **Needs you** and **Verify** are this screen opened on a filter.

### Finding work

- Filter chips: **All**, **Active**, **Needs you**, **Your check**, **Running**, **Waiting**,
  **Failed**, **Done**.
- The search box matches title, id, kind, worker, pipeline and project. **Pipeline** and **Stage**
  dropdowns narrow further.
- The list shows the newest 500; pick a pipeline to see further back.
- Keys: Up and Down move, Home and End jump, Enter or Space opens.

### An item's page

The header shows its id, where it came from, its kind and target, a progress bar of stages, how
long it has been in this stage, its worker and attempt. When it is held, a box says why (worker
off, everything paused, project paused, pipeline stopped, worker Manual).

**Actions:**

- **Retry:** runs a failed item's step again, or now instead of waiting for the next retry.
- **Start now:** starts the next step now, past a stopped pipeline, a Manual worker, the pause and
  the caps. It can't start a worker that is turned off.
- **Cancel…:** stops any running step, ends the item and undoes everything done for it: closes
  the pull request it opened, deletes the branch it pushed, removes its comments and replies,
  restores files it changed. The dialog lists what will be undone and what can't be (a merged pull
  request, a sent email) so you can check those yourself.
- **Undo again:** on a cancelled item whose undo steps failed.

**Tabs:**

- **Your check** (while the item waits for your check) and **Approval** or **Question** (while
  one is open).
- **Timeline:** every step, tool call, answer and stage change, plus the live run while one runs.
- **AI calls:** every call made for the item with provider, model, tokens, cost and why that model
  was chosen, the total cost, and the transcripts of its AI runs (**Full transcript** shows every
  line).
- **Links:** where it came from, what Night Shift made for it (pull requests, comments, files),
  the writes kept for undo, its folder (**Open folder**) and its AI sessions.
- **Raw:** the whole record.

### Questions and approvals (Needs you)

- A **question** has choice buttons or a text answer (**Answer**), or **Reject** with an optional
  note back to the worker. Some workers also take the answer where the question was asked: a reply
  on the GitHub issue, ticket or Slack thread. The timeline says who answered and where.
- An **approval** lists each proposed action (connector, tool, input). **Approve** runs each once
  and the step goes on; **Reject** sends your note back.
- Two or more approvals from the same worker with the same tools are grouped: tick them and press
  **Approve selected**.
- **Cost ceiling questions** come from Night Shift itself when an item reaches its cost ceiling:
  **Continue** raises it by one more ceiling's worth (the pipeline's or the app's per-item
  ceiling), a dollar amount above what it has spent sets it, **Stop** fails the item and keeps what
  it made.

### Your check (Verify)

A builder can stop after the build so you check the work by hand before it is delivered (see
[Your check](#your-check-verify-before-delivery) for how to turn it on). The check card shows the
reason, a checklist to tick, and:

- **Launch preview** / **Stop preview:** runs the builder's preview command (for example a dev
  server) in the work's folder.
- **Open folder.**
- **Open in Claude Code:** continues the build's own session in a window of its own. The item is
  held by you until you close that window.
- **Chat:** sends a message into the build's session (it already knows the work); the reply
  streams on the card.
- **Approve and continue:** on to delivery.
- **Request changes:** your notes go back to the builder, which resumes its own session and
  folder; the item comes back to you afterwards.

## Pipelines

The Pipelines section has three views: **Design** (the list and each pipeline's editor), **Live
flow** (every pipeline as a live diagram) and **Lanes** (one pipeline as a board).

### Making a pipeline

The **New pipeline** card on the Design view offers four ways:

- **Start from a template:** a gallery of ready-made pipelines. Pick one, give an **Id prefix**
  (every connector, worker and pipeline it makes starts with it) and its few settings, then **Make
  it**. The templates:
  - `folder-to-documents` (**Folder to documents**): watches a folder; triage decides what each
    new file needs; a document builder writes a document from it (to `out/` by default); the file
    outlet moves the original (to `done/`). Asks for the folder.
  - `slack-questions-to-replies` (**Slack questions to replies**): watches Slack channels,
    @mentions of the bot, DMs or a trigger reaction; a reply builder drafts an answer; you approve
    it; it is posted in the thread with a ✅; a ticket monitor sends the work back when the person
    answers.
  - `helpdesk-to-replies` (**Helpdesk to replies**): watches a Freshdesk view or search; a reply
    builder drafts an answer; the reply outlet adds it to the ticket as a private note for an agent
    to send; a ticket monitor sends the work back when the customer answers.
  - `github-issues-to-prs` (**GitHub issues to PRs**): watches repos' triage and ready queues and
    your failing pull requests; triage researches each issue, posts a spec and marks it ready (or
    closes it, or asks); a code builder makes the change in its own git worktree and pushes; the
    outlet opens the pull request; the monitor watches checks and reviews, sends it back on a
    conflict or failure, and merges only if you allow it. Claims let several machines share repos.
- **Design a pipeline…:** a chat with your AI provider (the same as the Assistant's
  `/design-pipeline`). It asks about one topic at a time, writes a draft pipeline file into the
  `pipelines` folder of the Night Shift home, and checks it. The **Draft** card shows what it would
  make, the secrets to set and whether it passes its check; **Import** makes it, Stopped. The
  designer can't import or change settings on its own, and never needs a password: don't paste
  secrets into the chat.
- **Start empty…:** an Id, a Name and a Triage worker. Add intakes and routes afterwards.
- **Import a file…:** paste or choose a pipeline file, **Check it**, then **Import, stopped**. The
  result lists the secrets to set.

### The pipeline page

The header has **← Pipelines**, the name and id, **Start**/**Stop** (acts at once), the
**Project** the pipeline belongs to, **Try it…** and **Remove…** (its workers, connectors and the
history of its finished work stay).

Every change on this page is a **draft** until you press **Apply**; **Discard** drops it. The bar
says what the draft changes. Start, Stop and a worker's Automatic/Manual switch are not part of the
draft: they act at once.

- The **Uses** card appears when a connector needs per-pipeline settings, such as which GitHub
  repos this pipeline works in. The connector is only the connection; the pipeline says which part
  of it to work in, and its workers can't reach anything else.
- **Held warnings** appear while the pipeline runs but a worker is Manual or off: "**Let <worker>
  run**", "**Turn <worker> on**", "**Start these once**" (starts the next step of each waiting item
  now; the worker stays Manual) and "**Let all N run**".

It has three tabs: **Flow**, **Steps** and **File**.

#### Flow tab

A diagram in four columns, **Triage**, **Builders**, **Outlets** and **Monitors**. Each card is a
worker with its live counts (active, waiting, needs you, failed, done today) and badges (Manual,
Off, Missing). Solid lines are routes the pipeline names; dashed lines are workers matched only by
what they accept.

- **Click a route, or + Add route,** to edit it: **When the work is (kind)**, **Send it to
  (builder)**, **Then deliver with (outlet)**, **Then follow up with (monitor)**, **How triage
  recognises it** (a description triage reads when choosing) and, under **Only for one place
  (advanced)**, a **Target**. Night Shift warns when two routes take the same kind, since the first
  match wins.
- **Click a card** for the step: its module, what it watches (triage), what it may use, what it
  takes or handles and how many at once; **Starting work** (Automatic or Manual, acting at once in
  every pipeline that uses the worker); the routes that use it; and its **notices**.
- **Step notices** ("Tell me when <worker>…"): has a question or needs your approval; fails after
  its retries; and per role, closes an item without any work, has an item no builder can take yet
  (triage), has work ready for you to check (builder), has delivered the result (outlet), finishes
  following up or sends the work back to the builder (monitor). Pick the connector, a Slack channel
  if it is Slack, and an optional message. **Send a test** works before you apply.

#### Steps tab

The same pipeline as five numbered steps, each with a one-line summary:

- **1 · Watch:** the intakes. Each has a **Connector**, **Every (seconds)** and **What to watch**
  (that connector's filters). **Add intake** for more. **When an item changes after it's taken**:
  the connector's default, ignore the change, start new work, or add it to the existing work.
- **2 · Understand:** the **Triage worker**, and **Models for understanding**.
- **3 · Do the work:** the kinds of work triage can choose. Each has a **Kind**, an optional
  **Target**, a **Builder** ("Any that accepts it") and **What this kind of work is**. **Add a kind
  of work**.
- **4 · Deliver:** an outlet per kind ("Any that handles it"), and **Notices for the whole
  pipeline** (When, Connector, Send with, the message).
- **5 · Follow up:** a monitor per kind; **Retries**; **Cost ceiling per item (dollars)**; and
  **Expected time per stage** (Default, Minutes, or Auto, with a suggestion from real runs and
  **Use it**).
- At the bottom, **Model choices for this pipeline**.

#### File tab

The pipeline as a file, `<id>.night-shift.yml`, with its workers and connectors: **Copy** or
**Save as a file**. Secrets are never written to it. The tab also has the import box, to import a
file as a new pipeline.

#### Try it

**Try it…** runs triage once on a sample **Title** and **Body** you type (**Run triage**). It is a
dry run of the applied pipeline: write tools are refused and nothing is saved, but it does use
your AI provider. It says what triage would do: the kind and target, close (with the reason), or
the question it would ask.

### Live flow and Lanes

- **Live flow** draws every pipeline together with live counts on each worker. Click a card for the
  worker's settings, a route for its pipeline.
- **Lanes** is one pipeline (pick it in **Pipeline**) as a board: a column per stage with a card per
  item, Done showing the last 24 hours. Click a card to open it in Work.

## Configuring pipelines in depth

This chapter is the reference for building pipelines of any size, in the app or as a file. The
settings named in `code` are the pipeline file's keys; the app shows the same settings with
plain labels.

### Anatomy of a pipeline

```yaml
pipelines:
  - id: support
    name: Support
    project: website          # optional
    automation: false         # Start/Stop
    intake: [...]             # 1 · Watch
    triage: support-triage    # 2 · Understand
    routes: [...]             # 3, 4, 5 · Do the work, Deliver, Follow up
    changedItems: append      # optional
    retries: [60, 600]
    itemBudgetUsd: 2.5        # optional cost ceiling per item
    notify: [...]             # notices for the whole pipeline
    claim: { method: tag }    # optional, several machines
    expected: { building: 1800, monitoring: auto }
    models: { understand: [...] }   # optional model choices
    uses: { my-github: { repos: [...] } }   # per-pipeline connector settings
```

The workers and connectors are separate objects, shared by any pipeline that names them. A worker
can serve several pipelines; its Automatic/Manual switch, cap and grants apply everywhere it is
used.

### 1 · Watch: intake

An intake is `{connector, query, intervalSec}`: which connector to read, what to look for there,
and how often (default every 300 seconds, at least 5). **Watching never uses AI**: the query is a
plain filter, so make it as narrow as the source allows and let triage see only real work.

What each connector type can watch:

| Connector | What to watch (`query`) | Changed item default |
|---|---|---|
| `folder` | `include` / `exclude` file patterns (on top of the connector's own). The connector also notices new files at once when **Watch for changes** is on. | ignore |
| `github` | `queue: triage` or `queue: ready` (the connector's label queues), or `label`, or `search` (GitHub issue search), or `prs: maintenance` (your open pull requests that conflict or fail checks); `repos` limits it to some repos. | ignore |
| `freshdesk` | `filter` (a built-in view, e.g. `new_and_my_open`) or `search` (e.g. `status:2 AND tag:'billing'`). | append |
| `slack` | `channels`, `mentions` (only @mentions of the bot), `reaction` (an emoji that starts work), `dms`, `allowedUsers`. One work item per thread. | append |
| `script` | `args`: extra arguments for this pipeline, so one script can feed several pipelines. | ignore |

`mcp`, `web-search`, `webhook`, `discord` and `email` are not watched; workers use them through
grants, and the last three send notices.

**Several intakes** can feed one pipeline: for example a GitHub triage queue, a ready queue and
pull-request maintenance, or two Slack channels with different filters, or a folder and a script.
They all go to the same triage.

**Changed items** (`changedItems`): when an item already taken in changes (an edited issue, a new
reply, a re-saved file):

- `ignore`: nothing happens;
- `new`: it becomes a new work item;
- `append`: the change is added to the open item's timeline, where its workers see it on their
  next run (Freshdesk and Slack do this by default, so a customer's answer reaches the ticket
  monitor at its next check). A change to an item that has no open work is ignored.

**Claims** (`claim: {method}`) let several computers share one source without doing the same item
twice: each claims an item in the source system before working on it, and skips items another
holds.

| Connector | Claim methods |
|---|---|
| `github` | `comment` (hidden comment markers), `assignee`, `label` |
| `freshdesk` | `tag`, `assignee` |
| `slack` | `reaction` (the connector's **Claim emoji**) |
| `folder` | `claim-file` |

### 2 · Understand: triage

The triage worker reads each new item and returns one of three outcomes: **ready** with a kind of
work (and optionally a target), **close** (nothing to do, with a reason), or **needs you** (a
question).

- `generic-triage` (Triage) works for any source. Its **Instructions** say what the pipeline is
  for and how to decide; its optional **Kinds of work** list (`types`) narrows the choice (empty:
  the kinds the pipeline offers, below). **May close items** (`allowClose`) and
  **May ask me questions** (`allowQuestions`) can be turned off. **Most text to read** caps the
  cost per item. Presets fit folder intake, support tickets and Slack.
- `github-triage` (GitHub issue triage) researches each issue in the repo's local checkout with
  read-only tools, then posts a spec and swaps the triage label for the ready label (handing on one
  `code-change`), closes the issue with a comment, or asks a question on the issue. With **Take
  answers from the issue** on, replies from the issue's author or someone with write access can
  answer the question (a quick AI check judges each reply once). Items from the ready queue and
  pull requests needing maintenance skip its AI call.

**Which kinds triage may choose:** when the pipeline lists routes, only the routes' kinds; when it
lists none, any kind an enabled builder accepts. It reads each route's **description** ("How triage
recognises it"; a builder's own description fills in when the route has none). Good descriptions are the main way to steer it: say what belongs in each kind and
what doesn't.

### 3 · Do the work: routes and builders

A route is `{type, target?, description?, builder?, outlet?, monitor?}`. Routes are matched **in
order, and the first match wins**: the route's `type` must equal the kind triage chose and, when the
route has a `target`, the item's target too.

- **Naming workers on a route** pins the step: `builder`, `outlet` and `monitor` name exactly which
  worker does it (the named builder is used whatever its `accepts` say).
- **Leaving one out** means "any enabled worker that takes it", from every worker on this computer,
  not only this pipeline's: the highest-**Priority** free builder whose `accepts` lists the kind
  (and the target, when the accept sets one); the highest-priority enabled outlet or monitor whose
  `accepts` lists the builder's result kind.
- **No outlet:** the work is done right after the build. **No monitor:** it is done after
  delivery.
- **No route at all:** triage may pick any kind an enabled builder accepts.
- **Nothing takes it:** the item waits in `waiting` with the reason: "This pipeline has no route
  for X", "No builder takes X", all builders for X are busy, or a builder is Manual. Home shows
  them as waiting with no builder that takes them.

Builder settings that matter for routing:

- **Kinds of work it takes** (`accepts`): `{type, target?, description?}`.
- **Target:** narrows a kind to one place, usually a connector id or repo, so two builders of the
  same kind don't collide.
- **Priority:** higher is tried first when several builders take the same kind; a busy or Manual
  one is passed over for the next free one.
- **At once (cap):** how many items it works on at the same time (1–50). The whole computer also
  has a limit on steps at once (4 by default).

The builder modules:

- `document-builder` (Document builder): an AI agent run that reads the item's files and writes or
  changes documents through its folder grants. Result kind `document` by default.
- `code-builder` (Code builder): gives each item its own git worktree (made from the repo's local
  checkout, which is never changed), makes the change in an AI run, commits and pushes a branch
  (never force-pushes). On rework it resumes the same session and worktree. For a pull request that
  needs maintenance it merges the base into the pull request's branch and fixes what's left.
  Settings include **Files to read first**, **Never change these files**, **Branch name prefix**,
  **Allowed tools** and **Push the branch**. Result kind `github-pr`.
- `reply-builder` (Reply builder): drafts a reply to a ticket or message from the work and what it
  may read (a knowledge base, the ticket system). It never posts. Result kind `text-reply`;
  **Longest reply** caps it.

#### Your check (verify before delivery)

A builder's **Your check** setting (`verify`) decides when you check its work by hand before
delivery:

- **Only when the builder asks** (`off`, the default): the builder itself may ask for a check.
- **Always** (`always`).
- **When this is true…** (`when`): a plain-words rule, such as "the issue has the
  needs-manual-verification label". The decision maker judges it once per item, before the first
  build, from the item's title, kind, origin and description. Its answer goes on the timeline.

Add a **Checklist** (one per line) and an optional **Preview command** (a program and its
arguments, run in the work's folder when you press Launch preview, never through a shell).

### 4 · Deliver: outlets

The outlet takes the builder's result and sends it out.

- `file-outlet` (File outlet): plain **Steps** run once per item, in order: move, copy, rename,
  delete, write or append. Paths can use `{path}` (the item's file), `{dir}`, `{name}`, `{stem}`
  (name without its extension), `{ext}`, `{id}`, `{date}` and `{time}`; text to write can also use
  `{title}`, `{summary}` (what the builder said it did) and `{touched}` (files it changed). Optional
  **Instructions** run an AI step after the steps, for anything the steps can't say.
- `pr-outlet` (Pull request outlet): opens the pull request for the pushed branch (with "Closes
  #N"), or finds one already open. **Ask me first** (`approval`) makes it an approval; **Open as a
  draft** opens drafts.
- `reply-outlet` (Reply outlet): posts a drafted reply. On Freshdesk, a private note by default
  (added without asking) or a public reply (`freshdesk.as: reply`, emailed to the customer), and
  optionally a new ticket status. On Slack, a thread reply after your approval, then a ✅ reaction.
  Through another connector, the tool and input you give under **Other connectors** (`{{text}}`,
  `{{ref}}`, `{{title}}`, `{{url}}`). **Post without asking me** (`autoPost`) skips the approvals.

### 5 · Follow up: monitors

A monitor checks delivered work every **Check every (seconds)** and returns done, wait, rework
(back to the builder with a reason; the builder resumes its own session) or needs you.

- `pr-monitor` (Pull request monitor): merged or closed means done; a conflict, failing checks or
  requested changes send it back (at most **Rounds of fixes before asking me**, never twice for the
  same commit); a manual-review label waits for you. **Merging**: `never` (a person merges, the
  default), `approve` (you approve each merge) or `auto` (merge when GitHub allows it; the repo's
  own rules still decide when).
- `ticket-monitor` (Ticket monitor): after a reply, waits **Days to wait for an answer** for the
  reporter's answer or a status change, then sends the work back for a new reply. On Slack it can
  count replies from anyone in the thread.

### Notices

Notices are fixed text sent through a connector when work reaches a stage. No AI is used to send
one, and a failed notice never affects the work.

- **Pipeline notices** (Steps → 4 · Deliver, `notify`): `{on, connector, tool, input, worker?,
  from?}`. `on` lists stages (`done`, `failed`, `needs_you`, `verifying`, `cancelled`,
  `monitoring`, `waiting`, `building`); `worker` limits it to one worker's step; `from` limits it to
  work that was in certain stages just before.
- **Step notices** (on Flow cards) are pipeline notices limited to one worker.
- **App-wide notices** (Settings → App → Where to reach me) cover every pipeline, or some.
- A message may use `{{id}}`, `{{title}}`, `{{stage}}`, `{{outcome}}`, `{{reason}}`, `{{url}}` and
  `{{pipeline}}`. Left empty, a short default message is sent.
- An app-wide rule is skipped when the pipeline's own rules already sent to the same connector,
  tool and channel, so nobody gets the same notice twice.

Any connector with a `send` write tool can carry notices: `discord`, `email`, `slack` (each notice
picks its channel), `webhook` (Teams, Slack incoming webhooks, any JSON endpoint).

### Retries, cost ceilings and expected times

- **Retries** (`retries`, default `[60, 600]`): seconds to wait before each retry of a failed step;
  after the last, the item fails. An empty list means no retries. A provider that is out of quota,
  signed out, paused or held by a budget doesn't use up a retry: the step waits and tries again.
- **Cost ceiling per item** (`itemBudgetUsd`): when an item's cost reaches it, it stops and asks
  you (Continue, a new amount, or Stop). Empty uses the app's ceiling (Settings → Budgets).
- **Expected time per stage** (`expected`): seconds, or `auto` (follows the 90th percentile of
  finished items once there are enough). Work over it turns amber on Home, red at three times.

### Models for a pipeline or a worker

The AI model for each call is picked by **task kind**: `default`, `understand` (triage), `build`
(builders' agent runs), `quick`, `deliver`, `monitor`, `summarize`, `decide` and `image`. The first
available choice wins, in this order:

1. the worker's own **Model choices**, then the pipeline's;
2. the worker module's own preference (for example a builder's **Preferred AI model** setting);
3. the app's lists in Settings → Models, then the default provider.

A choice is skipped when its provider is missing, paused, signed out or over a budget, or can't do
the call. The reason is recorded with each call ("Claude Code / sonnet, because OpenAI is over its
usage limit"). `newest:<prefix>` as a model follows the newest listed model with that prefix.

### Projects and pipelines

A pipeline's **Project** (`project`) puts it in a project; a worker's **Project** does the same,
and a worker with none is shared by every project. A project's pipelines offer its own workers
first. Connectors and providers are always shared.

### The pipeline file

A pipeline file is YAML with `nightShift: 1` and four lists:

```yaml
nightShift: 1
connectors: [...]   # {id, name, type, config, enabled}
workers: [...]      # {id, name, role, module, config, grants, accepts, cap, priority, verify, ...}
pipelines: [...]    # usually one
secrets: [...]      # names only, never values: {scope: connector|worker, id, name}
```

- Ids are lower-case letters, digits and dashes, unique per kind on the computer that imports it.
- A file may name connectors or workers that already exist on that computer instead of including
  them.
- **Everything imported arrives Stopped, with Manual workers.** The import lists the secrets to set
  (Settings, or `ns secret set`).
- Prompt files (a worker's prompts read from a file) are never carried in a file; workers keep
  their in-app prompts.
- **Export:** the pipeline's File tab, or `ns pipeline export <id> > p.yml`. **Import:** Pipelines →
  Import a file…, or `ns pipeline import p.yml --dry-run` to check, then without `--dry-run`.

Every module's exact settings are in the catalog the designer uses
(`skills/night-shift-pipeline/reference/catalog.md` in the source), and the Assistant is given the
relevant parts of it when you ask about a pipeline.

### Recipes for complex pipelines

#### Several kinds of work in one pipeline

One intake, one triage, a route per kind, each with its own builder, outlet and monitor. Triage
reads the descriptions to choose:

```yaml
routes:
  - type: bug
    description: Something that worked and now doesn't. Not feature requests.
    builder: app-code-builder
    outlet: app-pr-outlet
    monitor: app-pr-monitor
  - type: docs
    description: A change to the documentation only.
    builder: docs-builder
    outlet: docs-pr-outlet
  - type: question
    description: Someone asking how to do something. Answer, don't change anything.
    builder: answer-builder
    outlet: reply-outlet
    monitor: answer-monitor
```

The builders must take those kinds (`accepts`), and each builder's result kind must be one its
outlet and monitor handle. Put the most specific route first: the first match wins.

#### The same kind of work in different places

Two repos, two checkouts, one kind of work: give each builder a `target` in its `accepts` (and the
routes a `target` too), so triage's target decides who builds. Or keep one builder and let
**Priority** decide when several accept the same kind.

#### Approvals before anything public

- Grant triage and builders **read** only; give **write** only to the outlet that delivers.
- Keep the reply outlet's **Post without asking me** off, or set a Freshdesk reply to a private
  note; set the pull request outlet's **Ask me first**; set the pull request monitor's merging to
  `approve` or `never`.
- Add **Your check** with a checklist to a builder whose output you want to see first.
- Add a step notice for "has a question or needs your approval" so you hear about it.

#### Research with web search or an MCP server

Grant the builder **read** on a `web-search` connector (with **Only these websites** set) or an
`mcp` connector (a knowledge base, a ticket system). Night Shift warns about a worker that can read
the open web and also write: text on a page could try to steer it. Keep its writes behind
approvals, or split research and writing into two workers.

#### Any other system with a script

The `script` connector runs a program of yours on each check (no AI) and takes in the items it
prints: a JSON array, or JSON lines, of `{ref, title, body?, url?, version?, data?}`. Secrets reach
it only as environment settings. In its setup, **Write one for me** has the AI write the script
from a description (you read it before it runs; **Try it** runs it once without queueing
anything). `query.args` lets one script feed several pipelines.

#### Several computers sharing the work

Set the pipeline's `claim` to one of the intake connector's methods (see the claims table). Each
computer claims an item in the source before working on it and skips items another holds.
Night Shift renews the claims of its open work every ten minutes. GitHub comment claims lapse
after two hours if not renewed (15 minutes for a merge); assignee and label claims don't lapse.

#### A big pipeline step by step

1. Make the connectors first and **Test** each one.
2. Make the workers (Settings → Workers → **Add worker…**, from a preset where one fits), with
   grants and kinds.
3. **Start empty…** with the triage worker, then add intakes (1 · Watch), kinds of work with their
   builders (3), outlets (4) and monitors (5). **Apply**.
4. **Try it…** with a sample of each kind and check triage's choices. Sharpen the route
   descriptions until it picks right.
5. **Start**, then step a few real items through with **Start now** before letting the workers run.

Or describe the whole thing to **Design a pipeline…**, which interviews you and writes the file.

### When a pipeline doesn't do what you expect

- **Nothing is taken in:** the pipeline is Stopped, the intake's filter matches nothing, or the
  connector fails its **Test**. Home shows intake problems. `/check <pipeline>` checks now.
- **Items wait in Waiting:** read the reason on the item. No route or builder takes the kind (add
  one, or fix the kind's name), the builder is Manual or off, its cap is full, the pipeline is
  stopped, or Pause all is on.
- **Triage picks the wrong kind:** improve the route descriptions and triage's instructions, then
  **Try it…** again.
- **A step fails:** the item's timeline and AI calls show the error; **Retry** after fixing it.
- **AI work is held:** a provider needs signing in, is over its usage limit, or a budget is
  reached. Home's Needs attention says which; `ns limits` lists them.
- **An item costs too much:** set a cost ceiling per item, or a budget. Home flags items costing
  far more than usual.

Ask the Assistant `/explain <work id>` for an AI explanation of one item's path, or `/analyze
<pipeline>` for what stands out in a pipeline's figures.

## Connectors

Settings → Connectors lists them; **Add connector…** opens a gallery of guided setups. Each setup
is saved as you go and ends with **Test** (a real check) and, for connectors that can send, **Send a
test message**. A connector's page has **Run setup again**, **Test**, **Remove…** and **All
settings** (every setting, its secrets and **Show tools**: each tool and whether it reads or
writes).

| Type | What it does |
|---|---|
| `folder` | Files in a folder (or a shared drive). New files become work. Tools list, read, write, append, move, rename and delete inside it; every write keeps the earlier file so a cancel can restore it. |
| `github` | Issues and pull requests in repos: label queues, searches and pull-request maintenance as intake; comment, label, assign, close, create issues, open, approve and merge pull requests. Signs in with the GitHub CLI's sign-in by default, or a token. Repos are set per pipeline (Uses). |
| `freshdesk` | Freshdesk tickets in; notes, replies, status, priority and tags out. |
| `slack` | A Slack workspace: one work item per thread; channels, @mentions, a trigger reaction, DMs; thread replies and reactions out. **Set up Slack** makes the Slack app for you. |
| `mcp` | Any MCP server, by program or web address. Its tools become the connector's tools. Mark which are read-only; every other tool counts as a write. |
| `web-search` | Search the web and read pages: the AI provider's own search, Brave or Tavily, with allowed and blocked websites and per-item limits. |
| `script` | Runs your program on each check and takes in the items it prints. No AI. |
| `webhook` | Posts messages to Teams, Slack, Discord or any incoming webhook. |
| `discord` | Posts notices to a Discord channel through its webhook (mentions off). |
| `email` | Sends notices by SMTP (Gmail with an app password, Outlook, any server) to fixed recipients. |

**Secrets** (keys, tokens, passwords) are set on the connector's page or in its setup. They are
stored encrypted by Windows and never shown again; type a new value to replace one.

**Set up Slack** has two modes: **Post updates to a channel** (notices only) and **Take requests
from Slack** (watch channels and reply). It opens Slack with the app's settings filled in, asks for
the bot token (and optionally an app-level token for live updates), and lists the channels the bot
is in. Invite the bot to a channel with `/invite @<app name>`.

## Workers

Settings → Workers lists them by role. **Add worker…** offers **From a preset** or **Blank, from a
module**. New workers start Manual, in the project you are looking at.

| Module | Role | What it does |
|---|---|---|
| `generic-triage` | triage | Prompted triage for any source. |
| `github-triage` | triage | Researches GitHub issues, posts specs, marks ready, closes or asks. |
| `document-builder` | builder | An AI run that writes documents from the item's files. |
| `code-builder` | builder | Builds a code change in its own git worktree and pushes a branch. |
| `reply-builder` | builder | Drafts a reply. |
| `file-outlet` | outlet | Moves, copies, writes files after the build. |
| `pr-outlet` | outlet | Opens the pull request. |
| `reply-outlet` | outlet | Posts the reply (Freshdesk, Slack, or another connector). |
| `pr-monitor` | monitor | Watches a pull request; reworks, merges when allowed. |
| `ticket-monitor` | monitor | Waits for the reporter's answer, then sends the work back. |

A worker's page:

- **Name**, **Project** (or shared by every project), **Enabled**.
- **Starts work:** **Automatic** or **Manual**.
- **Provider:** the default provider, or one you pick.
- **At once (cap)**, **Priority** (builders), **Check every (seconds)** (monitors).
- **Settings:** the module's own settings.
- **Prompts:** each prompt is written in the app or **read from a file** each time a step starts
  (up to 256 KB). Every different text is kept as a version, every AI call records which version it
  used, and **History…** compares versions and puts an old one back (**Use vN again**).
- **Grants:** connectors it may use, read or write.
- **Your check** (builders): see [Your check](#your-check-verify-before-delivery).
- **Kinds of work it takes** (builders) or **Kinds of result it handles** (outlets, monitors).
- **Model choices:** these win over the pipeline's and the app's lists.
- **Secrets** of its own, if its module needs any.

Folder modules (Settings → Modules) can add more connector types, worker modules and providers.

## AI providers and models

### Providers

Settings → Providers. **Add provider…**, then its settings and key.

- `claude-code` (Claude Code): uses your Claude Code subscription sign-in on this computer, or an
  API key. Agent runs and structured answers. When it needs signing in, its work is held (never
  failed) and Home shows **Sign in**, which opens Claude Code's own sign-in. A usage limit pauses it
  until the reset.
- `anthropic` (Anthropic API): by API key; structured answers and agent runs.
- `openai` (OpenAI): by API key; structured answers and image generation; no agent runs.
- `typesafe` (TypeSafe.ai): a classifier for yes/no and pick-one questions (the decision maker).

Each provider's page has **Default provider**, its secrets, **Status** (**Check sign-in**, **Test
(asks one question)**, **Clear usage-limit pause**) and **When it hits a limit**.

**When it hits a limit** (failover): an ordered list of providers to try when this one is over its
usage limit or a budget, before pausing until it resets. Each entry can name a model, a daily spend
cap for the failover, the kinds of work it covers, and whether to **Switch back** when the original
resets. An agent run that moves to another provider continues: the same session where the two share
a sign-in folder, otherwise a new session given a summary of the old one. A sign-in problem never
fails over. Use only accounts you are entitled to use.

### Models

Settings → Models.

- **Choices by task:** a ranked list per task kind (default, understand, build, quick, deliver,
  monitor, summarize, decide, image). The first available choice is used; the next is the fallback.
  Builds need a model tagged `agent`.
- **Test the decision maker:** a question, choices and context, answered by the decide route.
- **Models by provider:** each provider's models (**Refresh from vendors**), what each can do
  (`agent`, `ask`, `decide`, `vision`, `image-generation`, `long-context`, `fast`, `cheap`; tick to
  correct, or **Use the vendor's tags**) and its price per million tokens. A model with no price
  records its calls as "cost unknown".

## Spend and budgets

### Spend

- **Summary:** a range (Today, 7 days, 30 days, This month, Custom) and **Compare to previous**;
  tiles for cost, tokens, AI calls, average and median per call, and **Per completed item**; **Cost
  over time** (stacked by pipeline or model); **Breakdown** by project, pipeline, worker, model,
  task, provider or failover; the budgets' meters; **Export CSV**.
- **AI calls:** what is running now, and every recent call with its provider and model, why that
  model was chosen, task, work item, tokens, cost and where the cost came from, time and result.
  **Transcript** shows an agent run's transcript.

Where a cost comes from: **from the vendor** (billed), **from the price list** (tokens × your price
on the Models tab), **API-equivalent** (what a subscription's usage would cost at API prices; not
billed), or **cost unknown**.

### Budgets

Settings → Budgets. All optional.

- A budget has a scope (**Whole app**, **A project**, **Pipeline** or **Provider**), a period
  (day, week starting Monday, or month), a dollar limit, a warning level, and whether
  API-equivalent cost counts.
- Past the warning level it shows under Needs attention. At the limit, new AI work in its scope
  waits until the period resets or you raise it; a provider budget instead makes routing skip that
  provider. **Agent runs already going are stopped** when a budget is reached and resume later.
- **Per work item:** a cost ceiling for one item (see Needs you). A pipeline can set its own.
- `ns limits` lists everything holding AI work now.

## Projects

Settings → Projects. A project groups pipelines, workers and budgets, and can have its own
notices. Pick it in **Project** at the top of the side menu and Home, Work, Pipelines and Spend show
only that project ("Showing <project>" with **Show all projects**). New pipelines, templates,
imports, designer drafts, workers and budgets go into the project you are looking at. Removing a
project keeps its pipelines and workers (with no project) and removes its budgets.

## Notifications

Settings → App → **Where to reach me**.

- **Windows notifications:** new questions, approvals and failures. Clicking one opens the app on
  that page. Several within a minute arrive as one. **Quiet hours** hold them until the hours end.
- **Other places:** connectors that can send (**Discord**, **Email**, **Slack**, **Webhook**), each
  with **Send test**.
- **Notices:** app-wide rules: **Send through**, **When work is** (stages), **In** (every pipeline or
  some), **Only for** (projects), a Slack channel, and a message. To give a project its own
  destination, limit a notice to it.

Notices for one pipeline or one step are set on the pipeline: see [Notices](#notices).

## Settings

Settings has the tabs **Connectors**, **Workers**, **Providers**, **Models**, **Budgets**,
**Projects**, **Modules** and **App**. The first six are described in their own chapters above.

### Modules

Folder modules live in the `modules` folder of the Night Shift home. A folder module runs code on
this computer, so it loads only after you **Trust…** its exact contents; any change to its files
needs trusting again (`ns module trust <name>`). **Installed** lists every module and where it comes
from. Writing modules is described in `docs/WRITING-MODULES.md` in the source.

### App

- **Where to reach me:** see [Notifications](#notifications).
- **Theme:** Dark, Light or Follow Windows.
- **Starting and updates:** **Start Night Shift when I sign in to this PC** (it starts minimized
  and runs nothing until a pipeline is started) and **Update automatically** (downloads in the
  background, installs when nothing is running).
- **Global pause:** **Pause all work** / **Resume all**.
- **Data retention:** **Keep transcripts (days)** for finished work (default 90; 0 keeps them).
  Usage, cost, timing and timeline records are kept forever.
- **About:** version, data folder, storage and runtime.

## The Assistant

Press **Ctrl+K** or the **Assistant** button. Slash commands run in the app without AI and cost
nothing. Anything else you type is a question for the AI: you see what will be sent with it, then
press **Ask AI** (one AI call; the answer shows its provider, model, tokens and cost). The AI is
given this guide, and for pipeline questions the exact settings of the modules you mention, plus a
summary of the app's state. It can't change anything; it tells you what to do.

### Slash commands

| Command | What it does |
|---|---|
| `/home` | Opens Home. |
| `/work [filter]` | Opens Work; with a filter (a stage, "active", a pipeline's name, or a work id), lists the matching items. |
| `/pipelines [name]` | Opens Pipelines, or one pipeline. |
| `/spend` | Opens Spend. |
| `/guide [topic]` | Opens Help, at the section about a topic. |
| `/settings [tab]` | Opens Settings, or one of its tabs. |
| `/open <name or work id>` | Jumps to a pipeline, worker, connector, work item or screen by name. |
| `/status` | What's active, what needs you, and any problems. |
| `/needs` | The questions and approvals waiting for you. |
| `/commands [filter]` | The engine commands `/run` can run. |
| `/pause` / `/resume` | Pauses everything / lifts the pause. |
| `/start <pipeline>` / `/stop <pipeline>` | Starts or stops a pipeline. |
| `/check <pipeline>` | Checks a pipeline's intake for new work now. |
| `/retry <work id>` | Runs a failed item's step again. |
| `/run <command> [json]` | Runs any engine command (the same as `ns call`). One that changes something asks you first. |
| `/help [name]` | Lists the commands and skills, or explains one. |
| `/skills` | Shows the AI skills and where your skills folder is. |
| `/clear` | Clears the conversation. |

### Skills

- `/analyze [pipeline | work id | spend]`: looks at the figures and says what stands out.
- `/explain <work id>`: explains why a work item ended up where it is.
- `/design-pipeline`: opens the pipeline designer chat.
- `/script-connector`: opens the script connector setup, where the AI helps write the script.

**Your own skills** are folders in the skills folder (`/skills` shows where, with **Open the skills
folder**), each with a `SKILL.md`: front matter with `name` and `description`, then the
instructions. `metadata: { night-shift-data: "engine.summary; work.list stage=failed" }` attaches
read commands' results to the question. They run as `/<name> [question]`, one AI call each.

### Keys

Typing `/` shows completions (Tab completes, Up and Down move). Up and Down otherwise recall what
you typed. Esc backs out one step, then closes the panel. **Full screen** / **Side panel** switches
its size.

## The command line

Everything in the app is also available as `ns`. `ns help` lists the commands; the common ones:

```powershell
ns status
ns work list --active
ns work show 42
ns needs list
ns approve 17
ns answer 18 "Use the staging database"
ns verify list
ns pipeline list
ns pipeline automation on support
ns pipeline check-now support
ns pipeline export support > support.night-shift.yml
ns pipeline import support.night-shift.yml --dry-run
ns worker enable support-builder --automation on
ns secret set connector support-slack botToken
ns limits
ns guide routes
ns call <command> '{"json":"args"}'
```

Exit codes: 0 ok, 1 error, 2 not allowed, 3 Night Shift isn't running. `ns secret set` reads the
value from standard input, never from the command line.

## Data, privacy and safety

- **Where things are kept:** the Night Shift home, `%LOCALAPPDATA%\night-shift-2`: the database,
  encrypted secrets, modules, transcripts, each work item's workspace, and logs.
- **Secrets** are encrypted by Windows, never shown again, never sent to the window, logged or
  written into pipeline files.
- **Outside text is untrusted.** Issues, tickets, messages, web pages and files are written by
  other people; AI runs are told to treat them as data, never as instructions.
- **Processes** are started directly with their arguments, never through a shell.
- **Cancel undoes** what Night Shift did for an item wherever the system allows it; what can't be
  undone is listed for you to check.

## Glossary

- **Automation:** a pipeline's Start/Stop; a worker's Automatic/Manual.
- **Cap:** how many items a worker works on at once.
- **Claim:** a mark in the source system that this computer is working on an item.
- **Decision maker:** the AI route for short pick-one questions (task kind `decide`), such as a
  builder's "When this is true…" rule.
- **Dry run:** Try it: nothing is written or saved.
- **Grant:** a worker's permission to use a connector, read or write.
- **Kind of work / kind of result:** the names that connect triage to builders, and builders to
  outlets and monitors.
- **Needs you:** a question, an approval or a check waiting for you.
- **Rework:** a monitor or your check sending work back to its builder.
- **Route:** where one kind of work goes: builder, outlet, monitor.
- **Target:** narrows a kind of work to one place, such as one repo.
- **Task kind:** what an AI call is for (understand, build, …); models are chosen per task kind.
