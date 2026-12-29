# Night Shift user guide

Night Shift is a desktop work coordinator. **Connectors** reach the places work lives: a folder,
a helpdesk, Slack, GitHub, email, an MCP server or the web. **Pipelines** are graphs you draw on a
canvas: **triggers** bring items in, **steps** each do one thing (decide, do AI work, write
somewhere, watch, ask you, wait, join), and **lines** carry an item from a step's output to the
next step. Night Shift owns the queue, the AI providers and models, the cost records and the
person in the loop: you.

This guide explains every part of the app and how to configure pipelines, from a one-step folder
watcher to branching, looping pipelines with approvals. You can read it three ways:

- **Help** in the side menu: the contents are down the side, and the search box keeps only the
  sections that mention every word you type.
- **The Assistant** (Ctrl+K, or the Assistant button (a speech bubble) at the top right): type a question in plain words, such as "how do I send bugs and
  questions down different paths?". The AI is given this guide with every question. `/guide
  <topic>` opens Help at a topic without using AI.
- **The command line:** `ns guide` prints it, and `ns guide triggers` prints only the sections
  about triggers.

## How Night Shift works

### The parts

| Part | What it is | Where you set it up |
|---|---|---|
| **Connector** | How Night Shift reaches one system: a folder, Freshdesk, Slack, GitHub, Azure DevOps, an MCP server, web search, a webhook, Discord, email or a script of yours. It only connects; it doesn't decide anything. | Settings → Connectors |
| **Pipeline** | A graph of triggers, steps and lines, with one Start/Stop and its own Pause. One row on Pipelines, and on Home while it has work in flight. | Pipelines |
| **Trigger** | Makes items: from a connector (a new Slack thread, a new issue, a new file) or on a schedule. | On the pipeline's canvas |
| **Step** | One thing done to an item: a Decide step, an AI Work step, an action, a monitor, an Ask me, a join or a wait. Each step has named **outputs**. | On the canvas |
| **Line** (edge) | Joins a trigger, or one output of a step, to the next step. | On the canvas |
| **Work item** | One unit of work: an issue, a ticket, a Slack thread, a file. It carries **fields** that steps read and write, and keeps its path, step runs, AI calls, links and cost. | Work |
| **Provider** (account) | An AI service: Claude Code, Codex, the Anthropic API, OpenAI, Google Gemini or TypeSafe.ai. | Settings → AI → Accounts & models |
| **Project** | A group of pipelines and budgets, so you can look at (and pause) one at a time. Every pipeline belongs to one. It can also set a boundary: the repos, folders and connections its pipelines may use, and how their worktrees are made. Each has a Summary of the work done, a log its pipelines write to, and its settings. | Projects |

Steps never talk to an AI themselves. Every AI call goes through Night Shift, which picks the
provider and model, checks the budgets and records the call and its cost.

### Steps, outputs and lines

Each step does one thing and then leaves by one of its **outputs**: a Decide step by the output it
picked (`bug`, `joke`, `yes`), an AI Work step or an action by `done`, an Ask me by the choice you made.
Any output can be drawn to any step, so work can branch, loop back and run side by side. An output
drawn to several steps starts a **branch** for each; the item is finished when every branch has
ended. An output with no line ends its branch there.

Every step also has two built-in outputs, `error` and `needs you`. Left unwired, a failed step or
a question brings the item to you under Needs you. See
[Errors, questions and restarts](#errors-questions-and-restarts).

When many outputs go to the same steps (every step's `error` to one "tell me what broke" flow, say),
send them to a **sub-pipeline** instead of drawing every line: a named marker that its outputs show
as a tag, and that leads on to its steps. See [Sub-pipelines](#sub-pipelines).

### Stages

Every work item is in one stage. The app shows these names:

| Stage | Shown as | Meaning |
|---|---|---|
| `running` | Running | Taken in and moving through its pipeline. A step may be running for it now, or it may be queued, paused before a step, held (a stopped pipeline, the pause, the machine's limit, its pipeline's **Most items at once**, a provider or budget hold) or waiting on a monitor or a Wait step. |
| `needs_you` | Needs you | An Ask me, a failed step, a decision or an approval is waiting for you. |
| `done` | Done | Every branch has ended. |
| `failed` | Failed | Every branch has ended and at least one was stopped: you pressed **Stop branch** on a failed step or a question. **Retry** starts the stopped branches again; **Retry from…** carries it on from a step you pick. |
| `cancelled` | Cancelled | You cancelled it; what its steps wrote was undone where possible. |

Where an item is inside its pipeline is shown on its page: the path it took and which step each
live branch is at.

### Nothing runs until you say so

- **Every new pipeline arrives Stopped.** That includes samples, imports and pipelines from the
  designer.
- A **Stopped** pipeline watches nothing and starts nothing. **Start** turns it on. A pipeline
  with errors can be saved, but it can't be started (and saving errors into a running pipeline
  stops it).
- **Test items** run even while the pipeline is stopped, and **stop before every action** until
  you let them go on, so trying a pipeline never writes anything by surprise.
- **Pause all** (top right of each page, while a pipeline is running) stops new steps everywhere; steps already running finish. With a
  project chosen you can pause just that project. It differs from **Pause all listed** on the
  Pipelines page, which pauses each listed pipeline on its own (like pressing each row's **Pause**);
  the header's **Pause all** leaves the pipelines' own pauses alone, and its Resume doesn't lift them.
- **Pause** on a pipeline (its canvas, its Home row, or **Pause all** → **Pause <pipeline> only**
  while its canvas is open), while it is running, **drains** that one pipeline: its triggers aren't
  checked (and **Check now** is refused), so nothing new is taken in, but every item it already has
  **runs through to the end**, step after step. **Pause before this step**, Ask me, Needs you, retries,
  **Most items at once** and **Steps at once** still apply to those items. Start now and test items run
  too, and **Run again** is refused. Next to **Resume** a note shows how it is going: **Finishing N**,
  **N waiting on you** or **Empty**. When it reads **Empty** you can change the pipeline (or put in a
  new version) and press **Resume**. Items keep the version they started with, so editing the
  pipeline while it drains doesn't change them. Other pipelines carry on. It differs from **Stop**:
  Stop holds the items at their next step (except Start now and test items) and is saved in the
  pipeline (and exported and copied with it); Pause lets items finish, is not saved in the pipeline,
  and **Resume** works without checking the pipeline first (except while it is **Not reviewed**: see
  [Sample updates](#sample-updates)). To hold a pipeline's items too, use
  Stop; to stop all AI work at once, use **Pause all**. A paused pipeline's
  **Pause** button turns yellow and reads **Resume** on its canvas, on its Home row and in the
  Pipelines list. A row's dot is green when the pipeline is running, amber when it is paused and red
  when it is stopped. **Stop** also lifts the pipeline's own pause, so
  after Stop a single **Start** runs it again. **Pause** is disabled while the pipeline is stopped (on its
  row, its canvas and in **Pause all**). A pipeline paused while stopped (with `ns pipeline pause` or the
  Assistant's `/pause`) shows an amber dot, keeps **Resume**, and stays paused after Start until **Resume**. Stop doesn't lift Pause all or a
  project's pause. A copy of a paused pipeline isn't paused, and deleting a
  pipeline forgets its pause. After Resume each trigger is checked when it is next due, or with **Check now**.
- **Held (focus):** `ns run --only` holds every pipeline outside the ones it names, as Pause all does
  (triggers aren't checked and no new steps start), for this session only (see "Running without the window"). The app shows **Running only: …** with
  **Run all**, and the held pipelines read **Held (ns run --only)** instead of Pause or Resume.
  Nothing is saved; **Run all** or `ns pipeline focus --clear` lifts it, and so does quitting Night Shift.

### Only actions write

- **AI steps only read.** An AI Decide step or an AI Work step may be given **read** access to connections
  (**Connections it may read**). It sees only those connections' read tools (list, get,
  search…), never a write tool. (An AI Work step working in a workspace changes files there, and
  in a project's **Read and write** folders, but writes to no connection.) The `ask_advisor`
  tool an agent run may get (see [AI Work](#ai-work-making-something-with-ai)) writes nothing
  either: it only asks the Advisor job's model a question.
- **Every write is an action step:** a reply, a comment, a new issue, a push, a pull request, a
  message. You can see each one on the canvas.
- **Most samples put an Ask me before each action**, on every path. Folder organizer moves clear
  matches automatically within its chosen folder and asks when the AI is uncertain, and Status
  chatbot replies to questions right away (see
  [Making a pipeline](#making-a-pipeline)).
- A monitor's connection is read only too.

So the canvas shows every place a pipeline can change something. Put an **Ask me** step before
any action you want to approve first.

## Getting started

### Install

Download `Night-Shift-Setup-<version>.exe` from the latest release on the Releases page of
`ianlee74/night-shift` (https://github.com/ianlee74/night-shift/releases/latest) and run it. The
website (https://ianlee74.github.io/night-shift/) has the same download button. It is a
short wizard: **Welcome**, **Install**, **AI programs**, then **Finish** (which starts Night Shift).
It installs for your Windows user only, needs no admin rights (there is no "all users" choice), and
adds the `ns` command to your PATH (with tab completion in PowerShell). The **AI programs** page
checks whether Claude Code and Codex are installed on this computer. For each one that isn't, it
says how to install it and has an **Install instructions** link to the vendor's page; **Check again**
looks again, so you can install one while the page is open. Both are optional: you can use Night
Shift with an API key alone. Night Shift never downloads or installs Claude Code or Codex itself,
and it ships no vendor SDK or program. A silent install (`Night-Shift-Setup.exe /S`) and **Update
Now** show no pages. The installer isn't code-signed yet, so Windows SmartScreen may warn that it
doesn't know the publisher: press **More info**, then **Run anyway**. Download it only from the
project's Releases page or website. Updates come from the same releases (see Update Now below). Night Shift is MIT licensed. The install folder's `resources` folder holds `LICENSE.txt` and
`THIRD-PARTY-NOTICES.md`, the licenses of the packages it ships with.

### The window

The window has no Windows frame. Its title bar shows the Night Shift logo and name on the left;
drag the empty part to move the window, and double-click it to maximize or restore. On the right
are an **Update Now** button (only when a newer version is available; see below), the **Report a bug or request a feature** button
(a bug icon, which starts an issue report in the Assistant; see
[Reporting a problem or asking for a feature](#reporting-a-problem-or-asking-for-a-feature)), the **Show the Assistant** / **Hide the Assistant** button (a speech bubble with a sparkle,
filled in while the Assistant is open; the Assistant's own header shows the same icon), then **Minimize**, **Maximize** (**Restore** when
maximized) and **Close**. Close quits Night Shift, and asks first when steps are running. Below
the title bar is the side menu, a narrow rail with an icon and a small label for each section. At
the top is the round **Project** avatar (the chosen project's icon or initials, or a star for
all projects; hover it for "Project: <name>"). Press it to open a list: **All projects** (with the same star), each
project (a check mark on the current one), then **Manage projects…** or **Add a project…**, which
opens Projects (with the New project form when there are none). Use the arrow keys, **Enter** to pick and **Esc** to close. With a
project chosen, its name also shows after the page title, for example "Work · Acme". Under the
avatar are Home, Projects, Work, Pipelines and Spend; Settings and Help sit at the bottom. The open section
is highlighted. On Work, an amber count shows how many items are waiting for you (with a project
chosen, that project's).
Above Settings, **AI limits** shows each Claude Code or Codex subscription account, and each TypeSafe.ai
account's prepaid credit, as a coloured dot (green under 70% used, amber from 70%, red from 90%, black
when the limit is reached or the credit is used up; grey with no reading yet). It shows
the three most used accounts, then **+N more**; API-key accounts aren't listed, and with none it is
hidden. Hover a dot for the account's **5h** (5-hour) and **wk** (weekly) limits, reset times and
how old the reading is (a TypeSafe account shows the credit left in dollars, **$**); click it to open that account in Settings → AI → Accounts & models, which
shows the full bars.

When every AI account is held by a usage limit or spend cap, a red **AI paused · resumes in …**
notice appears in the title bar, before **Update Now**. It counts down live (`h:mm:ss`, or days and
hours from 24 hours) to the earliest time an account can work again; hover it for that time.
Pressing it opens **Settings → AI → Accounts & models**. It goes away when the time is reached, or at
once when you press **Lift the pause** on an account. It shows only when every account you have is
paused, so an account that is signed out or not paused hides it. When the vendor gave no reset time, the
time is an estimate (30 minutes); if the account is still limited then, it pauses again and the
notice returns.

Night Shift checks for a newer version a few seconds after it starts, then every hour.
When one is available, **Update Now** appears in the title bar before the **Report a bug or
request a feature** button. Pressing it downloads the update if needed (the button shows **Updating… n%**), asks
first when steps are running, then installs and restarts Night Shift. Running steps pick up
again after the restart; an action that may have changed something asks you first (see
[Errors, questions and restarts](#errors-questions-and-restarts)). If the update fails, the
button stays and you can press it again; its tooltip says what went wrong. Nothing downloads or
installs until you choose to, unless you turn on **Update automatically** (Settings → App, off by
default). Only the installed app updates, never a development build.

**Backups before an update.** Before any update installs (**Update Now**, the startup prompt, an
automatic install, or on quit), Night Shift saves a copy of its database, which holds every
project, pipeline, connection and setting, as
`update-backups\night-shift-v<version>-<date>-<time>.db` in its folder
(`%LOCALAPPDATA%\night-shift`). `<version>` is the version you were running. It keeps the 10
newest. Secrets (`secrets.json`) aren't copied. If a backup fails, it is logged and the update
still installs. To go back after a bad update:

1. Quit Night Shift. If you turned on **Update automatically** (Settings → App), a waiting update
   installs on quit, so first turn it off, or restore after it finishes.
2. To go back to an older version, install that version's `Night-Shift-Setup.exe` from the
   project's Releases page. Pick the backup whose file name has the same version.
3. In the Night Shift folder, move `night-shift.db` aside and delete `night-shift.db-wal` and
   `night-shift.db-shm` if they are there.
4. Copy the backup from `update-backups` into the folder and rename it `night-shift.db`.
5. Start Night Shift. Work done since the backup is gone. Secrets and connections' sign-ins stay
   as they are now. Night Shift still offers the newer version with **Update Now**. If you turned
   on **Update automatically**, turn it off in Settings → App to stop it installing again straight away.

If you close Night Shift while an update is waiting and it wasn't installed, the next start
asks **Update Night Shift?**: **Update now** installs it and restarts; **Later** keeps
**Update Now** in the title bar and doesn't ask again about that version (a newer one asks
again). With **Update automatically** on, **Later** doesn't stop the update: it still installs
when nothing is running or when Night Shift quits. When Night Shift started minimized at sign-in,
it asks when you open the window.

**If the engine can't start** (a damaged database, say), Night Shift tries a few times, waiting longer
each time, then says why and offers **Try again**, **Open the logs folder** (`host.log` has the
details) and **Quit**. To put a backup back, see the steps above.

### First run

Until a pipeline has run for the first time, Home shows **Four steps to the first shift**, with a tick on
each one that is done. Until there is an AI provider, there is also, above them,
**AI programs on this computer**, which lists Claude Code and Codex: a green check with the version when
it is installed, or "Not installed" with the install steps and an **Install instructions** link.
Both are optional (an API key alone works), but agent runs on the Anthropic API need Claude Code.
**Check again** looks again, also finding a program you installed since Night Shift started (the
same check as `ns programs --fresh`). The four steps:

1. **Choose an AI provider** → **Set up a provider** (Settings → AI → Accounts & models). Claude Code or Codex
   signed in on this computer (your Claude or ChatGPT subscription), or an API key for Claude Code,
   Codex, the Anthropic API, OpenAI, Google Gemini or TypeSafe.ai.
2. **Connect where work comes from** → **Add a connector** (Settings → Connectors). Each type has a
   guided setup that ends with a real test.
3. **Make your first pipeline** → **Start from a sample or design one** (opens Pipelines →
   **New pipeline**): describe it to the Assistant, start from a sample, start empty, copy a
   pipeline or import a file. Every pipeline belongs
   to a project; with none yet, the first pipeline makes one (by default **My pipelines**).
   The quickest way to see Night Shift work is the **Folder summarizer** sample (`folder-summarizer`):
   it needs only an AI provider and a folder on this computer, and it shows an AI step and an
   Ask me with no other account.
4. **Run it** → **Open Pipelines**: open the pipeline and press **Test item…** to see it work on one
   item, stopping before every action, then press **Start**.

### A safe way to bring a pipeline up

1. Make it from a sample, the designer or a file. It arrives Stopped.
2. Open it, switch to **Edit**, and fix anything listed under its problems (a connection it names
   that doesn't exist yet, a step nothing leads to). **Save**.
3. Press **Test item…**, pick the trigger, type a sample **Title** and **Body**, and **Run it**.
   The item runs on its own and stops before every action. On its Work page, read what each step
   did, and press **Let it go on** when an action is right.
4. If it shows **Not reviewed** (a sample, a copy, an import or an upgrade), press **Mark reviewed** once you have
   been through its steps: until then **Start** is off. Press **Start**. The pipeline now watches its
   triggers and runs real items.
5. For extra care, set **Pause before this step** on a step: real items stop there until you let
   them go on. To switch a step off without deleting it, use **Turn off this step** (see
   [Turning a step off](#turning-a-step-off)).
6. Watch the first items in Work: their path, step runs, AI calls and cost.

## Home

Home (the **Overview** view) is the at-a-glance page.

- **Totals:** "N active", "N need you", "N failed in 24 hours" and "N done in 24 hours". Each opens
  Work filtered to those items.
- **Needs attention:** problems grouped by cause, each with one action:
  - system problems: a provider that needs to **Sign in**, a missing key, a trigger that can't be
    read, a usage limit, an AI provider that isn't answering, a model that disappeared, a budget past its warning level. A trigger's
    problem goes when its next check works, or when you remove the trigger or its pipeline;
  - work: failed items this week (**Show failed**), approvals waiting (**Review**) and questions
    for you (**Answer**).
- **Active pipelines:** the pipelines with work in flight (at least one item running or waiting on you), in name order (A to Z, case ignored). A pipeline's row appears when an item starts and goes when its last item finishes; idle and stopped pipelines with nothing in flight are listed on Pipelines only. Under the table, "N more not active" with **All pipelines** opens the full list, and "K with problems to fix" says when some of those hidden pipelines can't start. With pipelines but nothing in flight, Home says "Nothing in flight right now" with **All pipelines**. While all projects are shown, the rows are grouped by project: a shaded heading with the project's icon (or initials) and name, larger than the pipeline names, and how many of its pipelines are listed, projects A to Z, and pipelines in no project last under **No project**. Each row has a dot (green running, amber paused, red stopped), its name with
  its description under it (cut short with … where the column ends; hover for all of it) and "N problems to fix" when it
  has any, its **Start**/**Stop** and **Pause**/**Resume** buttons (Pause is disabled while stopped), a strip of the last hour
  (a tick when a run starts, a dot when one ends, red when it failed) that pulses as they happen,
  **In flight**, **Needs you**, **Today** (today's runs; a count of 0 in these three shows grayed out, so pipelines with activity stand out), **Avg cost** (average AI cost of a
  finished item) and **Avg run time** (how long a finished item's steps ran, added up, on average;
  time waiting on you or on a timer doesn't count). Both averages cover its latest 200 finished
  items. An arrow after each average compares the current version with the previous one (the
  newest earlier version with finished items; test items are left out): ▼ green when it got
  cheaper or faster, ▲ red when it got dearer or slower. Hover it for both versions' averages and
  item counts. There is no arrow on a first version, before the current version has finished an
  item, or when the change is under 1%. Click a row to open its canvas.
- **Running now:** the steps running at this moment, with their time and cost so far.
- **Spend line:** today's cost (against a day budget, if any), AI calls and tokens. Opens Spend.

With a project chosen in the side menu, Home shows "Showing <project>" with **Show all projects**,
and covers only that project's pipelines.

## Work

Work is one screen: the list on the left and the selected item on the right. **Needs you** is this
screen opened on its filter. Opened from the side menu (or `/work`, or a notification), Work starts
on **Needs you** when something in view is waiting for you, and on **All** when nothing is. A link
that asks for a filter or an item (from Home, the Assistant or a pipeline) opens on that instead.

### Finding work

- Filter chips: **All**, **Active**, **Needs you**, **Running** (a step is running for it now),
  **Waiting** (active, but queued, held, paused or waiting a while), **Failed**, **Done**,
  **Cancelled**. **Failed**, **Done** and **Cancelled** find those items however old they are.
- The list loads the newest 25 items, and 25 more each time you scroll near its end, until
  there are no older ones. Items still active or waiting on you are always listed, however old.
  When a filter hides everything loaded so far, **Look further back** loads older items. **All** has
  no count, because the list doesn't know how many items there are in total. **Failed**, **Done** and
  **Cancelled** show a count only while chosen, with a plus ("25+") when there are more to load. With
  a project chosen, only its pipelines' items are loaded.
- Opened from Home's failed or done total, the list is limited to the last day: **Last 24 hours ✕**
  beside the search lifts that.
- The search box matches title, id, reference, kind and step in the rows the page has loaded. Type `ref:1234` to find work by its reference instead: it matches exactly (`1234`
  or `#1234` finds issue or PR 1234, `ref:v1.2.3` a release tag, `ref:owner/repo#1234` the full
  reference), never a Night Shift id, and it searches all history, including items that link to
  that reference. The **Pipeline** dropdown narrows further.
- **Group by ref** puts each source reference's items together under a heading row, such as one
  GitHub issue's items across several pipelines: oldest item first in a group, groups in the
  order of their newest item. The heading shows the reference and how many items it has, and,
  under **Run time** and **Cost**, those items' run time and cost added up. The run time keeps
  counting while one of them runs, and hovering the cost shows how many AI calls it covers. The
  totals cover the items shown, so filters and items not loaded yet leave some out. Search
  `ref:1234` to load and total all of an issue's work. Items without a reference stay where they
  are. It's remembered on this PC. `ns work list --group-ref` groups the same way, without the
  totals.
- Columns: **#**, **Ref** (the number people know it by in its source: the GitHub issue or pull
  request number, the release tag, the Azure DevOps work item `#N` or pull request `!N`, the
  Freshdesk ticket number; it links to the source, and is empty for scheduled, Slack, folder and
  test items), **Title**, **Pipeline**, **Stage**, **Step** (the step it is at, or the last one
  it ran), **Age** (time in its current state), **Run time** (how long its steps have run, added
  up; it keeps counting while a step runs, and time waiting on you or on a timer doesn't count) and
  **Cost** (what its AI calls have cost so far). When the list is narrow, as it is beside an open
  item, it leaves out the columns that don't fit; **Stage** always shows.
- Keys: Up and Down move, Home and End jump, Enter or Space opens.

### An item's page

Under the item's title, **Same ref** lists the other items with the same source reference (for
example the same GitHub issue in other pipelines), oldest first, with their stage. Click one to
open it.

The header shows its id, its reference in the source (a link to it, like `#204`), where it came
from and its title. A dim line under it names its pipeline
and project, the time it has been in its stage ("6m so far", or "waiting on you") and where each
live branch is ("at implement (running)"). Click the pipeline's name to open that pipeline on
**Pipelines**, in Live view (as it is now, even if the item started on an older version). If the
pipeline has been deleted, its name is plain text.

A summary card holds four numbers: **Stage** (with "since" the time it entered it), **Cost** (what
all its AI calls have cost, with the number of AI calls under it; hover for the part that is
API-equivalent and calls with unknown cost), **Run time** (how long its steps have run, added up,
the same as the Work list's **Run time**: it keeps counting while a step runs, and time waiting on
you or on a timer doesn't count; the time since it was created is under it as "over 2d") and, only
while it is retrying, **Attempt** (with "next try in …").

Under the card, a bar shows where the run time went: one segment per step, in the order the steps
first ran, as wide as the time it took, coloured by how its last run ended (green done, red failed,
amber waiting, pulsing blue running). Names under it mark steps that ran more than once ("implement
×4"), failed or are running. Hover a segment for its runs, time and cost. When it is held,
a box says why (pipeline stopped, everything paused, project paused, or waiting its turn under its
pipeline's **Most items at once**). A branch paused before a step
shows **Let it go on**.

**Actions:**

- **Research:** on every item (highlighted when it has Failed; on an item that waits for you, its
  answer is the highlighted button). Opens the Assistant in a
  new conversation and runs `/research` for this item: one AI call that looks into the item and the
  problems it ran into and says what to do (see [The Assistant](#the-assistant)). The conversation
  starts with a summary of the item that links to it and to its source.
- **Retry:** runs a failed item's stopped branches again with the version it started with, or a step now instead of waiting for the next retry.
- **Retry from…:** on a failed, Needs you or running item. Carries it on **as the same item** from a
  step you pick, so the work it already did isn't done (or paid for) again. In the dialog, **Start at**
  lists the steps: the one where it stopped is preselected ("where it stopped"), and steps it ran
  before say "ran before". **Pipeline version** is **As it is now** (the default, so a fix you made
  to the pipeline applies) or **The version it started with**; it is hidden when they are the same.
  **Note for the step** is optional and is sent to an AI Work step when it resumes its session. The
  dialog also shows problems: errors in the current pipeline (they stop it), a step the current
  pipeline no longer has (its session and worktree won't be picked up), a worktree that is gone and
  was never pushed (the work in it is lost), and actions that already ran and may write again. It is
  refused while a step of the item is running, and for an item still waiting for **Take it**. It
  keeps its worktree, sessions, fields and links. Steps from the start step on run again, so an
  action that writes (a comment, a pull request) may write again. A done or cancelled item can't
  be retried from a step: use **Run again**. It is also refused while you have its session open or
  a chat reply is still coming.
- **Start now:** runs its next step now, even while its pipeline is stopped or already working on
  its **Most items at once**. The global pause, a
  paused project, a focus (`ns run --only`) and the machine's limit still hold it. In a paused
  pipeline the item runs anyway, since a paused pipeline lets its items finish.
- **Cancel…:** stops every branch, ends the item and undoes what its steps wrote: closes the
  issue or pull request it opened, deletes the branch it pushed and the comments and replies it
  posted, takes off the labels and assignees it added (not ones that were already there), restores
  files it changed. The dialog lists what will be undone and what can't be (a merged pull request, a
  sent email, a label it removed, any other write its tool can't reverse) so you can check those
  yourself; the item's timeline lists them too, as **Not undone**. When it opened an issue or pull
  request that another pipeline of the project took in (an issue split into parts, say), cancelling
  it also cancels those items, each with its own undo, so it goes on down the chain: the issue is
  closed first, then its items are cancelled, and the cancel waits for their undo. Items that are
  already done are kept (a merged pull request stays merged). The dialog lists both, under **These
  items came from what it made, and are cancelled with it** and **These items came from what it made
  but are done, so they're kept**. For 15 minutes after the cancel, a trigger that still finds such an
  issue (its search ran just before the issue was closed) doesn't take it in; one you reopen later on
  purpose is taken as usual. Then, if its pipeline has a **When cancelled** path (see
  [Sub-pipelines](#sub-pipelines)), its actions run, one after another: taking a lock label off the
  issue, say, or unassigning you. What they do isn't undone. If Night Shift stops in the middle of a
  cancel, the rest of it (the undo, the When cancelled steps, being picked up again) carries on at the
  next start. A When cancelled step that was running then isn't repeated, because it may have happened:
  the timeline says so.

  The dialog's title is **Cancel #**_id_**?**, with the source (the issue's type and number, such as
  **Feature #331**), the item's title and its pipeline under it. It asks one question, **Should
  Night Shift pick it up again later?**:
  - **Yes, it can be picked up again** (the default): once the undo and When cancelled are
    through, its pipeline takes the source in again at its trigger's next check, if it still
    matches, as a new item run by the pipeline as it is now. Night Shift notes on the timeline that
    it can be taken in again. This works while the pipeline is paused too: it's taken in once you
    Resume.
  - **No, never run it again here:** its pipeline leaves that source alone from now on, even if it
    still matches, or leaves the search and comes back. Other pipelines can still take it: each
    pipeline keeps its own record of what it has taken in.

  Under the question, **What cancelling does** lists the steps in order: stopping the running
  step, what will be undone, the items cancelled with it, and the When cancelled actions. Below
  that are **Check these yourself** (what can't be reversed automatically) and the kept items.
  **Keep running** (**Leave it as it is** on a failed item) closes the dialog and changes nothing;
  **Cancel #**_id_ cancels it. Typing
  `/cancel <work id>` in the Assistant (or just `/cancel` with the item open) shows the same
  question and plan in a card, with **Keep running** and **Cancel #**_id_; Esc keeps it, and
  Ctrl+Enter doesn't cancel, so you click. `ns work cancel 42 --retry` or `--never` answers the
  question from the command line; with neither, it isn't taken in again while its source is
  unchanged, and `--again` runs it again at once (see **Run again**). When the item pushed commits to a **shared branch** that
  another item made (see [Shared branches](#shared-branches)), those commits are kept: the dialog
  shows them folded away, with a **Revert them** box. Ticked, Night Shift pushes a revert commit for each
  of them (newest first, never forcing); merge commits are left alone, and a revert that conflicts
  with later commits is noted on the timeline for you to do by hand. `ns work cancel 42 --revert`
  does the same. An item whose pipeline was deleted can still be cancelled and undone: a deleted
  pipeline's versions are kept, and the last one says which project it belonged to, so items other
  pipelines took in from what it made are cancelled with it as usual. The dialog and the `/cancel`
  card say its pipeline has been deleted instead of asking **Should Night Shift pick it up again
  later?** (nothing can pick it up), and `ns work cancel --again` is refused. If the version it ran on is no longer kept at all, the timeline
  names the steps whose own undo couldn't run, for you to check by hand.
- **Run again:** (refused while the pipeline, Night Shift or its project is paused) on a done, cancelled or failed item. Starts it over as a new item from the same source
  (title, body, data; fields taken afresh by its trigger), run by the pipeline **as it is now**, not
  the version the old run was pinned to, so a step you have fixed since takes effect. The old item
  is kept, and a link to the new one shows once it's made; both items' timelines name the other, and later changes at the source go to the new one.
  If its trigger has **On a rerun, hide what the last run posted**, the old item's comments on the
  issue are hidden first.
  **Retry**, by contrast, carries on the same run with the pipeline version it started with, and
  **Retry from…** carries on the same item (keeping its worktree and sessions) from a step you pick.
- **Undo again:** on a cancelled item whose undo steps failed. Not while its undo is still running.

**Tabs:**

- **Asks you** (while an Ask me waits; with links and option buttons) and **Approval** or **Question** (while another need is
  open). See [Needs you](#needs-you).
- **Steps:** every step run, oldest first, one line each: a ball coloured by how it ended, the step
  name (with "· 2" for a second attempt), a pill with its output or status, then **Took**, **Cost**,
  and the running totals **Σ Cost** and **Σ Time** up to and including that run. Runs of the same
  step back to back fold into one row ("implement ×3") that opens to its runs, each shown as
  "attempt N" with its start time; a step that comes round again later gets its own row. A failed
  run shows its error under it. **Outside steps** lists AI calls made outside any step (such as an
  Ask me chat), so the columns add up to the **Cost** in the header. Open a run for a row of pills
  (status, kind, attempt, AI calls, when it ran) and everything about it: **What went in** (the
  fields it read, its settings and prompt), **What came out** (the output it took and the fields it
  wrote), each AI call's full **Request** and **Response**, and each tool call. **Σ Time** is
  hidden when the panel is very narrow.
- **Timeline:** every event and the live run while one runs.
- **AI calls:** every call made for the item with provider, model, tokens, cost and why that model
  was chosen, the total cost, and the transcripts of its agent runs (**Full transcript** shows every
  line).
- **Links:** where it came from, what Night Shift made for it (pull requests, issues, comments,
  files), the **Writes kept for undo**, the **Writes Cancel can't undo** (a label it removed, a pull
  request it merged), its folder and its AI sessions.
- **Raw:** the whole record.

Full step logs are kept for the days set in Settings → App; after that a step run shows that its
log was removed. Cost, timing and the path are kept forever.

### Needs you

Everything waiting for you, across pipelines:

- **Ask me:** the question, any checklist, and one button per choice (the step's outputs), with an
  optional **Note with your answer** (it reaches later steps as `{{feedback}}`). Web links in the
  question text, checklist and proposed actions are links that open in your browser, and file
  paths are links too (a relative path is looked up in the item's folder). A path to a document
  (html, htm, md, markdown, txt, log, pdf, json, csv, tsv, xml, yaml, yml, diff, patch, svg, or an
  image) opens with your default app, so an `.html` file opens in your browser, and a **Folder**
  button after it shows the file in File Explorer. A folder opens in File Explorer. Any other file
  (programs, scripts, shortcuts and so on) is only shown in File Explorer, never opened or run.
  A link to an image (png, jpg, gif, webp, bmp, ico, or a GitHub attachment) also has a **View**
  button that shows the image in a pop-up, with **Open** and **Show in folder** for a file, or
  **Open in browser** for a link. An image on this computer or your own network isn't loaded from a
  link; use **Open in browser** for it. Close the pop-up with Esc or ✕. A step that asks multiple-choice
  questions shows each as option buttons, plus **Other…** for your own answer; when the step
  says to, it goes on by itself once every question is answered, after a 5 second countdown you
  can stop with **Wait** (it pauses while you type, and starts over while the card isn't in view). The output buttons stay, for going on early
  or choosing another way. When the Ask me
  follows an AI Work agent run it also has:
  - **Launch preview** / **Stop preview:** runs the step's preview command (for example a dev
    server) in the work's folder.
  - **Open folder.**
  - **Open in Claude Code** (or **Open in Codex**, for a session Codex ran): continues the AI
    work session in a window of its own. The item is held by you until you close that window.
  - **Chat with the AI work session:** sends a message into that session (it already knows
    the work); the reply streams on the card. You can't answer while a reply is still coming.
  When the question was also asked on the GitHub issue, the card links to it there. Your answer and
  its note are then posted on the issue too, where anyone who can see the issue can read them. If a
  comment there answers it first, it leaves Needs you, and the item's timeline says who answered.
- **A step failed:** the error, with **Retry** or **Stop branch**.
- **Pick the way on:** an AI Decide step that couldn't decide. Pick the output yourself, or Stop branch.
- **It came back:** a schedule trigger found a key again after its item ended (when its repeat
  setting asks you). Run it again or skip it.
- **From someone who can't write to the repo:** a GitHub trigger set to **Ask me first** took an
  issue or pull request by someone without write access to its repo. The question says who opened it
  and which repo. **Take it** lets the item run, and counts as your OK of its text; **Skip** ends it.
  Answering any Ask me for such an item also counts as your OK. See
  [Public repos and who can write](#public-repos-and-who-can-write).
- **A step asks:** a module function's question. Answer it, or reject it with a note.
- **Approval:** a module function proposing writes. Each proposed action is listed (connector,
  tool, input). **Approve** runs each once and the step goes on; reject sends your note back.
  Several approvals from the same step with the same tools can be ticked (**Select all**, **Select
  none**) and approved together (**Approve selected**). One that arrives while you're looking isn't
  ticked for you: "N new, not selected" says so.

## Pipelines

The Pipelines section lists every pipeline in name order (the same rows as Home's **Active pipelines**, but every pipeline, active or not: a state dot, the name, the description from its info panel, **Avg cost** and **Avg run time** with their trend arrows, and **Start**/**Stop** and **Pause**/**Resume**), with a **New pipeline** button
at the top right of the list. Click a pipeline to open its canvas. While all projects are shown, the list is grouped by project: each project has a shaded heading with its icon (or its initials when it has none) and its name, larger than the pipeline names below, and its number of pipelines. Projects are listed A to Z, and pipelines in no project come last under **No project**. With one project chosen in the side menu, or with no projects, the list isn't grouped.

**Pause all listed** and **Stop all listed**, above the list, pause or stop every pipeline the
list shows: with one project chosen in the side menu, only that project's pipelines; with all
projects shown, all of them. **Pause all listed** pauses each running pipeline that isn't paused
yet, as its row's **Pause** does (stopped ones are skipped). **Stop all listed** asks first, then
stops each running pipeline, as its row's **Stop** does. A button is greyed out when nothing listed
would change. There is no Start all or Resume all: use each row's **Start** or **Resume**. Home
doesn't have these buttons.

### Making a pipeline

**New pipeline** opens a full-width wizard, **Pipelines › New pipeline**, with its steps across
the top. Nothing is made until the last button, so **Cancel**, Esc or **← Back** loses nothing; Enter does
what the main button does. The **← Back**, **Cancel** and **Next** buttons stay at the bottom of the
window while the step scrolls. Every guided setup (the connector guides and the Slack guide too)
has the same **Cancel** button at the bottom, beside **← Back**; it closes the guide, and anything
already saved stays. Errors show in the wizard, which stays open. If you close it part way (or leave it
to set up a connection), your answers are kept until you quit the app: the next **New pipeline** offers
**Continue where I left off** and **Start over**.

1. **Project** asks **Which project is it for?** and shows each project by its icon (or initials)
   and name. The project you are looking at is picked to start with. **A new project** asks for
   its name, and is made along with the pipeline; with no projects yet that is the only choice
   (**My pipelines** to start with). Its repos, folders and limits are set later in Projects →
   Settings.
2. **Start** asks **How do you want to start?** and shows the starting points as tiles, each with a
   large picture of what it does (below).
3. The rest depends on the tile. **Start from a sample** goes on to **Choose**, **Set up** and
   **Review**; **Start empty**, **Copy a pipeline** and **Import a file** go on to **Details** and
   **Review**; **Describe it to the Assistant** has **Details** only. Beside Details and Review a
   **Preview** draws what will be made: it shrinks to fit, hides labels when it is too small to
   read, and has **Expand** / **Shrink** and **Hide** / **Show** buttons. A drawing bigger than
   its box can be dragged with the mouse (or moved with the arrow keys) to see the rest, and
   hovering over a trigger or step shows its description (and over its note icon, its
   [customization note](#the-canvas)). A file that is still being typed is drawn
   as far as it goes, with what was left out. If the check behind the preview fails, the reason shows
   with **Try again**.
4. **Review** starts with **Review every step before you start it**: once started, a pipeline acts
   for you in the places you connected, so open it and go through every step (what it watches for,
   what the AI is told to do, and what it changes or sends). It arrives **stopped**. Then it lists
   what will be made. The main button is **Create pipeline** (**Import, stopped** for a file;
   **Create N pipelines, stopped** for samples). If the app is showing another project, it switches
   to the one the new pipeline went in.

**Not reviewed.** A pipeline added from a sample or copied shows a **Not reviewed** badge on its row
in Pipelines and Home and in its canvas's top bar, until you press **Mark reviewed** beside the badge
on the canvas (save your changes first). Saving changes doesn't clear it; only **Mark reviewed** does.
A pipeline that is Not reviewed can't be started: **Start** stays off (its tooltip says why) until you
press **Mark reviewed** (or run `ns pipeline mark-reviewed <id>`), and `ns pipeline start` refuses it
too. Saving a Not reviewed pipeline never turns it on, and a paused one can't be resumed until it is
reviewed. An upgrade pauses a running pipeline until you press **Mark reviewed**, which resumes it
(see **Upgrade** below). Pipelines made empty, imported or designed with the
Assistant don't get it.

**Update available.** A pipeline added from a sample remembers which sample it came from, that
sample's version and the answers you gave in setup. When a newer version of the sample ships with
Night Shift, its row shows **Update available** (see [Sample updates](#sample-updates)).

The starting points:

- **Start from a sample** ("Ready-made pipelines for common jobs. Pick one or several."):
  ready-made pipelines, added Stopped. You can add several at once: put them in the cart, set them
  up together, and create them in one go.

  **Choose** has a list down the left with a **Search samples** box, by team (**Everyone**,
  **Support**, **Operations**, **Software Development**, then **Advanced** with **Ask the bot**).
  Samples that work together are shown as a **group** (marked **Group**) with its samples under
  it: **SDLC: issue to merged PR** holds the SDLC set. With the keyboard, Up and Down move in the
  list, Home and End jump, Enter or Space picks, and Tab leaves it. Click one to see its page on the right:
  - a sample's page has what it does, a **Needs:** line of chips (**An AI provider**, **A Slack
    connection**, **A folder**, **A repo with its local checkout** and so on; ✓ when you have it,
    ○ when you don't), **What it does, step by step** and **Requirements**. **Add to cart** puts
    it in the cart; then it shows **✓ In cart** and **Remove**;
  - **What it does, step by step** is the pipeline drawn, open straight away and never below 60%
    size. Drag it with the mouse (or the arrow keys) to see the part that is cut off, and hover
    over any trigger or step to read what it does, in detail. **Expand** / **Shrink** and **Hide** /
    **Show** work as in Preview;
  - **Requirements** lists what to gather before you add it, each with what it is for:
    **Connections** (each connection it uses, and **An AI provider** with the names of its AI
    steps), **Where it works** (the repo, with the access its connection's account needs on it,
    the local checkout, folders and channels), **Labels on the repo** and **Issue types** (each
    one the pipeline uses, with what it is for; **More ▾ → Setup…** on the pipeline's canvas checks them
    after it is made and can create the missing labels), and **Settings with a default** (such
    as **Label that starts it**, which starts as the sample has it). A sample with nothing to
    gather says "Nothing: it can be added as it is.";
  - a group's page is a guide: how its samples work together, what to add first, and each sample
    with its own **Add to cart**. A group isn't added as a whole; add the ones you want;
  - **Documentation** opens the full documentation in a window, on the page of a group or sample
    that has it. The SDLC set has it now (from its group's page or any of its seven samples), with a
    drawing of the whole process: what each pipeline does, which labels it adds and removes, and when
    each label is on the issue. The labels table shows each label in its color. The same documentation is on the website's **Samples** page, and on
    the canvas of a pipeline made from the sample (see [Documentation](#documentation)).

  The list marks what's in the cart (**✓ In cart**) and what needs setting up first (**Needs
  setting up**), and the bottom bar says how many are in the cart. **Next: set up N pipelines**.

  **Set up** asks the cart's questions, a page at a time, with the pages along the top. Each
  question is asked **once**: when two samples ask the same thing (the same kind of answer with
  the same wording, such as the GitHub connection and Repo of the SDLC set), one answer fills both,
  and the field says **Used by both** / **Used by all N** / which ones. Samples that ask the same
  questions share a page; a sample whose questions were all answered earlier gets no page of its
  own ("Also uses your earlier answers"). **Answer differently for one of them** splits a page's
  answers so each sample gets its own (**Use the same answers for all of them** joins them again).
  Settings that have a default, such as **Label that starts it** or a schedule, aren't asked: each
  pipeline starts as the sample has it; change it on the pipeline before you start it. The fields:
  - a connection: a list of your connections of that type, preselected when there is only one, or
    when the project has only one repo and it is on that connection. With none it says "No Slack
    connection yet." and offers **Set one up in Settings → Connectors**, which closes the wizard
    (nothing was made) and opens Connectors;
  - a channel: type a name like `#support` (or a channel id); the connection's channels are
    suggested. A Slack bot must be a member of the channel; a Discord bot must be able to read it, or for a channel it posts in, to send messages there;
  - a repo: `owner/name` (Azure DevOps: `project/repo`), filled in when the project has only one
    repo on that connection. Otherwise it is suggested from the project's repos, or, when the project
    has no boundary, from what the connection's account can reach. A sample that asks for two repos
    (**Ask the bot**) gets only the first filled in;
  - a local checkout: where the repo is checked out on this computer, filled in when Night Shift
    knows it. It must be a git checkout; the pipeline works in worktrees made from it;
  - a folder: the full path of an existing folder, e.g. `C:\Users\you\Documents\Inbox`;
  - other text.

  You can change or clear anything that was filled in, and it stays as you leave it. If you go back
  and choose another project, what was filled in is worked out again for that project; what you typed
  stays.

  A wrong answer is shown on its field ("That folder doesn't exist."). **Next** waits until every
  question on the page is answered and none is wrong. Each pipeline is checked against the project
  as you answer ("✓ Checked against My pipelines: nothing to fix", or how many problems there are);
  the **Preview** beside it draws the pipeline with your answers (a tab for each when a page sets
  up several; drag it, or use the arrow keys, to see the rest, and hover over a step for its
  description) and lists its problems. Problems don't stop you, because the pipelines arrive Stopped.

  **Review** has the warning above and a table: each pipeline with your answers under its name,
  its **Steps to review** (with how many are AI and Ask me steps), and **What it can change**: its
  actions by name, "Changes code on a branch of its own" when an AI agent works in a git worktree,
  and ", after you say yes" when an Ask me comes right before every action. When adding a sample
  changes the project, a line under its name says how: "Adds org/app to My pipelines (Open PR), with its checkout …",
  or "Gives My pipelines a boundary: what its pipelines use now, plus org/app". A project with a
  boundary (Projects → Settings) gets the sample's repo and connections added, with access raised
  to what the sample needs and never lowered. A project without one is left alone, except when the
  sample asks for a local checkout (**Issue to PR**, **Ask the bot**, and the SDLC set except SDLC
  Reset, SDLC Close split issues and SDLC 5 Release announcements): that needs the repo and its checkout in the project, so the project gets a boundary, filled in with what its pipelines use
  now. **Create N pipelines, stopped** adds them one after another, each marked **Not reviewed**,
  and opens the first on its canvas. If one fails, those already made stay made (listed as
  **Already made**) and leave the cart, so pressing it again adds the rest. Each pipeline is named
  after its sample. Adding the same sample again gives the second copy its own id (`stuck-prs-2`)
  and its own connections, so a second **Folder summarizer** watches its own folder.

  Every sample except Folder organizer, Status chatbot and the SDLC set puts an **Ask me** before each action that
  writes outside Night Shift (a reply, a post, a ticket, a file, a push), on every path. Folder
  organizer moves clear matches automatically within its chosen folder and asks when the AI is
  uncertain. Status chatbot only reads Night Shift's own work, and replies to whoever asked. The SDLC set works on its own, from a new issue to a merged pull request; you hold it
  with labels instead, and SDLC 5 Release announcements posts once you publish a release (see below).
  The samples:
  - `folder-summarizer` (**Folder summarizer**, Everyone): asks for **Folder to watch** and makes a
    Folder connection for it. Each file in the folder gets a five-point summary by an AI Work step; an
    Ask me shows it ("Save this summary next to …?"), and only on **save** is it written next to the
    file as its name plus `.summary.md`. Needs only an AI provider. At Start it takes in every file
    already in the folder, so use an empty or small folder.
  - `folder-organizer` (**Folder organizer**, Everyone): asks for **Folder to organize**. Files at the
    top of that folder go through a Decide step (an **AI Decision Maker**) and clear matches move automatically into Documents, Spreadsheets, or
    Notes. An uncertain file opens an Ask me with those destinations or **leave**. It needs an AI provider, never
    overwrites an existing file, and its trigger only watches the folder's top level. Start with a
    small folder so you can review the first run.
  - `support-reply-drafts` (**Support reply drafts**, Support): asks for a **Freshdesk connection**
    and **Which tickets** (a Freshdesk search, default `status:2`, the open tickets; Freshdesk turns
    support email into tickets). An AI Work step drafts a reply, reading the ticket's earlier
    conversation if it helps. An Ask me offers **send** (a public reply to the customer),
    **note** (a private note on the ticket) or **drop**.
  - `status-chatbot` (**Status chatbot**, Everyone): asks for a **Discord bot connection** (a Discord
    connection with a `botToken`) and the **Discord channel to answer in**, picked from a list or typed. Each
    message there that @mentions the bot, such as `@NightShift what are you working on?`, gets a reply
    about what this project's pipelines have done, are doing or have queued. A Decide step sends
    anything that isn't about that work to a fixed "I can only answer questions about…" reply. For
    the rest, **Look up Night Shift's work** gathers the facts and an AI Work step with no tools or
    connections answers from them alone, on your **Quick answers** model. The message carries 👀 from when it's picked up until the reply is
    posted. It can't start, change or cancel anything. Replies aren't
    held for your OK, so everyone who can read the channel sees titles and links from the project. To
    use Slack too, or instead, add a Slack trigger with **When the bot is mentioned** on and draw its line to
    the first step. Its **Documentation** has the setup, step by step.
  - `request-routing` (**Request routing**, Operations): asks for a **Slack connection**, the
    **Channel requests come in on**, and a channel each for **billing**, **technical** and **sales**.
    An AI Work step sums the request up in a sentence and a Decide step (an **AI Decision Maker**)
    sorts it. An Ask me shows the sentence and the suggested team: **send**, **another team** or
    **drop**. **another team**, or a request that fits none, asks you which one. Then it is posted to
    that channel and the requester is told "Passed to the … team."
  - `weekly-digest` (**Weekly digest**, Operations): asks for a **Slack connection**, the
    **Channel to sum up** and the **Channel to post the digest in**. Every Friday at 16:00 (change the
    time on the **Weekly digest** trigger) an AI Work step, allowed to read Slack, writes a digest of the
    last 7 days; an Ask me shows it; **post** sends it. The bot must be a member of both channels.
  - `issue-to-pr` (**Issue to PR**, Software Development): asks for a **GitHub connection**, a **Repo**, its
    **Local checkout** and **Label that starts it** (default `ready`). Open issues with the label are
    built by an AI Work agent in a git worktree; an Ask me ("Check it") lets you approve, ask for
    changes or drop it; only after **approved** is the branch pushed (`git-push`), the pull request
    opened and the issue told. GitHub only, because the trigger is a GitHub search.
  - `stuck-prs` (**Stuck pull requests**, Software Development): asks for a **code connection** (GitHub or
    Azure DevOps) and a **Repo**. Every weekday at 9:00, open pull requests with merge conflicts come
    to you one at a time: nudge the author, close it, or leave it.
  - The SDLC set (Software Development): seven samples that work together to take a GitHub issue
    from triage to a merged pull request on their own, asking you only when they're stuck or need a
    decision (in Needs you and on the issue), and to announce each release. Add all seven to one project, each with the
    same **GitHub connection** and **Repo** (and **Local checkout**, where asked). They hand an issue on
    through its labels, and share one branch and one pull request per issue, `sdlc/issue-<n>` (and one more
    of each in any other repo of the project the change needs: see
    [Work that changes several repos](#work-that-changes-several-repos)). Their
    prompts and tool inputs use the item's own repo (`{{data.repo}}`), so only the trigger's search
    names it. The AI steps use **Auto (the app chooses)**; pick a model on a step to change that. The
    build and fix steps run the project's own build, type checks and tests (as its CLAUDE.md,
    AGENTS.md, CONTRIBUTING.md or README.md says), but their allowed tools are git and `npm ci`,
    `npm install`, `npm view`, `npm test` and `npm run`: for a project that isn't built with npm, add its
    commands to the step's tools. `npm install` lets the agent add a package the change needs, and a
    package's install scripts can run on this computer; to rule that out, remove `Bash(npm install:*)` from
    **Tools it may use** on **Build it**, **Resolve conflicts** and **Fix the checks**. Labels:
    `sdlc:running` is the lock while one works on an issue; `sdlc:needs-you` means one is
    waiting for you, and keeps the others off the issue. They add it when a step fails after its
    retries, they run out of tries, they find no pull request, or a spec or build waits on your
    decision. Each time, the item stays in **Needs you** with the question, which is also a comment on the issue:
    answer in either place (see [Ask me: asking you](#ask-me-asking-you)) and the label comes off by
    itself. Removing the label by hand doesn't answer the question. After a failure,
    **try again** starts over and **leave it** ends the run and keeps the label. After a failure in
    SDLC 1, 2 or 3, **try again** ends the item, and the trigger takes the issue again as a new item
    once two of its checks in a row didn't find it (if it hasn't after 15 minutes, press **Run again**); `review:intent`, `review:spec`, `review:design` and `review:code` hold an issue
    after that stage for a person; `sdlc:reset` starts it over. Each arrives Stopped, like every sample.
    - `sdlc-intent` (**SDLC 1 Intent (triage)**): asks for **Label that starts it** too (default
      `needs-triage`). An AI reads the issue and the checkout (read only), writes its intent (summary,
      type, problem, affected areas, acceptance hints, open questions), posts it as a comment, sets
      the issue type to Bug or Feature, and swaps the starting label for `stage:intent-ready`. An issue
      that holds several independent changes (a checklist of unrelated follow-ups, or items its author
      asks to have split out) is split instead, without asking: **Open the parts** opens each part as
      a new issue (`create_issues`) with its own intent at the end of its body, already at
      `stage:intent-ready`; they become sub-issues of the original, which gets a comment saying why,
      the `sdlc:split` label, and loses the starting label.
    - `sdlc-spec` (**SDLC 2 Spec and plan**): asks for **Assign to** too (default `@me`, the GitHub
      connection's own account; with a GitHub App connection, give your own login; use the same in
      SDLC 3 and SDLC Reset). Issues at `stage:intent-ready` that no one, or only that login, is
      assigned to (`(no:assignee OR assignee:<login>)` in its search). **Still blocked?** ends the item
      at once if the issue has an open blocker; it runs again once every blocker is closed (see
      [Blocked items](#blocked-items)). Otherwise it assigns the issue to that
      login (**Assign to you**), which stays assigned until SDLC 3 has built it; closing, blocking or splitting the issue, or **leave it** after a failure, unassigns it, and
      cancelling the item unassigns it with the rest of the undo. Its **When cancelled** path also
      removes `sdlc:running` and `sdlc:needs-you` and unassigns that login. An AI decides to spec
      it, close it (no change needed: it says why and closes it), ask you (not sure: an Ask me, **close
      it** or **spec it**), wait (blocked: **Link blockers** links the blocking issues and marks it blocked in the same way; if they are all
      closed already, it writes the spec), or split it (as SDLC 1 does,
      but its parts get the starting label and go through SDLC 1, since a pipeline never takes in what
      it made itself; it asks for **Label that starts it** too, for this). A spec is written under
      `docs/specs/<n>/` (intent, spec, plan, and design for UI changes) on `sdlc/issue-<n>`, pushed and
      opened as a draft pull request labelled `sdlc`; the issue moves to `stage:spec-ready`. Comment
      on the spec in the pull request, and set the issue back to `stage:intent-ready` to rewrite it.
      When you have to decide something first (pick an option or a mockup), it pushes the spec with
      the choices in it, adds `sdlc:needs-you` and asks you, then rewrites the spec with your answer
      before it goes on.
    - `sdlc-build` (**SDLC 3 Build**): issues at `stage:spec-ready`. An AI agent builds it on the
      same branch following `plan.md`, with tests; another writes a decision record in
      `docs/decisions/` and removes the spec. It pushes, comments the build summary, marks the pull
      request ready, moves the issue to `stage:built` and turns on auto-merge, unless the issue has
      `review:code` (then it says it waits for a review), and unassigns the **Assign to** login
      (as does **leave it** after a failure or when it finds no pull request, and its **When cancelled**
      path, which also removes `sdlc:running` and `sdlc:needs-you`). If the change needs other repos of the project, it
      opens a pull request in each and leaves auto-merge off, so SDLC 4 merges them in order. The build agent reads the issue's and pull
      request's comments for your answers; if the spec still waits on a decision of yours, it builds
      only what doesn't depend on it (such as mockups), pushes that to the draft pull request, adds
      `sdlc:needs-you` and asks you: nothing is marked ready, built or merged until you answer, and the
      same item then carries on with your answer. If it can't finish without a command it
      isn't allowed to run, it asks the same way and names the entry to add. An answer can't give the agent
      more tools, and the waiting item keeps the version it started on: add the entry to **Build it**'s
      **Tools it may use** and save, then on the item use **Retry from…** **Build it** with **As it is now**,
      and remove `sdlc:needs-you` from the issue.
    - `sdlc-mergeable` (**SDLC 4 Keep PRs mergeable**): issues at `stage:built`. It finds the
      issue's pull request (from `sdlc/issue-<n>`) and watches it until it merges or closes: brings it up to date, has an AI resolve conflicts and fix failing
      checks (three tries each, then it asks you; **try again** gives it three more), re-runs a flaky check once
      (**Re-runs left?** stops that after three in all; from then on it is fixed like any other), marks a draft
      ready, and turns on auto-merge or merges it (only the commit it saw pass), unless the issue has `review:code`. With pull requests in
      several repos, it merges none until all can merge, and the issue's own repo last; if one is closed, or
      a later one can't merge, it stops and asks you, saying which have merged. After the merge
      it removes `stage:built` from the issue, waits for the base branch's checks, and marks the issue `sdlc:needs-you` and asks you if they
      fail (the issue's own repo only); it never reverts anything.
    - `sdlc-reset` (**SDLC Reset**): asks for **Label that starts it** too (use the same as SDLC 1).
      An issue labelled `sdlc:reset` has every open item for it in the project cancelled (with their
      undo), its pull requests closed, their branches deleted, its stage and lock labels removed
      (`review:*` labels stay) and the **Assign to** login unassigned; it is told it starts over and gets the starting label back, for SDLC 1.
    - `sdlc-close-split` (**SDLC Close split issues**): open issues labelled `sdlc:split`. A monitor
      reads each one's sub-issues every hour (`list_issue_links`) and, once all of them are closed,
      comments that every part is done and closes it as completed. One with no sub-issues left (they
      were unlinked by hand) comes to you: **close it** or **leave it**.
    - `sdlc-release` (**SDLC 5 Release announcements**): asks for a **GitHub connection**, the **Repo**, a
      **Discord connection**, a **Channel to announce in** (optional: empty, the channel the connection's
      webhook belongs to) and **Name in announcements**. New stable releases of the repo (checked every
      five minutes, pre-releases skipped, one at a time): an AI writes a short, playful announcement from
      the release's title, version, link and notes only, and it is posted through the Discord connection.
      It doesn't ask first (publishing the release is the go-ahead), and the post isn't retried.
  - `ask-the-bot` (**Ask the bot**, Advanced): asks for a **Slack connection**, a **Channel**, a
    **GitHub connection**, **App A repo** with its **Local checkout**, and **App B repo**. Slack
    questions and new GitHub issues, sorted by Decide steps (**AI Decision Maker**). Jokes get a
    punchline; bugs and features about App A are first looked up by an AI Work step, which searches
    the open issues for a duplicate and rates how severe they are; severe ones are fixed now (an AI Work agent in a git
    worktree, an Ask me to check it, `git-push`, a pull request, a reply), the rest go on the
    backlog as new issues; reports about App B become App B issues; duplicates from GitHub are
    noted on the original and closed; anything else gets a polite "sorry". Every reply and every
    ticket waits for an Ask me first.

  People who want to contribute a sample add a file to `samples/` (see `samples/README.md`).
- **Describe it to the Assistant:** say what you want, and the Assistant designs it with you.
  Details asks **What should it do?** (optional); the button is **Open the Assistant**, which
  switches the app to the project you picked (making it, if it's new) and opens the Assistant full screen in a new conversation, designing, and sends what you wrote as the first message (the
  conversation you had open stays in History). Once you import the draft, the Assistant moves to
  the side panel and the new pipeline opens on its canvas. There is no Review step. See [Designing a
  pipeline with the Assistant](#designing-a-pipeline-with-the-assistant).
- **Start empty:** a blank canvas. Details asks for a **Name** (the id is made from it, shown
  under it, with a number on the end when another pipeline has it); then Review and **Create
  pipeline**. Lay it out on the canvas.
- **Import a file:** a pipeline file (YAML). Details has the file chooser and a box to paste it
  in; **Check it** shows what it would make and any problems, then Review has **Import, stopped**.
  The result lists what it made, any program its connections would start (nothing starts until you
  approve it, see [Connections that start a program](#connections-that-start-a-program)) and the
  secrets to set, with **Open it**. The pipeline is marked **Not reviewed**: look it over, then
  press **Mark reviewed** before you start it.
- **Copy a pipeline:** pick **Pipeline to copy** (any pipeline, from any project, listed by
  project), optionally a **Name**, then **Create pipeline**. The copy goes in the project picked first, with
  a new id. It has the same triggers, steps, lines and connections, but none of the source's items
  or history, and the source is left as it was. Left empty, the name stays the same, or becomes
  **Copy of …** when the copy stays in the same project; an id that's taken gets `-2`, `-3`….
  The copy arrives Stopped, marked **Not reviewed**, and opens on its canvas in **Edit**. It keeps
  the link to its sample (see [Sample updates](#sample-updates)).
  - Copied into **another** project, the Assistant also opens in a new conversation and asks for
    a review of the copy. It starts from what the pipeline check found (listed below), then looks
    for settings the check can't see that only fitted the project it came from: channels, folders
    and ids written in prompts. It is told the new project's repos and connections, and offers the changes as buttons that put them in
    the editor unsaved (see [Making changes to a pipeline](#making-changes-to-a-pipeline)).
    Then go on talking it through to customize the copy. Without an AI provider, the copy is still
    made and opened.
  - An agent step's **Repo** that isn't in the new project becomes that project's repo when it has
    just one on the same connection. With several, the step keeps the old one, marked **(not in
    this project)**, and the copy can't be started until you pick another.
  - The pipeline check marks what doesn't fit the new project (see [The project
    boundary](#the-project-boundary-its-workspace)), and a pipeline with errors can't be started.
    Before you press **Create pipeline**, the Preview draws the copy as it would be made and lists
    these problems, and Review shows **Problems in** the project with the number of errors and
    warnings. They don't stop you: a copy with errors is still made, stopped. A copy into a new
    project has no boundary to check. `ns pipeline copy … --dry-run` lists the same without saving.

A pipeline moves to another project with its **Project** field on the canvas (with nothing
selected). Pipelines made before every pipeline had a project were put into **My pipelines** (a
project with no boundary, so they reach what they did before); rename it or move them.

### Sample updates

Samples have a **version** (shown on a sample's page in **Start from a sample**, beside its team:
"Everyone · Version 2"). When a pipeline is added from a sample, Night Shift records the sample, its
version and your setup answers on the pipeline (the `origin` in its file; Night Shift sets it, so
don't write it by hand, and a save from the canvas keeps it). Copies, pipeline exports and imports,
project exports and imports and the project's repo backup keep it too.

When a newer version of that sample comes with an update of Night Shift:

- **Update available** (a blue badge) shows on the pipeline's row in **Pipelines** and **Home**;
  its tooltip says "version 1 → 2".
- The canvas shows a notice under its top bar: "A newer version of the sample … is available
  (version 1 → 2)." with **Review upgrade…**, **New from latest…**, **Upgrade the whole set…** (for
  the SDLC samples, see below) and **Dismiss**. The buttons are off while the canvas has unsaved
  changes ("Save or discard your changes first").
- **Dismiss** hides the notice for that version only ("Hidden until a newer version of the sample
  comes out."); it comes back when the sample goes up again. `ns pipeline dismiss-update <id>` does
  the same.

**Upgrade** (**Review upgrade…**) brings the pipeline itself to the sample's new version:

1. The dialog "Upgrade <pipeline> to version N of its sample" shows **Changes** as a drawing of the
   pipeline. **After the upgrade** (the default) marks new steps, triggers and lines in green with a
   **New** tag, and changed ones in amber with a **Changed** tag; **Now** draws the pipeline as it is,
   with what the upgrade removes in red (dashed, **Removed**). Above the drawing each change is listed
   in words, for example "Changed step: Summarize: prompt" or "New line: Summarize → Save it". Moving
   boxes, changing descriptions or writing customization notes doesn't count as a change. The drawing opens on the first change;
   drag it to see the rest. **Expand** makes it bigger and **Hide** folds it away.
   **The YAML differences** opens the line-by-line difference of the pipeline's YAML (the same look as
   **Versions…** → **View**). **Cancel** leaves everything as it was.
2. It **keeps** the pipeline's id, name, project, whether it is running (Started or Stopped) and its
   connections. What only the sample changed is updated to its new version: triggers, steps, lines,
   retries, limits and requirements. Descriptions and box positions are the
   sample's too (steps you added and keep have their own).
3. **Your changes** appears when you have changed the pipeline since it was made from the sample
   (moving boxes and writing descriptions or customization notes don't count). It goes through your changes one at a time:
   - Each shows the **Original sample**, **Yours** and the **New version**; a long text, such as a
     prompt, shows as a line-by-line difference from yours to the new version's. "The new version
     changes this too" marks a place where the sample may have improved what you changed. If the step
     has a **Customization note**, it is shown with the change.
   - Press **Keep mine** or **Use the sample's**; it moves on to the next one not decided. **Back**,
     **Next** and the list below go to any of them, and you can change your mind.
     **Keep mine for the rest** and **Use the sample's for the rest** decide all that are left.
   - Each setting of a step is a change of its own (its prompt, its model, its settings), and so is each
     tool, skill and permission to read you added or removed: you can keep a tool you added and still
     take the sample's better prompt. The exception: when the step or the sample's version of it uses
     the default tools (no list), the whole tools list is one change.
   - Steps you added or removed that are connected are one change, with their lines. So is a step you
     changed that the new version removes. An output you wired somewhere else is a change too.
   - A line of yours to a step the new version doesn't have can't be kept; the dialog says which.
   - **Upgrade** stays off until every change is decided. The drawing and the problems follow what you
     pick; a change not decided yet is drawn as kept.
   - What you keep is still yours at the next upgrade, and is asked about again then. What you had
     before stays in **Versions…**. To keep both pipelines, use **New from latest instead**.
   - It is called **Differences** for a pipeline imported from a file (or copied before Night Shift
     kept track of this): Night Shift doesn't know which differences are yours, so all are listed, with
     **Keep the pipeline's** in place of **Keep mine**.
   **Customization notes** lists the notes on steps and triggers with nothing to decide, so you can
   check that they still hold in the new version. Your notes always stay on their steps, whatever you
   pick; clear one yourself when it no longer applies. If the new version doesn't have the step, the
   dialog says so and shows its note.
4. **Questions** appear when the new version asks something new, or an answer you gave no longer
   fits (a connection that is gone, a folder that has moved). **Upgrade** stays off until each is
   answered. Setup answers are reused, so there is nothing to type otherwise. The sample's own
   connections (the folder samples') are reused, not made again; **New connections** lists any that
   are made. Upgrade never changes a connection's settings or the project's boundary.
5. **Problems after the upgrade** lists what the pipeline check finds in the result. They don't
   stop you: it is saved with them, and a running pipeline with errors is stopped.
6. **Upgrade** saves it and marks it **Not reviewed** again: go through the changed steps, then press
   **Mark reviewed**. A running pipeline is **paused** until then: it takes in nothing new, items
   already in it finish on the version they started with, its canvas says **Paused until reviewed**
   (its row in Pipelines and Home too), and **Resume** stays off. **Mark reviewed** resumes it. If you
   had paused it yourself before the upgrade, it stays paused after **Mark reviewed**; if you stop it
   meanwhile, it stays stopped. A stopped pipeline can't be started until it is marked reviewed.
   **Versions…** has a new build with **How** = **Upgraded** and the note
   "Upgraded from <sample> version 1 to 2". **Restore…** on the build before it rolls the upgrade
   back, and brings the update notice back too.

`ns pipeline upgrade <id> [--set name=value]… [--keep <change>]… [--take <change>]… [--dry-run]` does
the same: `--dry-run` prints the version change, your changes with their ids, the questions to answer
with `--set`, your customization notes, the difference and the problems. Say `--keep <change>` to keep yours or `--take <change>`
for the sample's; `--keep all` or `--take all` covers the rest. Nothing is saved until each is decided.

**New from latest…** adds the new version as a separate pipeline and leaves the old one alone. It
opens **New pipeline** at the sample's setup page, in the old pipeline's project, with the answers
filled in from it. The header says "New from latest: version 2 of <sample>, beside <old name>."
**Create pipeline** makes it Stopped and Not reviewed, as for any sample. If the old pipeline is
running, the result says "<old name> is still running." with **Stop <old name>**. Nothing is ever
deleted: retire the old one by stopping it (and deleting it later if you like). A deleted pipeline's id
is never given to a pipeline you add from a sample, so items it left unfinished can't move to the new
one or its project. The command line has
`ns example add <sample> --project <id> --from <old pipeline>`.

**The whole set.** The SDLC samples are a group. When one of them has an update, **Upgrade the whole
set (N)…** upgrades it and the other SDLC pipelines in the same project that have one, together:
one tab per pipeline, **Upgrade all (N)**, and either all are saved or none are (an unanswered
question or an undecided change on one tab, marked •, stops them all). `ns pipeline upgrade <id> <id>…` takes several.

**Pipelines made before versions were tracked.** A pipeline with no recorded sample (made before this
existed, or restored from a build older than it) that still looks like a sample (by its steps) gets
**Update available** only when that sample has changed since (version 2 or more). It can't be
upgraded in place, so the notice offers **New from latest…** and **Dismiss**. A pipeline you imported
from a file or built yourself gets no notice unless it looks like a sample. A sample that has been
renamed or removed gives no notice.

**Files and privacy.** Exports carry the setup answers (connection ids, repo names, text), but not
the folder and checkout paths: those are asked again on Upgrade and New from latest after an import.
A file exported with the recorded sample can only be imported by this version of Night Shift or a
newer one.

### The canvas

The top bar has **← Pipelines**, the name, the project the pipeline belongs to (its icon or
initials and its name, whichever project is chosen in the side menu; **No project** when it has
none), Running or Stopped, the **Live** and **Edit** modes,
**Start**/**Stop** and **Pause**/**Resume** (Live; on a paused pipeline the button is yellow and reads Resume; Pause is disabled while the pipeline is stopped), **↶** and **↷** (undo and redo), **Save** and **Discard** (Edit), **Test item…**, **AI Analysis**
(asks the Assistant to analyse the pipeline's runs and suggest improvements; see
[AI Analysis](#ai-analysis)), **Documentation** (on a pipeline made from a sample that has it) and
**More ▾**, a menu with **Setup…**, **Versions…**, **File…** and
**Delete…** (the pipeline goes; its items and their history stay in Work, and unfinished ones wait: cancel those you don't need (they're still undone: see **Cancel…** under [Work](#work)). A file with a deleted pipeline's id can be imported again, but not into another project while it has unfinished items). In Live, a strip of totals sits under the bar (see [Live](#live)).
While you edit, the project shown is the one picked in the **Project** field, even before you
save.

Each trigger and step is a box; each output is a dot on its box; lines run from an output to the
next step, coming in level with the step's first output. Each box's header shows an icon for its kind in its top-right
corner, the same one as in the **Add** panel (↯ for a trigger, ◆ Decide, ✦ AI Work, ➤ Action,
◷ Monitor, ? Ask me, ⋈ Join, ◔ Wait); hover over it to see the kind's name. A small note icon beside it means the
box has a **Customization note**: hover over it or click it to read the note. Lines are drawn so they cross as few other
lines as they can and stay curves where possible. A line that would run through another box first
tries a curve that bends sooner or later. If no curve misses the boxes, or if every curve would cross
another line that a short detour avoids, it goes round the boxes along a gap between them instead. A
line that loops back to an earlier step always goes round. Lines from one box to two boxes stacked in
the next column cross when the upper output goes to the lower box; swap the boxes (or use
**Auto-arrange**) to uncross them. Problems are listed under the canvas and flag their boxes; click one to select its box. Errors
(a connection that doesn't exist, a line from an output the step doesn't have, two branches
writing the same field) keep the pipeline from starting; warnings (a step nothing leads to, a
`{{field}}` that nothing before it writes, a known field written in single braces such as `{title}`,
a schedule with no key) don't.

Above each saved trigger, in Live and Edit, a countdown shows how long until it next checks for
work: **next check 4:05** (or **1:02:05**, or **2d 3h** for a schedule days away), **checking…**
while it checks, **checking soon** when it is due, **waiting for space** while its pipeline is working on its **Most
items at once**, **stopped** while the pipeline is stopped and
**paused** while Night Shift, the pipeline's project or the pipeline itself is paused. Hover it for when it last
checked. A connection trigger and a schedule set to **Every…** count down a full interval
from their last check; a schedule set to **At set times** counts down to its next time. It follows the
saved trigger, so a trigger you have just added or changed shows its new countdown once saved.
A trigger whose connection hears about new work the moment it happens (Slack with **Live
updates** connected, a folder with **Watch for changes** on) shows no countdown, only
**checking…**, **stopped** or **paused**: see [Watching a connection](#watching-a-connection).

When a pipeline is bigger than the window, drag an empty part of the canvas to move around it
(or drag with the middle mouse button anywhere on it); the scroll bars and mouse wheel work too.
Clicking an empty part without dragging clears the selection. In the canvas's corner, **−** and **+**
zoom out and in, the percentage goes back to 100%, and **Fit** shows the whole pipeline; **Ctrl** (or
**⌘**) with the mouse wheel zooms at the pointer.

**With the keyboard:** Tab to the canvas, then use the arrow keys to go from box to box (**Home** and
**End** for the first and last) and **Enter** or the space bar to open one in the inspector.
**Outline** lists every trigger, step and sub-pipeline with where its lines go; pick one to go to it.
Screen readers read each box's name, kind and state.

#### Live

Under the top bar, Live shows the pipeline's totals: **N active** (split into **running**, **waiting** and **need you**) and **N done in 24 hours** and **N failed in 24 hours**. They count items, not branches, so an item split across several steps counts once; Active matches **In flight** on Home. Click a count to open Work (or Needs you) filtered to this pipeline.

Live shows where items are now: counts on each step (running in green, waiting in green with a slow pulse, paused and needs you in amber) and on
each line. The waiting count in the totals strip uses the same pulsing green. With reduced motion turned on in your system, it doesn't pulse and has a dashed outline instead. Hover a count over a step to see which items are there: each item's number and
title, oldest first (up to 10, then "and N more"). The count is of branches, so an item that
reached a Join along two lines counts twice and shows "×2". Select a step to see, under **Now**, what is at it, and over the last 30 days its
**Runs (30 days)**, average and 90th-percentile **Time** and **Cost**. A step with paused items
has **Let N paused items go on**. With nothing selected, the side panel shows the pipeline's
**Name**, **Description**, **Project** and **Retries**.

#### Edit

Edit changes a draft; nothing is saved until **Save**, which checks the graph first.
**↶** (**Ctrl+Z**, **⌘Z** on a Mac) undoes the last change and **↷** (**Ctrl+Y**, or **⇧⌘Z**) puts it
back; what you type in one go is one change. In a text field the keys undo the typing there.
**Discard** drops the whole draft, once you confirm it. Leaving the page, closing the window or
restarting for an update with unsaved changes asks first.

If the pipeline was saved somewhere else while you were editing (in another window, by the Assistant
or with `ns`), **Save** saves nothing yet. It lists what changed there and asks: **Keep editing**,
**Load theirs** (drops your changes) or **Save mine anyway** (theirs stays in **Versions…**).

- **Add:** the **Add** panel on the left of the canvas lists every kind with a line on what it
  does, in five groups: **Start** (**Trigger**), **Decide** (**Decide**, **Ask me**), **Do**
  (**AI Work**, **Action**), **Wait and watch** (**Monitor**, **Wait**, **Join**) and **Tidy**
  (**Sub-pipeline**, see [Sub-pipelines](#sub-pipelines)). Click a kind to
  add it (beside the selected box, or below the others), or drag it onto the canvas to drop it with
  its top-left corner where you let go (snapped to a 10px grid). A dashed outline shows where it
  will land. The new box is selected. The **«** button folds the panel to a strip of symbols (hover
  one for its name and what it does), and **»** opens it again; Night Shift remembers which you
  chose. In a narrow window it starts folded, to leave room for the canvas. The panel only shows in Edit.
- **Move** a box by dragging it from anywhere on it except its output dots (dragging a dot draws a line). A click without dragging only selects it.
- **Select several** with **Shift-click** or **Ctrl-click** (**⌘-click** on a Mac), which adds a
  box or takes it out, or by **Shift-dragging** a rectangle on an empty part of the canvas: every
  box it touches is added. Drag any selected box to move them all; they keep their places
  relative to each other, and the move is one change to the draft. The inspector shows
  **N boxes selected**, their names, **Copy N boxes**, **Cut N boxes** and
  **Delete N boxes**. A plain drag on empty canvas still scrolls it.
- **Delete** the selected boxes with **Delete** (or **Backspace**), which asks first, or with **Delete
  step** in the inspector. Their lines go too. Undo brings them back.
- **Copy and paste** boxes with **Ctrl+C** and **Ctrl+V** (**⌘C** and **⌘V** on a Mac), or
  **Ctrl+X** (**⌘X**) to cut. This works for one box or a selection, in Edit. Lines between the
  copied boxes come too; lines to boxes you didn't copy don't. Copying a sub-pipeline's marker
  brings the steps in its frame. Paste into the same pipeline or open another one, switch to
  Edit and paste there.

  Pasted boxes keep their ids where they are free and get numbered ones (`implement-2`) where
  they aren't. They keep their places if nothing is there, or else go below everything, and they
  are selected, so you can drag them together. An Ask me step's chat step and `visits('id')` in
  rules follow the new ids when that step was copied too. `source == 'trigger-id'` doesn't, so
  check it. A pasted trigger watches the same thing as the original, so change it, or both take
  in the same items once saved. Connections, tools and functions are pasted as written: if the
  pipeline's project doesn't have them, the problems list says so.

  It all goes into the draft, as one change to undo. In a text field, the keys copy and paste
  text as usual. What's copied is plain text (JSON) on the clipboard, so it can be shared and
  pasted on another computer.
- **Auto-arrange** (at the bottom of the Add panel) lays every box out for you: in columns left to right
  the way the lines run, each column ordered so as few lines cross as it can, and each box lined up
  with the outputs that lead to it, so a chain of steps sits in a straight row, a step's branches
  spread evenly either side of it, and lines run straight where they can. A line that skips a column gets a gap of its own, and lines that
  loop back go round the boxes. It changes only where the boxes are, in the draft: undo
  puts them back, **Save** keeps it. Each sub-pipeline gets a band of its own below the main flow, with
  space round its frame, and columns are spaced so the tags on outputs don't reach the next column.
- **Draw a line** by dragging from an output's dot onto a step, or onto a sub-pipeline's marker to
  send the output there. Let go on an empty part of the canvas and a small menu, **Send to a
  sub-pipeline**, lists the sub-pipelines and **New sub-pipeline…**. Select a line to see it or
  delete it: press **Delete** (or **Backspace**) while it is selected, or use **Delete line** in
  the inspector. Undo brings it back.
- **Edit a step or trigger** in the inspector on the right (drag its left edge to make it wider or
  narrower; double-click the edge for its usual width): **Name**, **Id**, **Description** and **Customization note** first, then its settings by kind (below), **Fields it
  writes**, **Connections it may read**, **Model class** and **Try this model first** for AI steps, **Pause before this step**,
  **Turn off this step** (not on Ask me or Join; see [Turning a step off](#turning-a-step-off)),
  and **Where it goes** (which step each output leads to). **Edit as JSON** shows the whole step;
  **Delete step** removes it with its lines.
- **Describe a step.** Every step has a **Description**, a sentence on what it does (up to 500
  characters; `description` in the file). Hover over a step's header on the canvas, in Edit or Live,
  to see it; a step with none shows text made from its settings until AI writes one. A step you save without one gets one written by AI a few
  seconds after the save, as its own version (**Descriptions by AI** in Versions). The same happens
  once when Night Shift starts and every 10 minutes after, for steps in older pipelines, and
  `ns pipeline describe <id>` (or `--all`) does it now. AI only fills empty descriptions: it never
  changes one that's there, and to get a new one you clear the field and save. It uses the
  **Quick answers** job (Settings → AI), counts against the pipeline's budgets, and skips quietly,
  to try again later, when no AI account is set up, Night Shift or the project is paused, you're
  over a budget or offline. A description doesn't count as a change to the graph: it doesn't split
  version analysis or flag a preset as changed. The AI is sent the step's name, kind, prompt,
  question, rules, outputs and neighbours, never its `input`, `config`, scripts, item data or secrets.
  The samples come with descriptions written (for triggers too), and the Assistant writes one for
  each step it makes. To have AI write them only when you ask, turn off **Write missing step
  descriptions** in Settings → AI; `ns pipeline describe` still does it. A trigger's **Description** is a field in its inspector; its text is for people, and changing it doesn't change the graph.
- **Note what you customized.** Every step and trigger has a **Customization note** (up to 2,000
  characters; `customizationNote` in the file): what you changed from the original sample, and why, so
  you know what to double-check when a new version of the sample comes out. A box with one shows a small
  note icon in its header, in Edit and Live. Hover over the icon or click it and the note opens beside
  it; it closes when you leave the icon and the note, or press Escape. Upgrading shows your notes again
  and keeps them (see **Upgrade** above). Only you write them: AI doesn't fill them in, and the
  Assistant leaves them as they are unless you ask it to change one. A note changes nothing that runs:
  like a description, it makes a new build but doesn't split version analysis or flag a preset as
  changed. A preset saved from a step doesn't take the note, and updating a step from its preset keeps
  it. Sub-pipelines don't have one.
- **Rename** a step or trigger by changing its **Id**: its lines, an Ask me step's chat step, and `visits('old-id')` and `source == 'old-id'` in rules follow. An id another box has is refused. Renaming one of a step's outputs keeps its lines too. Renaming a saved trigger restarts its check timer and keys, and items it made earlier can't **Run again**.
- The pipeline's own settings (with nothing selected): **Name**, **Description**, **Project**,
  **Most items at once** (see [How many items at once](#how-many-items-at-once)) and
  **Retries (seconds before each)**.

Edits to a running pipeline go live at once for new items. Items already running finish on the
version of the graph they started on (see Versions, below).

#### Sub-pipelines

A **sub-pipeline** is a named marker for steps that many outputs share. Instead of seven long
`error` lines crossing the canvas to the same three steps, each of those outputs shows a small tag
(**On error**) and the three steps sit after the marker. It is only a way of drawing: an item sent
to a sub-pipeline goes on to the step the marker leads to exactly as if the line were drawn, with
the same fields, branches and Joins. It isn't only for errors: two Ask me `later` outputs can go to
a **Remind me** sub-pipeline, for example.

- **Add one** with **Sub-pipeline** in the Add panel (click it, or drag it onto the canvas). It
  appears as a colored arrow named **Sub-pipeline** (numbered if that name is taken), with the
  number of outputs sent to it after its name. Draw a line from the arrow's point to the first step
  of the sub-pipeline. A dashed frame in the same color, titled **Sub-pipeline ·** *name*, goes
  round the arrow and the steps it leads to (steps the main flow also reaches stay outside it). **Drag the frame's border** to move the marker and every step in the frame
  together. Pressing the border also selects the sub-pipeline. Shift-click the border to add the
  whole sub-pipeline to a selection of several boxes. Copying the sub-pipeline (Ctrl+C with its
  marker selected) copies the steps in its frame with it.
- **Send an output to it** by dragging the output's dot onto the marker, or onto an empty part of the
  canvas and picking it from **Send to a sub-pipeline** (**New sub-pipeline…** there makes one and
  sends the output to it). In the inspector, a step's **Where it goes** lists sub-pipelines under
  **Sub-pipelines**. The output then shows a tag, in the sub-pipeline's color, with its name
  instead of a line.
- **Select it** by clicking its arrow or any of its tags. Its hidden lines show dashed in its color,
  and the inspector has its **Name** (unique in the pipeline, up to 40 characters, no dots or
  braces), **Color** (one of eight suggested colors: Coral, Amber, Green, Blue, Violet, Pink, Teal
  and Slate, or any other from the picker at the end of the row; a new sub-pipeline gets the first
  suggested color no other one shows), **Starts at**, and **Sent here** with every output sent to it: **Draw as a line** puts back the
  line for one output, **×** unwires it.
- **Move lines you already drew into it:** when lines go straight to the one step a sub-pipeline
  starts at, its inspector offers **Send them through** *name*, which turns them all into tags at
  once. A selected line to that step also offers **Send through** *name*.
- **A sub-pipeline nothing is sent to is ignored:** its steps never run, and the checker doesn't
  warn that nothing leads to them. So you can build one first and send outputs to it later. One that
  outputs are sent to but that leads to no step gets a warning: those outputs act as if unwired (an
  `error` or `needs you` comes to you under Needs you; any other output ends its branch).
- **Delete sub-pipeline** (in its inspector) takes the marker away and draws every line sent to it
  again, so nothing changes about where items go.
- In **Live**, each tag shows how many items took it in the last day, and the arrow shows the total
  after its name (in place of the number of outputs sent to it).
- **Auto-arrange** lays the main flow out first, then puts each sub-pipeline in a band of its own
  below it: the marker at the left edge, its steps to the right, and space round its frame. A
  step in two sub-pipelines goes in the first one's band.
- A sub-pipeline belongs to one pipeline: there's no sending items to another pipeline's.
- **When cancelled:** tick **When cancelled** in a sub-pipeline's inspector to make it the path
  that runs when you cancel an item, after the undo. Nothing is sent to it (the box is off while
  outputs are). Its steps run one after another, following each step's output; they must all be
  Actions (a tool call or a function), since there's no one to ask after a cancel. An error ends
  the path and goes on the item's timeline, and nothing it makes is undone. A pipeline has at most
  one. The Cancel dialog lists its steps under **What cancelling does**, and each run shows on the
  timeline as **When cancelled:** *step* **→** *output*. It runs with the pipeline as it is now, so
  one you add also covers items already running. For a test item it isn't run. The SDLC samples use it to take off
  `sdlc:running` and `sdlc:needs-you` and unassign you.

### Versions

Every saved change to a pipeline is a new **version**, numbered `major.minor.build`, for example
`1.2.17`. The canvas bar shows the current one as a chip (`v1.2.17`), and the work item's details
say "Pipeline version 1.2.17".

- **Build** goes up by one on every save that changes anything except Running: steps, triggers,
  lines, retries, names, **Most items at once** and box positions all count. Saving with no change,
  and Start, Stop and Pause, make no build. Importing a pipeline, copying one, restoring a version
  and [upgrading it to a newer sample version](#sample-updates) save one too. A build number never resets, so a label is unique within a pipeline.
- **Major** and **minor** are raised by hand: **More ▾ → Versions…** on the canvas bar, then **Raise minor**
  (`1.2.17` → `1.3.18`) or **Raise major** (`1.3.18` → `2.0.19`), with an optional **Note** (up to 200
  characters). A raise makes a new build at once with the same settings, and new items start on it.
  Later saves keep the major and minor.
- Pipelines from before versions read `1.0.N`.
- **Items and runs** keep the version they started with, and every AI call and tool call records
  the version of its run. Calls with no pipeline (the Assistant, the designer) have none.

**Versions…** opens "<pipeline>: versions": the current and next number, **Raise minor** and
**Raise major**, and a table, newest first, of **Version** (with a "current" tag), **Saved**, **How**
(Saved, Imported, Raised, Restored, Started a run, From before versions, Descriptions by AI, Upgraded), **Note** and **Items**
(items that started on it, test items left out).

- **View** shows a line-by-line difference between that version's YAML and the current one.
- **Restore…** saves that version's settings as a new build (source Restored, note "Restored from
  1.1.12"); it keeps the pipeline's id, project and Running. Items already running keep the version
  they started with. The usual checks run: a version with problems (a connection that is gone, say)
  is saved stopped and its problems are shown. It is disabled while the canvas has unsaved changes.
  Restoring the build from before an **Upgraded** one rolls the upgrade back and brings the **Update
  available** notice back; restoring a build from before sample versions were tracked leaves the
  pipeline without a recorded sample (see [Sample updates](#sample-updates)).
- **Compare:** tick 2 to 6 rows, or pick **Group by** (**Build**, **Minor** or **Major**), then
  press **Compare**. It shows a column for each version or group: items finished, done, failed,
  success rate, cost per item (average, slowest tenth, total), run time per item, wall time and the
  first and last item; then, for each step, runs, average time, average cost and errors. A column with
  no finished items shows "—". Test items are left out. An item counts under the version it finished
  on (**Retry from… As it is now** moves it to the current version), but its earlier step runs count
  under the version they ran on.

To have the differences in settings between versions explained, ask the Assistant (see
[Comparing versions of a pipeline](#comparing-versions-of-a-pipeline)).

Other things to know:

- **Export** adds a `versions` entry with the current label; **Import** starts a new history for the
  pipeline, keeping that major and minor (else `1.0`). A **copy** starts at `1.0.1`.
- Versions are never pruned, and each build keeps the whole pipeline (a few KB), layout included.
- Removing a pipeline keeps its history. A pipeline later made with the same id carries on from it.
  Copies get a fresh id, so they don't.
- **AI Analysis** groups every build that has the same graph (positions aside), which is a different
  question from Compare, which is per build or group.
- In the command line: `ns pipeline versions`, `show-version`, `raise`, `restore` and `compare`.

#### Check now

**Check now** on a trigger (in its inspector, beside **Run a test item…**) checks it for work at
once, a real check that takes items in, and starts its countdown again from that moment, so the
next check is a full interval later. A schedule fires: it makes its item (or reads its tool) now;
one set to **At set times** still fires at its next time too. It runs the saved trigger, so it waits
while the draft has unsaved changes, and only works while the pipeline is running and Night Shift
and neither it nor its project nor its pipeline is paused, with space for more work under its **Most items at once**. It says what it took in (**Took in 2 new items.**, **Nothing new.**). A trigger that
is already checking isn't checked twice. On a GitHub trigger each check is a search, counted
against GitHub's limit of about 30 a minute.

#### Test item

**Test item…** (or **Run a test item…** on a trigger) makes an item **From trigger** with a
**Title** and **Body** you type, and opens it in Work. It runs the saved pipeline (not unsaved
changes), even while the pipeline is stopped, and stops before every action until you let it go on
(on its Work page, or with the step's release in Live). It does use your AI provider.

#### Setup

**Setup…** (under **More ▾** on the canvas bar) opens "<pipeline>: setup": what the pipeline
needs to find already set up on its code host, and whether it is there. Night Shift works the list
out from the pipeline, and you can add to it in the file (see
[Requirements: what a pipeline needs set up](#requirements-what-a-pipeline-needs-set-up)). With
unsaved changes it checks the draft and says "Checking your unsaved changes."

- **The table** has **Kind** (Label, Tag on Azure DevOps, Issue type, Work item type), **Name**
  (a label shows as a chip in its declared color), **Where** (the connection and `owner/repo`, or
  "Can't tell which repo"), **Used by** (the triggers and steps, or "Pipeline file") and **Status**:
  - ✓ **There**: the connection has it.
  - ✗ **Missing**: it doesn't. These rows come first.
  - **Missing (made on first use)**: an Azure DevOps tag that doesn't exist yet. Azure DevOps makes
    it the first time it is put on a work item, so it isn't a problem.
  - ? **Couldn't check**: the connection couldn't be read (it is off, offline, or has no access to
    the repo). Hover to see why.
  - ? **Can't tell**: the repo comes from an item field or isn't known, so it can't be checked ahead of time.
  A label or issue type whose name comes from an item field (`{{type}}`) isn't listed: it is only
  known per item.
- With nothing needed it says "This pipeline needs nothing set up on a code host."; with
  everything there, "Everything this pipeline needs is there."
- **Script:** when something is missing, a **Script** section gives the commands that create the
  missing GitHub labels (`gh label create …`, one per label and repo). **Shell** picks **Bash** or
  **PowerShell** (PowerShell on Windows), and **Copy** copies it (it says "Copied" for 2 seconds).
  It needs the GitHub CLI (`gh`), signed in to an account that can write to the repo. What a script
  can't make (issue types, Azure DevOps tags) is a comment line.
- **Create missing labels…** shows when a GitHub connection can be asked to write. It lists each
  label and repo in **Create labels?**; **Create** makes them with the connection, marks each row
  **Created**, **There** (it already existed) or **Couldn't create** (hover for why; on a 403 or 404
  the connection can't create labels there, so use the script), and checks again. It never changes
  a label that exists.
- **Check again** reads the connection again.
- **After Start, after an import, and when you open it:** the pipeline is checked once Start has
  worked, once a sample or file has made it, and every time you open the canvas of a pipeline that
  is **Not reviewed** (so each pipeline of a multi-sample create shows the notice, not only the
  first). If anything is missing, a notice under the canvas bar reads "This pipeline needs 2 labels
  that owner/repo doesn't have." with **Setup…** and **Dismiss**. **Dismiss** hides it until the
  canvas is next opened. After **Mark reviewed**, opening it doesn't check (Start and closing
  **Setup…** still do). A failed check shows nothing. It never stops Start, Save or an import.

#### Documentation

**Documentation** (on the canvas bar, before **More ▾**) shows on a pipeline made from a sample that has
documentation; for now, that is the seven SDLC samples. It opens the same window as on the sample's page
in **New pipeline**. It describes the sample as it comes with Night Shift, not changes you made to your
pipeline. Night Shift recognizes the sample by the pipeline's steps, so pipelines you added
earlier, renamed, copied or imported have the button too. It goes away once fewer than half of the
sample's steps are left (a step whose id you changed counts as gone).

#### File

**File…** (under **More ▾**) shows the pipeline as a file, with the connections it uses: **Copy** or **Save as a
file**. Secrets are never written to it. It is the saved pipeline, without unsaved changes.

## Configuring pipelines in depth

This chapter is the reference for building pipelines of any size, on the canvas or as a file. The
settings named in `code` are the pipeline file's keys; the canvas shows the same settings with
plain labels.

### Anatomy of a pipeline

```yaml
nightShift: 3
pipelines:
  - id: support
    name: Support
    description: Slack questions answered, bugs filed.   # optional
    project: website          # optional
    running: false            # Start/Stop
    origin: {...}             # set by Night Shift: the sample it was added from (see "Sample updates"); don't write it
    maxItems: 3               # Most items at once; leave out for no limit
    retries: [60, 600]        # seconds before each retry of a failing step
    triggers: [...]           # what makes items
    steps: [...]              # what is done to them
    edges: [...]              # the lines: {from, output?, to}
```

`origin` records the sample the pipeline was added from, that sample's version and the setup answers
(`sample`, `version`, `answers`, `connectors`). Night Shift sets it when a sample is added or upgraded
and **a save keeps it**, whatever the file or the canvas says, so it is not something to write by hand.
It is what makes **Update available** work. Files that carry it need this version of Night Shift or newer.

Connections (connectors) are separate and shared: any pipeline can use any connector by its id.
Providers and models are set up in Settings, never in a pipeline.

### Item fields

Every item carries fields. Prompts, questions, rules and action inputs read them.

- **Always there:** `id`, `title`, `body`, `url`, `ref` (its id in the source system), `data`
  (anything else the source gave), `source` (the trigger's id), `connector`, `pipeline`, and
  `feedback` (your note from the last Ask me), `error` (the last failure), `error_step` (the step that
  failed) and `error_branches` (what became of the other branches into its Join) once set, and `me`.
  When two branches fail at once, each one's `error` path has its own three.
- **`me`:** the login the connection is signed in as, so a shared pipeline never has your username
  typed into it: `{{me}}` in a template, `me` in a rule. In an Action or Monitor that calls a tool
  it is the login of that step's own connection; everywhere else (AI prompts, Decide questions and
  rules, **Reply text**, an Ask me, a Wait's **Or until**, a git branch name, the pull request
  functions) it is the login of the connection the item came from. When a connection signs in as
  an app, `me` is the app's bot login (like `my-app[bot]`), the same as the `viewer` tool returns.
  It is looked up when a step that uses it runs, once per connection, and isn't stored on the item,
  so it isn't in the item's saved fields or the "Item fields" block an AI gets: write `{{me}}` in
  the prompt if it needs it. A connection that can't say who it is (Slack, Folder) or can't be
  reached fails the step with a clear message, and the step takes its **error** output. Not
  available in a schedule trigger's **Input**, **Key** or **Item title**, or an AI trigger's prompt.
  `me` is built in: a step can't write a field called `me`.
- **From a GitHub or Azure DevOps trigger:** `data` holds `kind` (`issue` or `pr`), `repo`, `number`, `labels`,
  `assignees`, `author` and `state`, as they were when the item was taken in (an action's
  `get_issue` reads them again). Azure DevOps adds `type` (a work item's type: Bug, User Story…)
  and `status` (its own state, such as Active, or a pull request's active, completed or abandoned);
  its `labels` are tags. So one trigger can take in every issue and a rule sort them by
  label: `data.labels contains 'confirm-intent'` (see [Recipes](#different-kinds-of-work-different-paths)).
- **From a Slack trigger:** `title` is the thread's first line; `body` is the request: the
  thread's first message, or the later message that asked again (an @mention part way down the
  thread). `data` holds `channel`, `threadTs`, `user` (who asked), `requestTs`, `threadText` (the
  thread's first message), `latestTs` and `latestText` (the latest message not from the bot). A
  thread with replies also has `conversation`: its messages so far, oldest first (the latest 50),
  each `{ts, from, bot, text}`, where `from` is the member ID or `bot` for Night Shift's own
  messages. AI steps see it, so a follow-up is answered knowing what was already asked and said.
- **From a Discord trigger:** `title` is the message's first line and `body` its text, without the
  bot's own mention. `data` holds `channel`, `messageId`, `user` (the ID of who wrote it) and
  `userName`. When it answers one of the bot's messages, `conversation` holds that message and this
  one, in the same shape as Slack's.
- **Written by steps:** each AI step declares the fields it writes (**Fields it writes**,
  `writes`) with a type: `text`, `number`, `boolean`, `url`, `list`, `object`, `any`, `questions`, or a list of
  choices (`{enum: [low, medium, high, critical]}`). The AI answers in exactly that shape. A
  `questions` field is a list of `{question, options, multiple?}` for an Ask me to show as buttons
  (see "Ask me: asking you"). An
  AI Work step without `writes` puts its answer in `result`. Actions and schedule triggers keep fields
  from their result with `save` (**Save from the result**: field name → where in the result).
  An AI Work agent also writes `result`, `session` and `workspace`; in a git worktree it writes
  `branch`, `base`, `repo`, `head`, `worktree` and `changed_repos` too; `git-push` writes `branch`, `head`, `repo`, `base` and `changed_repos`, and `work-status` writes `work_status`.
- **Templates:** `{{field}}` and `{{field.sub}}` fill in a field, e.g. `{{title}}`, `{{data.repo}}`;
  spaces inside are fine (`{{ title }}`). A field that doesn't exist becomes empty text. A value
  that is only `{{field}}` keeps the field's type (a number stays a number, a list stays a list).
  Single braces are always plain text, so code and JSON in a prompt need no escaping: `{title}`
  is just the word in braces (the pipeline check warns when it names a known field). To write a
  literal `{{`, type `\{{`. To put a backslash just before a field (a Windows path such as
  `done\{{ref}}`), double it: `done\\{{ref}}`; the check warns about a field written `\{{field}}`.
  For example, a GitHub `assign` Action with **Logins** `["{{me}}", "octocat"]` assigns the
  connection's own account and octocat (`@me` in **Logins** also means the connection's own account), and the rule `data.assignees contains me` holds when the
  item is assigned to that account. Cancelling the item unassigns only the logins its `assign` added, so
  someone who was already assigned stays (on Azure DevOps, which has one assignee, it puts back the
  one before).
- **Picking fields:** in a step's text boxes (a Decide **Question**, an AI **Prompt**, an Action
  **Input**, **Reply text**, an Ask me **Question** and **Checklist**, a Wait's **Or until**) you
  don't have to remember field names. Type `{{`, or press **Insert field**, to see the fields that can
  exist at that step, grouped as **Item**, **From the trigger** and **From earlier steps**, each with
  where it comes from. Arrow keys and **Enter**, or a click, put `{{name}}` in the text at the caret;
  **Esc** closes the list. Typing still works, and text mixed with fields (`Fixed in {{branch}}`) is
  fine. A `{{field}}` that nothing before the step writes shows a warning under the box; an Action's or
Monitor's rules may also read `result` (what its tool returned) and the fields it saves. In an Action
  **Input**, a number or switch has **Use a field** to take a whole `{{field}}` instead (it keeps its
  type); **Use a value** goes back. A tool that doesn't describe its input gets a JSON box instead,
  with **Insert field…** to copy `"{{name}}"` and paste it as a string value. To edit any input as
  JSON, use the step's **Edit as JSON** (for a schedule trigger, the pipeline's **File** tab). **Fields at this step** (on Decide rule, Action, Monitor and Wait steps)
  lists the same fields; rules use the bare name (`data.labels contains 'x'`), text boxes use
  `{{name}}`. The list holds every field that any path leading to the step writes, so a field only
  some branches write is listed and may be empty when the step runs. Schedule triggers get no field
  list: their **Key** and **Item title** read the tool's result row, and their **Input** is filled
  with no item fields.
- **Outside text is untrusted.** AI prompts get the item's fields in a block marked as data from
  outside, never instructions.

### Forms, not JSON

Wherever you give a tool its input (Action and Monitor steps, schedule triggers, **Also message
me**), and wherever you set a module's settings, Night Shift shows a form made from what the tool or
module describes. Each field has its help, with an example where the value has a format. Required
fields are marked `*` and the rest say **optional**; a tool's form ends with a "* required" key. A
tool that takes no input says so. A JSON box appears only when a third-party tool or module doesn't
describe its input. The step's **Edit as JSON** and a custom step's **Settings** are there for
advanced edits. A choice whose saved value isn't one of its choices (for example a `{{field}}`) is
listed as "(saved)" so it isn't lost.

**Rules** are used by rule Decide steps, monitors, action outputs and schedule filters. They are
checked by Night Shift, never run as code: comparisons (`==`, `!=`, `<`, `>`…), `in`,
`contains`, `matches`, `and`, `or`, `not`, and `visits('step')`, `len`, `lower`, `upper`,
`exists`, `now`, `age`, `days`, `hours`, `minutes`. For example `severity in ['high', 'critical']`,
`title contains 'urgent' and not draft`, `visits('implement') < 3`, `age(created_at) > days(3)`.
`matches` takes a regular expression. One that runs for more than a tenth of a second on a text is
stopped, and the rule fails with a message: a repeat inside a repeat, like `(a+)+`, is the usual cause.

### Triggers

A trigger makes items. A pipeline can have several; they can feed the same steps or different
ones. Draw a line from the trigger to the first step. A trigger's **Kind** is `connector`
(**Watch a connection**), `schedule` (**On a schedule**) or `ai` (**AI on a schedule**).

#### Watching a connection

`kind: connector` (**Watch a connection**): **Watch** (`connector`), **Take in** (`query`, that
connector's own filters) and **Check every** (`intervalSec`: a number and a unit, minutes, hours,
days or weeks; default 5 minutes; a file can set any number of seconds, at least 5). A long
**Check every** also means an item that was blocked is noticed as unblocked only that often. The trigger's **Name** (optional; the canvas shows
its **Id** when it's empty) and **Id** come first in its inspector, as on every step. Watching never uses AI, so make the filter as narrow as the
source allows.

Some connections hear about new work the moment it happens: Slack while **Live updates** (Socket
Mode) is connected, a Discord bot while its **Live updates** are, and a folder with **Watch for changes** on while its watch is running. For a
saved trigger on one of those, the inspector leaves out **Check every** and the canvas shows no
countdown, since new work is taken in within seconds. Night Shift still makes a quiet catch-up
check at the saved interval (5 minutes unless set otherwise, e.g. in the pipeline file), in case
something was missed. What Slack announced just before Night Shift closed is kept and taken in at the
next start; what is posted while it's closed is found only in the channels a trigger watches. Until the connection is first used, or while live updates are off or
reconnecting, the trigger is checked on its interval like any other and both are shown.

**Shared checks.** When several triggers on one connection (in the same pipeline, another pipeline
or another project) take in the same thing, Night Shift asks the source once and hands each
trigger what it asked for. GitHub searches that differ only in which repos they look in are
merged into one search over all of them, and the results are split back, so a pipeline still only
sees its own project's repos. Azure DevOps work item queries, state lists and pull request
listings are shared the same way. To make that possible, a trigger whose search matches another
trigger's on the same connection may be checked up to half its interval early (at most 2 minutes)
when the other one is checked; it is never pulled early twice in a row, and its countdown starts
again from that check. A check, or **Matches now**, may also use a result up to 20 seconds old
when another trigger on the connection just made the same call. **Check now** checks only that
trigger.

| Connector | Take in (`query`) | Changed item default |
|---|---|---|
| `folder` | `include` / `exclude` file patterns (on top of the connector's own). With **Watch for changes** on, new files are noticed at once. | ignore |
| `github` | `search`: a GitHub issue search, such as `label:bug -label:wontfix no:assignee`. Open issues unless it says otherwise (`is:pr` for pull requests, `is:closed`, `is:merged`…). With no `repo:`, `org:` or `user:` it looks in the project's repos; in a project it never takes anything from other repos. `@today-14d` is the date 14 days before each check (`@today`, `-Nd`, `-Nw`); `type:any` takes both issues and pull requests, `state:any` open and closed. `AND`, `OR`, `NOT` and brackets work too (GitHub's advanced search): put an `OR` in brackets, such as `(no:assignee OR assignee:@me)` for issues no one else is assigned to; such a search is run once per repo. At most 300 a check. Matches from several repos come in oldest first across all the repos, then in the trigger's **Sort** order. **Sort** (`sort`) sets the order they are taken in: **Oldest first** (the default), **Newest first**, **Recently updated first** or **Highest priority first** (the issue's GitHub priority: most urgent first, issues with no priority last, ties oldest first). **Priority labels** (`priorityLabels`, shown with **Highest priority first**) lists labels from most to least urgent, e.g. `P0, P1, P2`, for issues with no GitHub priority. With more than 300 matches the order applies to the oldest 300: narrow the search. Changing **Sort** doesn't make Night Shift forget what it left behind. See [How many items at once](#how-many-items-at-once) for how the order combines with **Most items at once**. Built with the search designer (below). Items carry `kind` (`issue` or `pr`), `repo`, `number`, `labels`, `assignees`, `author`, `association` (the author's relation to the repo: `OWNER`, `MEMBER`, `COLLABORATOR`, `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER` or `NONE`), `trusted` (whether the author can write to the repo, or a person who can vouched for it), `state` and, for an issue, `type` (`Bug`, `Task`, `Feature`…, or none) and `priority` (its GitHub priority, such as `Urgent` or `High`, or null with none; `data.priority == 'Urgent'` works in a rule). Items by people who can't write to the repo are skipped on a public repo: see **From people who can't write to the repo** below. | ignore |
| `azure-devops` | `search`: the same search language as `github` (see [Code hosts](#code-hosts-github-and-azure-devops)), such as `label:bug wit:Bug -label:wontfix`, turned into a WIQL query for work items and filters for pull requests. Open work items unless it says otherwise (`is:pr`, `is:closed`, `is:merged`, `state:any`, `type:any`). With no `repo:` (`project/repo`) it looks in the Azure DevOps projects of the pipeline's project's repos. Optional `wiql`: a WIQL condition added to the work item search, such as `[Microsoft.VSTS.Common.Priority] <= 2`. Oldest first, at most 300 work items a project. Items carry what GitHub's do, plus `type` and `status`. | ignore |
| `freshdesk` | `filter` (a built-in view, e.g. `new_and_my_open`) or `search` (e.g. `status:2 AND tag:'billing'`). | append |
| `slack` | `channels` (**Channels** lists the channels the connection's bot can see: **Add** opens the list, the bot's own channels come first and typing narrows it. A pick is saved by the channel's id with its name shown under the box; a typed name still works. A channel marked "(invite the bot to read it)" needs `/invite @<app name>` in Slack before the trigger can read it. A private channel is listed only once the bot is in it, or when the connection has a user token with `groups:read` (see [Connectors](#connectors)). If the channels can't be listed, the inspector says why), `mentions` (only @mentions of the bot), `notMentioned` (only messages that don't @mention it), `reaction` (an emoji that starts work), `dms`, `allowedUsers`. One work item per thread. A thread the bot has already answered never starts work (see below). | append |
| `discord` | `channels` (**Channels** lists the text channels the bot can see in its servers: **Add** opens the list, the ones the bot can read come first and typing narrows it. A pick is saved by the channel's id with its name shown under the box; a typed name still works. A private channel is listed only once the bot is added to it (see [Discord bot](#discord-bot)). A channel marked "(the bot can't read it)" needs the bot given **Read Message History** in that channel's permissions in Discord. With several servers, each channel says which it's in. If the channels can't be listed, the inspector says why), `allowedUsers` (**Only these people**, by Discord user ID; empty: anyone who can write there). Needs a connection with a `botToken`. One work item per message that @mentions the bot or its own role, or answers it with the ping left on. The bot's own messages, other bots' and webhooks' never start work, nor does an edit. A message the bot has already replied to never starts work. With **Live updates** on (the default) a message is taken in within seconds; otherwise at the next check. | ignore |
| `script` | `args`: extra arguments for this pipeline, so one script can feed several pipelines. | ignore |

`mcp`, `web-search`, `webhook` and `email` can't be triggers; steps use them.

**The search designer.** A GitHub or Azure DevOps trigger's **Take in** is a sentence, such as *open issues
in the project's repos, labelled needs-triage, with no one assigned*. Click an underlined part to
change it:

- **which** (Open, Closed, and for pull requests Merged and Closed unmerged, or All) and **what**
  (Issues, Pull requests or Both);
- **where**: **+ Repo, organization or user** (`repo:`, `org:`, `user:`); none means the project's
  repos;
- each condition, with **Not** where GitHub allows it, **Done** and **Remove**. Labels are typed or
  picked from the repo's labels (**From the repo:**); several labels in one condition mean any of
  them. Dates can be *in the last* N days or weeks, *more than … ago*, *since*, *before* or
  *between*; numbers *more than*, *at least*, *fewer than*, *at most* or *exactly*. One that has no
  value yet ends in **…** and isn't part of the search until you fill it in.

**+ Add a condition** lists every search option the connection's host understands, by group, each
with the qualifier it writes. For GitHub:

- **Labels:** Has a label, Has no labels.
- **People:** Opened by…, Assigned to…, Assigned to no one, Mentions…, Commented on by…,
  Involves…, Mentions a team…. A login, or `@me` for the signed-in account.
- **Planning:** In milestone…, In no milestone, In project…, In no project, Closed as…, Has a
  linked pull request.
- **Pull requests:** Linked to an issue, Draft or ready, Review status, Review requested from…,
  Reviewed by…, Review requested from a team…, From branch…, Into branch…, Checks….
- **Dates:** Opened…, Updated…, Closed…, Merged….
- **Activity:** Number of comments, Number of reactions, Comments and reactions.
- **Text:** Look for the words only in… (title, body or comments).
- **More:** Repo language…, Locked, Not locked, Not in archived repos, In public repos, In private
  repos.

For Azure DevOps the sentence says *work items*, **where** is **+ Repo** only (`repo:project/repo`),
and the menu has what Azure DevOps can search: **Labels** (its tags), **People** (Opened by…,
Assigned to…, Assigned to no one), **Planning** (**Work item type…** `wit:`, **In area path…**
`area:` and **In iteration…** `iteration:`, each that path and the ones under it), **Pull
requests** (Draft or ready, Review status, Review requested from…, Reviewed by…, From branch…,
Into branch…), **Dates** (Opened…, Updated…, Closed…, Merged…), **Activity** (Number of comments)
and **Text** (title or body). Below the sentence, **WIQL condition** adds a condition the search
language can't say.

Adding a pull-request condition to an issue search switches it to pull requests.
**+ Words to look for** adds free text (a phrase in quotes).

Under the sentence, **GitHub search** (for Azure DevOps, **Search**) shows the search as text; **Edit as text** lets you type it,
and **Done** reads it back. Anything the sentence can't show is kept as typed, and a search with
`AND`, `OR`, `NOT` or brackets is edited as text only. `@today-14d`, `type:any` (issues and pull
requests) and `state:any` (open and closed) are Night Shift's own: they become GitHub's search
before each check (for Azure DevOps, a WIQL query; a condition it can't do is an error naming it,
never dropped). **Matches now** asks the host what the search would take in now (the count and
the first few, with their labels) without taking anything: **Preview** (then **Preview again**)
asks, and while editing it asks by itself once you stop typing. To take the work in now, use
**Check now** (see [Check now](#check-now)). Each preview and check counts against GitHub's limit
of about 30 searches a minute. **What each item brings for later
steps** lists the item's fields.

**When an item it took changes** (`changedItems`): an edited issue, a new reply in the thread, a
re-saved file.

- `ignore`: nothing happens;
- `new`: it becomes a new item;
- `append`: the change is added to the open item's timeline (Freshdesk and Slack do this by
  default). A change to an item that has no open run is ignored.

Left at **The connection's default**, the table above applies.

#### Blocked items

An issue that stays in a trigger's search is taken once. To have one run again when what blocks it
is done, put a **Mark blocked** action (see [Action: one write](#action-one-write)) where the pipeline finds it is
blocked. The item ends, so it holds no place, and Night Shift keeps a "blocked" marker on the issue.
Each time the trigger that took it finds it in its search, at most every 5 minutes (or the trigger's
interval, if longer; 20 issues per check), Night Shift reads its blocked-by links. Once every
blocker is closed, the issue runs again as a new item from the first step, with notes on both
timelines (**hide previous** applies, and the author's trust is asked again). Details:

- A blocker is an open blocked-by link at the source (a GitHub issue dependency; an Azure DevOps
  Predecessor link). Labels aren't blockers.
- The search must keep returning the issue: if it excludes a label the pipeline adds, or closed
  issues, the issue is never rechecked.
- A failed link read counts as still blocked. An issue that leaves the search while blocked and
  comes back doesn't run again until it is unblocked (the blocker wins over `whenBack`).
- **Run again** and **Cancel** on the item clear the marker. A new run is marked again only if it
  finds an open blocker again.
- No trigger setting is needed; using the step is the opt-in.

**When an item comes back** (`whenBack`, GitHub and Azure DevOps triggers): what happens when an
item this trigger took leaves its search and later matches it again. Once a pipeline has taken an
issue it never takes it again just for still matching, so this is how the people who manage the
tickets ask for a rerun from GitHub or Azure DevOps itself, without opening Night Shift.

- **Run it again as a new item** (`new`, the default): it becomes a new item, made from the issue
  as it is now (its current title, body and data; fields taken afresh by the trigger's **Save**
  rules), run by the pipeline as it is now. Both items' timelines name the other, as with **Run
  again**.
- **Ignore it** (`ignore`): nothing happens.

What makes an issue leave and come back is whatever the search filters on: a label, an assignee, a
milestone, open or closed. For example, a triage pipeline whose search is `label:"needs triage"`
and whose last step removes that label: to redo the triage, add the label back. Likewise a
pipeline searching `is:open` runs an issue again when it is closed and later reopened.

- An issue counts as gone only after **two checks in a row** didn't find it, so a moment's lag in
  GitHub's search doesn't start a rerun. To redo one, leave the label off for at least two check
  intervals (or press **Check now** twice) before adding it back.
- A check that may have missed some matches marks nothing as gone: when a search has more than
  300 matches (GitHub's limit, per repo; for Azure DevOps 300 work items or pull requests), when
  GitHub says the search timed out, or when the check fails.
- Changing the trigger's search, its connection, or the project's repos starts afresh: nothing
  counts as gone under the old search, so editing a search never reruns old items.
- While the item it made is still open (running or waiting for you), the issue leaving the search
  doesn't count, so a pipeline that takes its own label off while it works and puts it back never
  starts itself again. Counting starts once the item has ended (done, failed or cancelled). If an
  issue that has left comes back while its item is open again (after **Retry**), no second item
  starts: the open item's timeline notes that it came back.
- Only the trigger that took an item notices it leaving. Other connections (Slack, Freshdesk, a
  folder) only see what's new, so they don't have this setting.

**From people who can't write to the repo** (`untrusted`, GitHub triggers): what the trigger does
with an issue or pull request opened by someone who can't write to its repo, unless a person who can
has labelled it. Anyone can open an issue on a public repo, so their text must not reach an agent
that edits files, or a write, unless you say so.

- Left as it is: **Skip them in a public repo, take them in a private one**.
- **Skip them** (`skip`): the item isn't taken, and isn't marked as seen, so it is taken later if
  someone who can write adds the label the search needs. The canvas shows **N skipped: from people
  who can't write to the repo** over the trigger, and Needs attention says which, and what to change.
- **Ask me first** (`ask`): the item is made but held, and **Needs you** asks **Take it** or **Skip**.
- **Take them** (`take`): the item is taken as it is today. The canvas warns when such a trigger on a
  public repo reaches an agent that edits files, or an action, without an **Ask me** in between.

**Matches now** says, for each item, what the trigger would do and why. The full rules, and what AI
steps can read, are in [Public repos and who can write](#public-repos-and-who-can-write).

**On a rerun, hide what the last run posted** (`hidePrevious`, GitHub triggers, off by default):
when an item runs again, because it came back or you pressed **Run again**, Night Shift first hides
the comments the previous item posted on that issue or pull request (its **Reply to source**
replies and `comment` actions, from the links it recorded for Undo). GitHub shows them collapsed
as **Outdated**; they stay in the thread and anyone can expand them. Nothing is deleted, and what
the comments say or which step posted them doesn't matter. Comments that were already undone (a
cancelled run) are skipped. The new item's steps start once the hiding is done; a comment that
can't be hidden is noted on the new item's timeline and the run goes on.

Hidden (minimized) comments are never read by Night Shift: `list_comments`, and so every step that
reads an issue's comments, leaves them out, whoever hid them. So a new analysis isn't swayed by an
old report. (`list_comments` gives `{comments, withheld}`: see
[Public repos and who can write](#public-repos-and-who-can-write).)

For example, a triage pipeline that comments its report and removes `needs triage` when it
finishes: turn on **On a rerun, hide what the last run posted**, and to redo a triage, add the
label back. Two checks later the issue is triaged again from scratch, and the old report is
collapsed as outdated.

**Slack threads are answered once.** Night Shift reads each thread and only starts work when someone
other than the bot has asked since the bot last posted there. The bot's own replies never count as
a change. A request is the thread's first message, or a later message that would start work on its
own (an @mention of the bot, when the trigger is set to mentions; a reply without one, when it's
set to not mentioned). Other replies, like "thanks", are
a change to the thread under `append` but never a new request, even with `new`. (Watching
channels or DMs without mentions, not mentioned or an emoji, every message is a request, so with
`new` the bot answers "thanks" too.) Because this comes
from the thread itself, stopping and starting the pipeline, restarting Night Shift, or a second
pipeline on the same bot won't reply again. One exception: a thread started by the trigger emoji
(`reaction`) isn't checked this way, because a reaction has no time to compare with.

#### On a schedule

`kind: schedule` (**On a schedule**) has a **Repeat** choice:

- **Every…** (`everySec`): a number and a unit (minutes, hours, days or weeks; at least 1 minute).
  The trigger runs a full interval after its last check.
- **At set times** (`at`, **At times (HH:MM)**): runs at those times on each day that passes every
  filter that is set: **On days** (`days`: weekdays; none means every day), **On days of the
  month** (`monthDays`: 1 to 31, or `last` for the month's last day; none means any day) and **In
  months** (`months`: `jan` to `dec`; none means every month). A day must pass each one that is
  set. **Next run** shows the next time.

If a file sets both `everySec` and `at`, the interval wins and the times are ignored (Night Shift
warns about it).

| Wanted | Settings |
| --- | --- |
| Every day at 9:00 | At 09:00 |
| Weekdays at 9:00 | At 09:00, On days mon to fri |
| The 1st and 15th of every month at 8:00 | At 08:00, On days of the month 1 and 15 |
| The last day of every month at 17:00 | At 17:00, On days of the month Last |
| Every year on 1 January at 6:00 | At 06:00, On days of the month 1, In months jan |
| The first day of each quarter | At 09:00, On days of the month 1, In months jan, apr, jul, oct |
| Friday the 13th | At 12:00, On days fri, On days of the month 13 |

Times are the machine's local time. A day a month doesn't have (31 in April, 29 to 31 in
February) is skipped that month, not moved: use **Last** for the end of every month. **In months**
without a day of the month runs on every day of those months, so for once a year pick a day of the
month too. If Night Shift was closed when one or more runs fell due, the trigger runs once when it
starts again, not once per missed run. If the connection it reads can't be reached at its time, it is
tried again after a minute, then less often (up to every 15 minutes), until it can.

- Without a tool, each firing makes one item, titled by **Item title** (`title`).
- With a read **tool** of a connection (**Connection to read**, **Read tool**, **Input**: a form of
  the tool's fields; to edit it raw, use the pipeline's **File** tab), it calls
  the tool, takes the list at `items` (**List in the result**), keeps the results that pass
  `filter` (**Only results where**, a rule), and makes one item per result, titled by `title`.
  **Save from each result** (`save`) copies values onto the item.
- **Key** (`key`, a template over the result row such as `{{number}}` or `{{html_url}}`; **Item title**
  reads the result row the same way): one open item per key, so the same thing is never
  worked on twice at once. A result with nothing for the key is left out, and Home says so. When a key
  comes up again after its item ended, `repeat` decides:
  - **Make a new item after a cooldown** (`cooldown`, after `cooldownMin` minutes, default 60);
  - **Ask me** (`needs-you`): the new item waits in Needs you for Run or Skip.

The `stuck-prs` sample is a schedule: weekdays at 9:00, `list_prs`, keep
`mergeable == 'CONFLICTING'`, key `{{ref}}`, a cooldown of a day. The `weekly-digest` sample is a
schedule with no tool: Fridays at 16:00 it makes one item.

To have AI make the items, use **AI on a schedule** (below).

#### AI on a schedule

`kind: ai` (**AI on a schedule**) runs on the same timing as [On a schedule](#on-a-schedule):
**Repeat** (**Every…** or **At set times**, with days, days of the month and months). When it fires, it asks AI the **Prompt**
(`prompt`) and turns the answer into zero or more items. Use it when a pipeline should start from
content AI makes, not from something outside.

- **Prompt**: what to make each time, e.g. "Three short blog post ideas about {{day}}'s release
  notes". `{{date}}`, `{{day}}` and `{{time}}` fill in when it runs. Night Shift also gives the AI
  the titles of up to 30 items this trigger made in the last 30 days, and asks it not to repeat them.
- The AI answers with a list. Each row becomes one item: its title, its body and the **Fields each
  item gets** (`writes`) under their names. Later steps read them as `{{field}}`. The row itself is
  the item's `data`.
- **Most items each time** (`perRun`, 1 to 50, default 5) caps one run. So does the space left under
  **Most items at once**. When the pipeline is full, the trigger waits and runs once when there is
  space, without calling AI.
- **Key**, **Item title** and **When a key comes up again after its item ended** (with **Cooldown
  (minutes)**) work as for schedules, reading the answer row. A key on a field you ask for (add a
  `slug` field and use `{{slug}}`) catches repeats better than the title.
- **Model class** (`modelClass`), **Try this model first** (`model`) and **Only this model**
  (`modelOnly`) work as for AI steps (see [Which model does a step](#which-model-does-a-step)).
  Automatic is **Building**. Its cost is recorded against the pipeline, and the pipeline, project,
  provider and app budgets apply.
- While a provider is paused at its usage limit or isn't answering and no other model of the class can
  stand in, or a budget is used up, the run waits and happens once when it lifts. The Inspector shows "Waiting: …". Any other failure shows on the trigger, and
  it tries again at its next time.
- If the pipeline is paused or stopped while the AI is answering, it makes nothing, but the call is
  already paid for.
- It answers from the prompt alone, with no connections or web. To look things up, wire it into an
  AI Work or Decide step with **Can read**.
- **Check now** makes a real, paid AI call. **Run a test item…** makes the item you type and calls
  no AI. **Run again** on an item it made runs it again with the same fields and calls no AI.
- Its items can't be replied to or reacted to: there is no source.
- It ignores **Connection to read** and the other read settings; the pipeline check warns if they
  are set. It also warns when there is no key, or when it runs more often than every 15 minutes.

```yaml
triggers:
  - id: ideas
    kind: ai
    at: ["08:00"]
    days: [mon, tue, wed, thu, fri]
    prompt: "Three short blog post ideas about {{day}}'s release notes"
    writes: { topic: text, slug: text }
    key: "{{slug}}"
    repeat: { mode: cooldown, cooldownMin: 43200 }   # 30 days
```

Wire `ideas` to an AI Work step that writes the post from `{{topic}}`.

#### Echo guard: a pipeline never feeds itself

A trigger skips anything its own pipeline's actions made: an issue it created, a comment or reply
it posted, a file it wrote, appended to, moved or copied into a watched folder. So a folder
pipeline can write its output into the folder it watches without taking it in again, and needs no
`exclude` for it.

Another pipeline's trigger **does** see it. That is how work is handed on: a Slack pipeline that
creates GitHub issues feeds a GitHub pipeline watching for them; one pipeline writes files into a
folder another watches.
Once another pipeline has taken it in (made an item from it), it is no longer an echo: the pipeline
that made it takes it like any other work when its trigger finds it. That is how an issue a pipeline
split off and sent back through triage (SDLC 2's parts going back to SDLC 1) reaches it again.
The exception is a reply in a Slack thread: a thread the bot has answered doesn't start work in any
pipeline until someone asks again (see **Slack threads are answered once** above).

### Step kinds

Every step, of any kind, can have a **Description** (`description`, up to 500 characters): a
sentence on what it does, shown when you hover over the step on the canvas. Leave it out and AI
writes one after you save (see [Describe a step](#the-canvas)). Give each step you write in a file
a one-sentence `description`. Triggers can have a **Description** too (`description`, up to 500
characters, shown when you hover over the trigger); AI doesn't write one for triggers. Without a
description, the canvas shows text made from the settings, such as "Watches github for items
matching: repo:org/app label:ready. Checks every 5 minutes."

Every step and trigger can also have a **Customization note** (`customizationNote`, up to 2,000
characters): your own note on how it differs from the sample it came from. See
[Note what you customized](#the-canvas). An older Night Shift rejects a file that has this key.

#### Decide: deciding which way an item goes

A Decide step picks one of its outputs: triage (bug or question?), a yes/no, a
threshold, any choice of way. In a pipeline file it is `kind: decision`.
**Decides by** (`method`):

- **AI** (`ai`): a **Prompt** asks the AI to choose among the **Outputs**, and to fill any
  **Fields it writes** (a severity, a duplicate's ref). Give it **Connections it may read** to
  let it look things up first (search open issues, read a ticket). An AI that can't decide brings
  the item to you to pick. Its **Try this model first** list shows language models (decision makers
  such as Jev can't write the reason this asks for).
- **AI Decision Maker** (`decider`): a decision maker, a classifier such as TypeSafe.ai's Jev,
  picks one of the **Outputs**. Give it a short **Question** (`prompt`, e.g. `Is {{title}} a bug
  report?`); the outputs are its choices and the item's fields are its context. Its **Model class** is **Decisions** unless
  you pick another, and its **Try this model first** list shows decision makers (models tagged
  `decide`) and models that can answer such a question. It is quick and cheap, but it only picks:
  it gives no reason, writes no fields and reads no connections. It always picks an output, so it
  never brings the item to you to pick; if the call fails, the step takes its `error` output.
- **Rules** (`rule`): a list of **Rules** (`{if, then}`); the first that holds picks its output,
  otherwise **Otherwise** (`else`). No AI, no cost. **Fields at this step** lists the fields the
  item can have there: its own, the `data` this pipeline's triggers bring (for GitHub,
  `data.labels` and the rest) and what earlier steps write.
- **Code** (`code`): a **Function** from an installed module, or a **Script (.mjs)** file. It gets
  the **Fields it reads** (`reads`) and returns an output and fields. A script runs in a separate,
  sandboxed process: it reads the fields on stdin and prints `{output, fields}`, may read only its
  own file, has no network and none of the app's environment, and is stopped after `timeoutSec`
  (default 30). The file must be on this computer, not on a network share; a path that isn't full is
  looked for in the Night Shift home.

There is no separate if or gate step: a rule Decide step is the gate.

#### AI Work: making something with AI

An AI Work step makes something and writes nothing outside its workspace. In a pipeline file it
is `kind: build`. **Mode** (`mode`):

- **One AI answer** (`text`): one AI call with the **Prompt**; the answer goes into its
  **Fields it writes**, or `result`.
- **Agent run in a workspace** (`agent`): an AI agent works in a **Workspace**:
  - **A folder of its own** (`{type: folder}`), with Read, Glob, Grep, Edit and Write;
  - **A git worktree of a repo** (`{type: git, connector, repo?, branchPrefix?, branch?}`): see
    [Git workspaces](#git-workspaces-and-git-push);
  - **The repo's local checkout (read only)** (`{type: repo, connector, repo?}`): for steps that
    only look at the code, such as research or triage. It works in the repo's **Local checkout**
    from the pipeline's project (Projects → Settings), as it is, on whatever branch is checked out
    there: no worktree, no branch, no commits, and it never comes to Needs you for making no
    change. The **Code connection** and **Repo** work as for a git worktree (the step's **Repo**,
    else the item's `data.repo`, else the project's first repo); the repo needs at least **Read**
    access in the project.
    - **Its scratch folder:** a folder of its own outside the repo (in Night Shift's data folder,
      `workspaces/<item>/<step>`), for notes, scripts and anything else it makes while it
      researches. Nothing in it is committed. Edit and Write reach only that folder, never the
      checkout, even if its **Tools it may use** lists them; a chat with it on an Ask me step
      follows the same rules. With Codex, the run works in the scratch folder and reads the
      checkout by its path, since Codex's sandbox can't keep its own folder read only.
    - **Default tools:** Read, Glob, Grep, Edit and Write (scratch folder only), and git status,
      diff, log, show and blame. The project's shell commands aren't added. To run a script it
      writes, list the command in its **Tools it may use** (for example `Bash(node:*)`); commands
      you list run in the checkout, so list only ones that don't change it.
    - **It writes** `result`, `session`, `workspace` (the checkout's folder), `repo` and `scratch`
      (its scratch folder).

  When the pipeline's project has **Every agent run works in a worktree** on, every agent run gets
  a git worktree whatever its **Workspace** says, except one that reads the repo's local checkout
  (see [Git workspaces](#git-workspaces-and-git-push)).

  **Fields it writes** (`writes`): the agent is told to end its reply with these fields, so the
  prompt needs only to say what goes in each. `result` is then the rest of its reply. If the fields
  are missing or the wrong shape, the same session is asked for them once more (its cost counts
  like any run); if that fails too, the step fails and is retried. Fields Night Shift fills in
  itself (such as `session`, or a worktree's `branch`) aren't asked for.

  **Tools it may use** (`tools`) replaces the default tools, e.g. `Bash(npm test:*)`.
  - On Claude Code, the step's tools and connections are all the agent gets (a step with no tools
    list of its own also gets the project's **Shell commands**): neither your own Claude Code settings nor the repo's `.claude/settings.json` are
    loaded, so a command you allowed there (such as `npx tsc`) is refused here until you list it.
    See [Accounts & models](#accounts--models).

  **Skills it may use** (`skills`): plugin skills the agent may use, from the plugins installed
  in Settings → **Plugins** (see [Plugins](#plugins)). Tick the skills it needs, or **Every
  installed skill** for a general-purpose step. In a pipeline file each entry is
  `plugin@marketplace:skill` (one skill), `plugin@marketplace` (all of a plugin's skills) or
  `all`; `plugin:skill` and `plugin` also work when only one marketplace has a plugin of that
  name. With none, the step gets no plugin skills.
  - Only the skills picked are loaded: each run gets a copy of the plugin holding just those
    skills and the plugin's folders of scripts and references (`scripts`, `lib`, `assets` and the
    like, and any the skill names), without its hooks, MCP servers, LSP servers, agents, commands,
    programs (`bin`) or settings.
  - A skill uses only the tools the step allows. If its instructions run `npm` or a script, list
    that command in **Tools it may use**.
  - Only **Claude Code** accounts can use skills so far. A step with skills runs only on a job
    chain entry that is a Claude Code account (others are skipped, "can't use plugin skills").
  - The run doesn't load the plugins and personal skills installed in your own Claude Code, or
    the repo's `.claude/skills`. Claude Code's built-in skills stay available.
  - A pick that isn't installed (or was uninstalled) is an error when the pipeline is checked,
    and the step fails if it is reached.
  - Chatting with the session on an Ask me step gets the same skills.

  **Asking the advisor:** when the **Advisor** job has a chain (see
  [Jobs and their chains](#jobs-and-their-chains)), every agent run also gets an `ask_advisor`
  tool: AI Work agent runs, and AI Decide steps or one-answer AI Work steps with **Connections it
  may read** (those run as agents too). A one-answer step with no connections, and chatting with
  a work session from its card, don't get it. The agent uses it to check an approach before committing to it, or when it's stuck; it
  sends a question and the context, and the Advisor job's model (never the step's own)
  answers. The advisor sees only what the agent sends and uses no tools. A run may ask it at most 5
  times. Each question shows on the item's timeline ("Build asked the advisor: …"), and its cost
  is counted like any other AI call. With no Advisor chain, runs have no such tool. Nor does a step
  whose **Model class** is **Advisor**: it is that model already.

  **Making pictures:** any agent can draw by writing an SVG or running code. When the **Images** job
  has a chain of its own with an account that generates pictures (OpenAI or Gemini), an AI Work
  agent run also gets a `make_image` tool. The agent sends a description, a file name and a shape
  (square, landscape or portrait), the Images job's image model makes the picture, and Night Shift
  saves it in the run's folder (its worktree, or the scratch folder when it reads a repo).
  - It goes with a run that may write files: a step whose **Tools it may use** has neither `Write`
    nor `Edit` doesn't get it, nor does a one-answer step or an AI Decide step.
  - Asking again for the same file name replaces the picture the run made. Any other file is left
    alone, and the new one gets a number (`cover-2.png`).
  - At most 10 a run, failed ones included. Each shows on the item's timeline ("Build made an image
    with …"), and its cost counts toward budgets as the Images job's. When no model of the job can be
    used (a usage limit, an outage, a full budget) the agent is told so, and carries on without the picture.
  - In a worktree, pictures are committed with the rest of the work.
  - To use a picture in a later step, have the step write its path in one of the **Fields it
    writes**. No built-in action attaches a file to a message yet.

An AI Work step leaves by `done`. It can also have **Extra outputs**: an agent picks one by ending with a
line `OUTPUT: <name>`.

When an AI Work step is reached again (a rework loop, an Ask me's `changes` drawn back to it), an
agent run resumes the same session in the same workspace, with your note as `{{feedback}}`. With no new
note since it last ran, it gets its own prompt instead.

#### Action: one write

An action is the only kind of step that writes. **Does**:

- **Call a connection's tool:** **Connection**, a write **Tool** and its **Input**, a form made from
  the tool's fields (see [Forms, not JSON](#forms-not-json); type `{{` or press **Insert field** to
  use a field from the item or an earlier step). **Save from the result** keeps values from what the tool returned, e.g. `{pr: ref,
  pr_url: url}` after `create_pr`.
- **Reply to source** (`function: reply-to-source`): answers wherever the item came from, with
  **Reply text**: in the Slack thread, as a reply to the Discord message, as a comment on the GitHub issue, or on the Freshdesk ticket.
  One pipeline fed by several triggers can reply without checking the source first. It's allowed
  only when every trigger that can reach it can be replied to (not after a schedule or an AI trigger).
- **React to source** (`function: react-to-source`): puts an emoji reaction on the message that
  asked (not after a schedule or an AI trigger): in Discord, the message the item is; in Slack, the message the item was taken in for (the thread's first message, or a later
  @mention that started a new item). The bot's own reactions never start work, even with a
  trigger's **When this emoji is added** set to the same emoji. **Emoji** is its name without colons, e.g. `eyes` or `white_check_mark` (templates fill in fields).
  Discord takes the common names, the emoji itself (`👀`), and a server's own emoji as `name:ID`; the bot needs **Add Reactions** there.
  Tick **Take it away instead** (`remove: true`) to remove the bot's reaction with that emoji,
  e.g. take `eyes` away once the work is done. In the file: `input: {emoji: eyes}` or
  `input: {emoji: eyes, remove: true}`. Adding an emoji that's already there, or taking away one
  that isn't, is fine. It's allowed only when every trigger that can reach it is a Slack or Discord trigger.
- **Push the AI work branch** (`function: git-push`): see
  [Git workspaces](#git-workspaces-and-git-push).
- **Mark blocked** (`function: mark-blocked`): for an item a GitHub or Azure DevOps trigger took. It
  reads the issue's blocked-by links; if any blocker is still open it marks the item as blocked
  and leaves by **blocked**, otherwise by **not blocked**. The item ends there (done, outcome
  `<step> → blocked`), and its trigger runs the issue again as a new item once every blocker is
  closed (see [Blocked items](#blocked-items)). **Blocked by (optional)** (`input: {on: ...}`)
  lists issues (templates allowed, e.g. `{{blockers}}`) to link as blocking this one first; left
  empty, it uses the links as they are. Cancelling the item takes the links it added off again. On
  any other item the step takes its error output; on a test item it takes **blocked** and marks
  nothing.
- **Write to the project log** (`function: project-log`): adds an entry to the log of the project
  the pipeline is in (see [Projects](#projects)). **Text** (`input: {text: "Done: {{title}} {{url}}"}`,
  required) and **Title (optional)** (`title`) are filled in from the item's fields like a notice.
  **Level** (`level`: `info`, `success`, `warning` or `error`; the default is info) sets the badge
  the Log shows. Text is cut at 20,000 characters and the title at 300, secret values are
  replaced by `[secret]`, and the Log shows it as plain text, never Markdown. Nothing leaves your
  PC, so it needs no Ask me, and the pipeline check doesn't warn about public-repo text reaching
  it. A test item writes too (its entries are tagged "test"). **Cancel** doesn't undo it: the log is history.
  A text that comes out empty fails the step.
- **Open pull requests** (`function: open-prs`): opens a pull request in every repo the item's last
  `git-push` pushed. **Title** (`title`, required) and **Description** (`body`) are filled in from the
  item's fields. **Closes (optional)** (`closes`, such as `{{ref}}`): the pull request that merges last
  says it closes that issue, and the others say they're part of it. **Open as drafts** (`draft: true`);
  off, one that is already open as a draft is marked ready. One that's already open from the branch is
  used as it is. Writes `prs` (the list, each with `repo`, `ref`, `url` and `branch`), `pr` and
  `pr_url` (the one in the repo the work started in), `pr_count`, and `pr_list` (their links, in one
  text). With more than one, it turns off auto-merge where it was on, as they have to merge in order.
  Needs **Open PR** in each repo.
- **Close the pull requests** (`function: close-prs`): closes the open pull requests from **Branch**
  (`branch`, such as `sdlc/issue-{{data.number}}`) and from its branches in the project's other repos,
  with an optional **Comment** (`comment`). **Delete the branches too** (`deleteBranches: true`) deletes
  them. **Repo it started in** (`repo`) is the item's own repo when left out.
- **Cancel other items for this reference** (`function: cancel-items-for-ref`): cancels every
  other open item of the pipeline's project that came from the same source reference (case
  ignored; items that only link to it are left alone), in any of its pipelines, as if you'd
  cancelled each one (each with its own undo; commits on a shared branch are kept). **Reference
  (optional)** (`input: {ref: ...}`, templates allowed) picks another reference; empty, it's this
  item's own source, such as its GitHub issue. The item running it is never cancelled, and done or
  already cancelled items are left alone. It waits until those items have finished undoing, so the
  steps after it can't be undone by them, then writes `cancelled` (the item ids) and leaves by
  `done`. Use it to start an issue over: a trigger on a "reset" label, then this
  step, then actions that delete the shared branch, close its pull request and take the labels off.
- **Look up Night Shift's work** (`function: work-status`): reads what the pipeline's own project has
  done, is doing and has queued, and writes it to `work_status`, for a step that answers questions
  or writes a report. It changes nothing. **About (optional)** (`about`, usually `{{body}}`) is the
  question to look things up for: items it names by reference (`#12`, `owner/repo#12`), by work item
  id or by words in their title come first, with their latest steps, however old they are.
  **Finished in the last (days)** (`days`, default 14) says how far back ended items go.
  `work_status` holds `counts`, `asked_about`, `being_worked_on`, `queued`, `in_progress_waiting`,
  `waiting_for_the_owner`, `recently_ended` (at most 30) and `pipelines`, each with its state and, in
  `not_taken_in_yet`, what its triggers found but left at the source because it is at its **Most items at once**.
  Each item has its title, link, state, pipeline, step, times, why it failed or waits, and what it
  made (pull requests, issues). Never in it: other projects, test items, the text of items, AI output,
  the questions asked of you, costs, and the items of any pipeline that has this step itself (a
  status bot's own questions). Fields read as JSON in a prompt: `{{work_status}}`, or a part such as
  `{{work_status.counts}}`.
- A function from an installed module.

An action leaves by `done` (Mark blocked: by `blocked` or `not blocked`). **Rules** can pick another output from its result (for example
`created` or `similar exists`); list those under **Outputs**.

What an action makes is recorded on the item, so **Cancel** can undo it (a GitHub issue is closed,
a pull request closed, a comment deleted, a label it added taken off, a Slack reply or reaction removed, a Discord reply or a notice its bot posted deleted or reaction removed, a Freshdesk note removed, a pushed
branch deleted, a folder write restored). A file someone has changed since is left as it is, and so is a
branch that got newer commits than the item's own; the timeline says so. That includes a change whose answer never came back, or that
Night Shift was stopped in the middle of: an edit, an assignment, a pull request, a pushed branch.
What can't be undone (a sent email, a merged pull request, a label removed) is listed in the Cancel
dialog and, after the cancel, on the timeline as **Not undone**.

**Notices are actions.** To tell a channel or a person something, add an action that calls a
`send` tool: `discord` (its **Channel**, posted by the connection's bot, or with none chosen the channel its
webhook belongs to; see [Posting to Discord](#posting-to-discord)), `email` (to the connector's fixed recipients), `slack` (its `channel`, picked from the same channel list as a Slack trigger's **Channels**, or
the connector's default channel), `webhook` (Teams, Slack or Discord incoming webhooks, any JSON
endpoint). Its input is `{text, title?}`, and `channel` for Discord and Slack, with templates, e.g.
`{text: "Done: {{title}} {{url}}"}`. Draw it from whatever output should announce it. To keep a record
inside Night Shift instead, use **Write to the project log**, which takes the same `{text, title?}`.

#### Monitor: waiting on something outside

A monitor calls a read tool every **Check every (seconds)** (`everySec`, default 600, at least
10) until one of its **Rules** picks an output. The item waits there meanwhile. For example a pull
request: `connector: github`, `tool: get_pr`, `input: {ref: "{{pr}}"}`, and rules
`result.state == 'MERGED'` → `merged`, `result.state == 'CLOSED'` → `closed`.

**Watches** picks what it checks: **What a connection's tool reads**, as above, or **Watch the pull
requests** (`function: watch-prs`), which follows all the pull requests of work that spans several
repos, and works the same for one. Give it the shared **Branch** (`branch`), and it finds them in the
project's repos that have at least **Open PR** access; left empty, it watches the ones the item opened
with **Open pull requests**. Its `result` is what `get_pr` gives (without the description) for the pull
request to act on now:

- one that was closed without merging while others are open or have merged (`partial` is then true);
- else one that has conflicts, failing checks or is a draft or behind its base;
- else one that still waits (for its checks, say);
- else, when all of them can merge, the next one to merge: the other repos' first, the one in the repo the
  work started in last.

It also has `repo`, `ready` (all can merge, and this one is next and hasn't auto-merge on), `count`,
`partial`, `left` (how many are open), `merged` (the ones that have merged) and `progress` (where they stand, in
words; empty for one pull request). `state` is `MERGED` only once all are in. A commit that has had
no checks at all for 10 minutes counts as passing. So `result.ready` → `ok` is the rule to merge on, and
saving `pr: ref` makes `{{pr}}` the one to act on.

#### Ask me: asking you

An Ask me puts a **Question** to you (templates fill in fields); its **Choices (its outputs)**
are the buttons you get, and the one you press is the way it goes on. Your note becomes
`{{feedback}}`. Questions always go to the app's owner (you): they show in Needs you, you get a
Windows notification, and, if set in Settings → App → **Also message me**, a message too.

- **Also ask on the issue** (`onSource`, for items from a GitHub trigger): posts the question as a
  comment on the issue or pull request the item came from, so it can be answered in either place.
  The item stays in Needs you until one of them answers it.
  - **On GitHub:** the first reply after the question by someone who can **write** to the repo
    (write, maintain or admin access) is the answer. Comments by anyone else are ignored, on public
    and private repos alike: strangers, past contributors, and collaborators or organization members
    with only read or triage access. Bots never count, whatever access they have. To let someone answer, give them write access to the repo.
    Night Shift's own comments never count. (Anything else that comments with your own account, such
    as a script or Night Shift on another PC, looks like you and can be taken as the answer.)
  - With one choice, the whole comment becomes `{{feedback}}`. With several, the comment must start
    with the choice (`try again`, or `try again: the token is fixed`); the rest is the note. A reply
    that starts with none is noted on the timeline and the question stays open.
  - **In Needs you:** press a choice as usual. The answer and its note are posted on the issue too, for
    the record.
  - Replies are read about once a minute for the first hour, then every 5 minutes, while the pipeline is running. If GitHub can't be reached,
    the card and the timeline say so and it tries again every 5 minutes, first looking for the question so it isn't posted
    twice; you can still answer in the app.
  - Test items ask only in the app. Cancelling an item leaves the question and answer it posted on the issue.
- **Checklist** (`checklist`): lines for you to tick.
- **Chat with an AI work session** (`session`): names an AI Work agent step, so the card can chat
  with its session, open it in Claude Code, open its folder and launch a preview.
- **Preview** (`preview: {command, args}`, in the file or with **Edit as JSON**): a program and
  its arguments, run in the work's folder when you press **Launch preview**, never through a
  shell.
- **Questions from field** (`questions`): names a field of type `questions` that an AI step
  wrote (a list of `{question, options, multiple?}`; give the AI step that field in **Fields it
  writes** with the type `questions`). Each question shows as a row of option buttons. Questions
  with fewer than two options are dropped, and if the field can't be read the card is asked
  without them. Pick one option per question (or any number when `multiple` is true), or
  **Other…** for your own words. Your picks reach later steps as `{{answers}}` (a list of
  `{question, answer}`) and are added to `{{feedback}}` as `<question>`, a new line and
  `→ <answer>`, one block per question, followed by your note.
- **When every question is answered, go on by** (`goOn`): one of the step's outputs. Once every
  question has an answer the card shows "Going on by **<output>** in 5 s" with **Wait**. The
  countdown starts again after each change, pauses while you type in the card, and starts over while
  the card isn't in view (scrolled away, or the window hidden or behind). **Wait** stops
  it until you change an answer. Without it, nothing goes on by itself; you press an output
  button, and the answers given so far go with it.

For example: an AI Work step "Spec" writes `questions: questions` ("open questions, each with
options"). An Ask me "Review spec" has `questions: questions`, `goOn: build` and outputs `build`,
`changes` and `drop`. The "build" AI Work step's prompt includes `{{feedback}}`, so it reads your
answers.

A "Check it" Ask me after an AI Work step, with `approved`, `changes` and `drop`, is how you review work
before it goes out: wire `changes` back to the AI Work step, `approved` on to the push or reply.

#### Join and Wait

- **Join** waits for branches and goes on as one. **Waits for** (`join`): **The branches still
  running** (`active`, the default) or **Every incoming line** (`all`); in `all` mode, when a branch
  can no longer arrive because it went another way, the Join takes its `incomplete` output instead of
  `done`. When every branch of an item waits at Joins that lead to each other, none can go on: it comes
  to Needs you, where `done` goes on with the lines that arrived. The checker warns about such Joins.
- **If a branch fails** (`onFailure`): **Stop the others** (`stop`, the default) or **Let the others
  finish** (`continue`). See [When a branch into a Join fails](#when-a-branch-into-a-join-fails).
- **Wait** delays the item: **Wait (seconds)** (`waitSec`), or **Or until** (`until`) a time or a
  field holding one.

#### When a branch into a Join fails

A Join can't complete without a branch that failed. So once a step fails for good (after its retries),
the other branches on their way to the same Join stop, and the failed step's `error` line is followed
**once**, even when an outage makes them all fail.

- **What stops:** a branch waiting for a retry, a check or an answer ends there, and one already at the
  Join is dropped. An AI step is stopped at once. An action that's under way finishes and is kept, and
  its branch goes no further.
- **In the `error` path,** `{{error_step}}` is the step that failed, `{{error}}` is why, and
  `{{error_branches}}` says what became of the others: which stopped, which had finished.
- **With no `error` line,** the item comes to Needs you once. Until you answer, the other branches
  start nothing new; the item says what they wait for. **Retry** lets them go on, **Stop branch** stops
  them too.
- **An `error` line that leads on to the same Join** has dealt with the failure, so nothing stops. Draw
  it that way when a step may fail without spoiling the rest.
- **Trying again:** **Retry** on the failed item, or **Retry from…** the step that failed, puts the
  stopped branches back where they were. One that had finished doesn't run again.
- **Let the others finish** goes on without the failed branch: the others reach the Join, and each
  failed step follows its own `error` line.

Branches that don't lead to that Join carry on either way.

### Lines, branches and loops

- A line is `{from, output?, to}`. Leave `output` out for a trigger or a step with one output.
- **Sub-pipelines** are listed under the pipeline's `subpipelines:` as `{id, name}` (plus `x`, `y`).
  A line to a sub-pipeline's id sends that output there; a line from its id (no `output`) is where it
  leads. Items run as if each line to a sub-pipeline went straight to the step(s) it leads to; one
  nothing is sent to never runs. See [Sub-pipelines](#sub-pipelines).

  ```yaml
  subpipelines:
    - { id: on-error, name: On error }
  edges:
    - { from: triage, output: error, to: on-error }
    - { from: implement, output: error, to: on-error }
    - { from: on-error, to: summarize-error }
  ```
- **Fan-out:** an output drawn to several steps starts a branch for each, side by side. Two
  branches that can run at the same time may not write the same field; the checker flags it and the
  pipeline can't start until it's fixed.
- **Loops are allowed:** a rework loop (Ask me `changes` → AI Work), or a Decide step that runs again.
  Night Shift counts each step's **visits** in a run, and a rule Decide step reads them to end a loop:
  `visits('implement') < 3` → `again`, otherwise → `visit limit exceeded`, drawn to an Ask me.
  There are no built-in loop caps; you design the limit. The checker warns about a loop with AI in it
  that no Ask me and no `visits()` rule can end.

### How many items at once

**Most items at once** (`maxItems`, with nothing selected on the canvas) is the most items one
pipeline works on at the same time. Left empty, there is no limit. Items
taken in beyond it wait before their next step, oldest first, and their page says "Waiting its turn".
An item that needs you, or that waits for a worktree or branch another item holds, gives its place to
the next one.

A GitHub trigger's **Sort** sets the order items are taken in. With **Most items at once**, items
there is no room for stay at GitHub and are sorted again at every check, so a new urgent issue is taken
ahead of older ones that were left. Without it, every match is taken on the first check and **Sort**
only orders items within a check: a later urgent issue waits behind ones already taken. For strict
priority order, set **Most items at once**.

- **What counts:** an item from when its first step starts until it ends, including while it is in a
  Wait step, between a monitor's checks, or between retries. Side-by-side branches count as one item.
- **What doesn't:** an item that can't go on until you act: an Ask me, a question, an approval, a
  failed step in Needs you, or a pause before a step. Its place goes to the next item. (An item with
  another branch still going counts.) Once you answer, it goes on when there is a free place, ahead
  of items that haven't started.
- **Triggers take only what there's space for.** Anything more stays at the source, not yet an item,
  and is found again once there is space, so work someone else has done or taken by then (it no
  longer matches the trigger) is never started. While the items under way plus those waiting a place
  reach the limit, the trigger isn't checked and the canvas shows **waiting for space** above it.
  Once there's space, a trigger that left work behind is checked again within half a minute or so.
- **Some triggers still take everything in,** and what's over the limit waits: Slack with **Live
  updates** connected (a mention is heard only once), a schedule with no read tool, and a schedule
  with a read tool but no **Key**. Those items aren't checked again before they start.
- Slack without live updates only looks back its connection's **Look back (hours)**, and a script
  connection must print its items every time: what either doesn't return again is missed.
- **Start now** skips the wait, so it can take the pipeline over its limit; that item counts.
  Test items neither wait nor count.
- A change to it takes effect at once. Lowering it stops nothing that is under way.

To limit steps across all pipelines, use **Steps at once** (Settings → App).

### Errors, questions and restarts

- **Retries:** a failing step waits and runs again: the step's `retries` if set, else the
  pipeline's **Retries** (default 60 then 600 seconds). After the last, it takes its `error`
  output, with the reason in `{{error}}`. An empty list means no retries.
- **Errors a retry can't fix** skip the retries and take `error` at once: a setting that's missing, a
  text that came out empty, a tool or connection that isn't there, input the tool refuses, access the
  project doesn't give, or a pull request from a branch with no commits the base doesn't have.
- **A rate limit or an outage is not a failure.** A step that meets a rate limit waits until the service
  takes calls again. When a service can't be reached, the step looks again after a minute, then every 5
  minutes, for up to 2 hours, then takes `error`. Neither uses a retry, and the item says what it's waiting for.
  The same goes for pushing to and fetching from the git remote.
- **An address that can't be found** uses the ordinary retries when the connection hasn't worked since you
  last saved its settings. The error says to check its address.
- **A write that got no answer** (a timeout, a dropped connection) may or may not have happened, so it
  is not tried again by itself: the step takes `error` at once and says so. Check, then choose
  **Retry**. Writes that are harmless to repeat, such as adding a label or closing an issue, are tried
  again.
- **Stopping a step** (Cancel, or another branch failing) ends what it's reading at once. A write that's
  under way finishes, so it's known whether it happened.
- **A step that hangs** is ended after 2 hours. An AI Work step has its AI account's own time limit.
- **In the `error` path:** `{{error}}` is why the step failed, `{{error_step}}` its name, and
  `{{error_branches}}` what became of the other branches into its Join (empty when there were none).
- **GitHub's reason:** a failed GitHub call shows the reason GitHub gave, e.g. "Validation Failed
  (No commits between main and night-shift/12-fix)", not just "Validation Failed".
- **An AI provider that's down** (it answers with a server error, or can't be reached) is left alone for a
  minute, then for 5 minutes at a time while it stays down. Meanwhile the next account in the job's chain
  does the work: a question or picture right away, and an agent run by handing its session over. With
  no other account to use, the step waits without using a retry, and takes `error` after 2 hours. A question
  or run that hits its account's time limit is an ordinary failure, not an outage.
- A provider that is out of quota, signed out, paused or held by a budget is **not** a failure:
  the step waits and tries again later without using a retry. When every account is paused, the
  step waits until the soonest reset and then starts as if for the first time, with its own prompt.
- **Unwired `error`:** the item comes to Needs you (**Retry** or **Stop branch**).
- **Questions always come to you:** an Ask me, an AI Decide step that couldn't decide, a module
  function's question. Only a function or script that returns the output `needs you` itself
  follows a wired `needs you` line.
- **Restarts:** steps that were running carry on by themselves at the next start, whether you quit,
  Night Shift updated or it crashed. The item's history says so.
  - An agent **AI Work** step resumes its session in the same folder or worktree, with any feedback
    or note it was being sent. If the session can't be found, it starts again with its own prompt.
  - A text AI Work step, a **Decide** step, a **monitor** and an action whose tool only reads run
    again. So do **Open pull requests**, **Mark blocked**, **React to source**, **Write to the
    project log** and **Cancel other items for this reference**.
  - Any other action asks **Retry** or **Stop branch**, because it may already have happened. This
    includes **Reply to source**, **Push the AI work branch**, **Close the pull requests** and
    module functions.
  - After three crashes in a row during the same step, it asks instead of starting it again.
    Quitting and updating don't count.
  - Steps that were waiting or paused, and questions in Needs you, stay as they were. A stopped or
    paused pipeline's steps wait until you start or resume it.
- **Retry from…** (item page, `/retry <work id> <step>`, `ns work retry-from`): after you fix the
  pipeline, a failed or stuck item carries on as the same item from the step where it stopped or an
  earlier step it ran, on the pipeline as it is now. Its worktree, AI sessions, fields, links and
  visit counts stay, and its open questions are withdrawn. An AI Work step resumes its saved session
  with its (new) prompt and your note. If you pick an earlier step, the item's branches are replaced
  by one new branch there. A step whose id was renamed starts fresh (no session or worktree carried
  over), and fields a changed earlier step would now write may be missing. Rules see the old visit
  counts. Steps after the start step run again, so actions that write may write twice. A branch waiting
  at a step the pipeline no longer has is ended.

### AI steps: prompts, grants and models

- **Prompt:** say what to decide or make, and use `{{field}}` for the item's text (type `{{` to pick one). The fields are
  also given to the AI as marked, untrusted data.
- **Connections it may read** (`grants`): read only, whatever the file says. A step with grants
  runs as an agent with only those connections' read tools, so it costs an agent run rather than
  a single answer.
- **Model class**, **Try this model first** and **Only this model**: see below.

#### Which model does a step

An AI step names a **Model class** rather than a model: one of the jobs in Settings → **AI**. The
step uses that job's chain, so when one account is at its limit, signed out or down, the next takes over
(see [Jobs and their chains](#jobs-and-their-chains)).

- **Model class** (`modelClass`): **Automatic** (left out) goes by the kind of step, and names the
  class it uses:

  | Step | Automatic is |
  |---|---|
  | AI Work, one answer or an agent | **Building** (`build`) |
  | AI Decide by **AI** | **Reading new items** (`understand`) |
  | AI Decide by **AI** with **Connections it may read** (it runs as an agent) | **Reading new items** (`understand`), or **Building** (`build`) when no account in that chain can do agent runs |
  | AI Decide by **AI Decision Maker** | **Decisions** (`decide`) |
  | AI trigger | **Building** (`build`) |

  Pick another to have a different job's models do it: **Quick answers** (`quick`) for a small task,
  **Advisor** (`advisor`) for one that needs your most capable model. The class's chain is shown
  under the list. A class that can't do the step is greyed out with the reason, for example when
  none of its models can run as an agent.
  - **Decisions** is offered only on an AI Decision Maker step. Its models are often classifiers,
    which need the question put the way that step puts it. Elsewhere it's an error in the pipeline
    check.
  - **Advisor** needs a chain of its own first. Without one, and for a class you turned off, the
    pipeline check gives an error, unless the step has a model to try first.
  - **Images** (`image`) is for steps that draw. The step's own work goes to the first model in that
    chain that can do it. Models that only generate pictures are passed over, and after the chain
    come Building's models. The picture models are reached with the
    [`make_image` tool](#ai-work-making-something-with-ai).
  - The class covers the step's own AI calls, and chatting with its session on an Ask me. Asking the
    advisor, making a picture and summing up a session for another account keep their own jobs.
    Spend counts the step's calls under its class. Module functions have no class.
- **Try this model first** (`model`): one exact model, used before the class's. When it can't be
  used (a usage limit, a budget, signed out, not answering, no longer listed, unable to do the step), the class's
  chain takes over. **None: use the class's models** (`auto`) is the default. In a project that
  limits its AI accounts, a model of an account outside it is an error in the pipeline check.
  Grouped by AI provider, the list has every provider's models as
  its vendor lists them (the same lists as Settings → AI → **Accounts & models**, without the ones turned off), each provider headed by
  **"<provider>: its default model"**. An AI Work agent, or a step with **Connections it may read**,
  lists only models tagged `agent`. A value saved earlier that no provider lists any more stays
  in the list marked **(saved)**. In a pipeline file it's `auto`, a provider's id, or
  `<provider id>/<model>` (for example `my-claude/sonnet`, where `my-claude` is the id of a
  provider set up in Settings).
- **Only this model** (`modelOnly`), shown once you pick a model: never use the class's models. The
  step waits while the model's account is at a limit, over budget, signed out or not answering (up to
  2 hours), and fails when the model is gone.

### Git workspaces and `git-push`

An AI Work step with **Agent run in a workspace** and **A git worktree of a repo** works on code:

- **The connection** is the step's **Code connection**: a GitHub or Azure DevOps connection.
- **The repo** is the step's **Repo**, else the item's `data.repo` (from a GitHub or Azure DevOps trigger), else
  the first repo of the pipeline's project. It must be one of the project's repos, with its
  **Local checkout** set (Projects → Settings): the worktree is made from that checkout, which is
  never changed. **Repo** lists the project's repos to pick from (with no boundary on the project,
  you type it). Only an agent run has a workspace: saving a step set to **One AI answer** drops
  the one it had. A project with no repos can't make worktrees.
- **The branch** is `<Branch prefix><item id>-<title>`: the step's **Branch prefix**, else the
  project's **Branches start with**, else `night-shift/`. With a **Shared branch** set, it's that
  branch instead (see [Shared branches](#shared-branches)).
- **The project's boundary**, if it has one, applies (see
  [The project boundary](#the-project-boundary-its-workspace)): the repo must be in it at
  **Branch** or above; the worktree goes where its **Worktrees** settings say, waits while **At
  most open at once** are open, and runs its setup command first; the run gets its folders,
  variables and shell commands, and may change files only in the worktree and its **Read and
  write** folders. `git-push` needs **Push**.
- **Where the worktree goes:** a project with no boundary, or one whose **Where they're made** is
  **In the app's default folder**, puts it in the **Default worktree folder** (Settings → App),
  in a folder named after the project's id; with none set, in Night Shift's data folder.
- **The run** may read, edit and use git status, diff, log, add and commit, and never push.
  Connections it may read add read tools.
- **After the run**, Night Shift commits whatever is left. No change at all, or merge conflicts
  left in the worktree, come to Needs you. The no-change question quotes everything the run said:
  write an answer and the agent carries on in the same session with it (and you're asked again if
  it still changes nothing), or choose **Go on with no change** to take the step's output as it
  is. Answering a conflicts question checks again, so resolve them first. Otherwise the item gets `branch`, `base`, `repo`,
  `head`, `worktree`, `changed_repos`, `result` (the run's summary) and `session`.
- **Rework** resumes the same session in the same worktree, with `{{feedback}}`.
- **One worktree per item and repo:** a later agent step on the same repo works in the worktree an
  earlier step of the item made, on the same branch, rather than making another.
- **Other repos of the project:** when the change needs them, the agent can change those too (see
  [Work that changes several repos](#work-that-changes-several-repos)).
- **Required by the project:** with the project's **Every agent run works in a worktree** on
  (Projects → Settings → **Worktrees**), an agent AI Work step with no git workspace of its own
  gets one too: of the item's `data.repo`, else the project's first repo. A step that gets its
  worktree this way may end with no change and goes on (it doesn't come to Needs you). With no
  repos in the project, the pipeline check reports an error and such steps fail.
- **Clean-up:** the worktree is removed when the item is done or cancelled; one with uncommitted
  work is kept and noted on the timeline. Links in it to folders elsewhere (a `node_modules` that points
  at your checkout, say) are taken away without touching what they point to. Commits that were never
  pushed stay on their local branch, and a retry goes on from them instead of starting over. Files git ignores (build output, caches) don't count as
  uncommitted work and go with it, read-only ones and long paths too. The item's empty folders go too (its folder in the data
  folder's `workspaces`, and the emptied `<item>-<step>` folder in a project's worktree folder);
  a folder that holds files, such as a scratch folder with notes in it, is kept. Night Shift also
  sweeps up empty folders of earlier items now and then (and on Settings → App "clean up now"). A failed item's worktree is kept until you remove it,
  or for as long as the project's **Keep a failed item's worktree** says.
- **Programs left running:** before a worktree is removed (or a leftover folder at its place is
  cleared), Night Shift stops programs an agent left running from inside it, such as a local game
  server or client it started for a test and didn't stop, so the folder can be deleted. It does the
  same before a step starts working in a worktree (unless another branch of the item is working
  there), which also stops a setup command left running when Night Shift was closed or restarted. It finds them
  by a path inside the worktree on their command line (with their parent, when that is the same
  program and what started it has ended), and never stops Night Shift itself or a live agent run.
  The item's timeline notes how many it stopped.

**`git-push`** (an action, **Push the AI work branch**) pushes the branch of the latest AI Work step with a
git workspace (or a worktree the project required) in the item, never forcing. It writes `branch`, `head`, `repo` and `base` for the next steps, such
as **Open pull requests** or an action calling `create_pr` with `head: "{{branch}}"`. Cancelling the item deletes a branch the
push created. Pushing uses this PC's own git credentials, so the commits are yours.
Your repo's own git hooks don't run when Night Shift itself commits, merges or pushes, or in an AI step
whose only shell commands are git ones, since an agent may have changed them. Such a step run by Claude Code
also can't read files outside the repo through git (`git diff /dev/null <file>`, `git commit -F <file>`) or change
the `.git` folder. Have checks you rely on (tests, linting) run in the repo's CI, or as shell commands
of the agent. Files kept with Git LFS are uploaded all the same.
When the branch has no commits its base doesn't have (you chose **Go on with no change**, or a
worktree the project required changed nothing), there's nothing to push or open a pull request
for: `git-push` pushes nothing, the timeline says "nothing to push", and that branch of the item
ends there, without following any line. With no other branch still going, the item is done.

#### Work that changes several repos

An issue is filed in one repo, but its fix may belong in another, or in both. An AI Work agent in a
git worktree can change any of its project's repos, with nothing to set on the step:

- **Where:** only in a pipeline that has an **Open pull requests** step (`open-prs`), so no repo is pushed
  and then forgotten. In any other pipeline, agents change only the repo they start in.
- **Which repos:** the ones under **Code** in Projects → Settings that steps may go as far as **Open
  PR** in, with a **Local checkout**. That list is your approval: you aren't asked when an agent adds
  one. The agent can read the other repos in their local checkouts, but not change them.
- **Only when needed:** the agent starts with a worktree of one repo, as usual. When the change needs
  another, it calls its `add_repo` tool in the middle of the run, and Night Shift makes a worktree
  of that repo beside the first. The item's timeline says which repo was added. Repos the work doesn't
  touch get no worktree.
- **The branch** in an added repo has the same name as in the first. With a **Shared branch**, the first
  repo's name goes on the end (`sdlc/issue-12` becomes `sdlc/issue-12-my-game`), as the added repo
  may have an issue 12 of its own.
- **Setup:** the project's **Run after making one** command runs only in the repo the step starts in. For
  an added repo, set its own **Run after making a worktree** in the repo's panel. If that fails, the
  agent is told why and can ask for the repo again.
- **No change** means no change in any of them: a fix that is only in an added repo counts.
- **`git-push`** pushes the branch in every repo that changed. If one push fails, trying the step again
  pushes the rest. An added repo with no change gets no branch, and its worktree is removed.
- **Fields:** `changed_repos` is the list of repos changed, each with `repo`, `branch`, `base` and
  `head` (and `worktree`, from the agent). `repo`, `branch`, `base` and `head` are those of the repo
  the step started in, or, after `git-push`, of the first one pushed when that repo has no branch.
- **Pull requests:** **Open pull requests** opens one in each changed repo, and **Watch the pull requests**
  follows them as one, merging none until all can merge and the first repo's last (see
  [Monitor](#monitor-waiting-on-something-outside)). `create_pr` opens only one, in the repo its step
  names.
- **A later item on the same shared branch** (the next stage of an issue) starts with a worktree of every
  other repo that has an open pull request for it.
- **Later steps** of the item work in the same worktrees. **Cancelling** the item undoes its branches and
  commits in every repo, and clean-up removes all its worktrees.

#### Shared branches

Several items, in one pipeline or several, can take turns on one branch: for example one pipeline
writes a spec on `sdlc/issue-12`, the next builds the code on the same branch, and a third keeps its
pull request mergeable. Set the git workspace's **Shared branch** (`branch:` in the file) to a name
with fields, such as `sdlc/issue-{{data.number}}`:

- **Its name:** each `{{field}}` must hold a number or a plain word (letters, digits, `-` and `_`,
  up to 64), so text someone else wrote, like an issue title, can't shape it; anything else fails
  the step with a message saying which field. **Branch prefix** isn't used.
- **Where it starts:** from the branch on the remote when it's there (so it picks up what earlier
  items pushed), else from the repo's default branch. Each item checks it out under a local name of
  its own (`<branch>--<item id>`), and pushes to the shared name.
- **One item at a time:** while one item has a worktree of the branch, another item that needs it
  waits ("Waiting for sdlc/issue-12: item #40 (...) is working on it."), and goes on once it's
  free. After `git-push` pushes a shared branch, the worktree is removed (if nothing is left
  uncommitted) so the next item can take it; a later step of the same item makes it again from
  the remote. A folder found at its place without a checkout (something still running wrote
  there after it was removed) is cleared first; it isn't taken for the worktree.
- **No change** is counted from where the worktree started, not from the default branch.
- **Pushing:** if someone pushed to the branch meanwhile (a reviewer, another stage), `git-push`
  fetches it and merges it in, then pushes again; it never forces. If the merge conflicts, the
  step fails and says so.
- **Never the default branch:** a shared branch that comes out as the repo's default branch fails
  the step; agents never push to it directly.
- **Cancelling:** the item that first pushed the branch (it made it) deletes it when cancelled,
  but only while the branch is still at that item's own last push. If anyone else pushed to it
  since, it's kept, and the timeline says so. Any other item keeps its commits unless you tick
  **Revert them** (see **Cancel…** under [An item's page](#an-items-page)).
- **Which worktree `git-push` pushes:** the item's worktree that's still there, so a later AI Work
  step that took the branch again pushes its own work (and the worktrees of any repos its agents
  added).

**Following a pull request:** use a monitor on `get_pr`, or **Watch the pull requests** when the work may
span several repos (see Monitor above). **Merging** is a
`merge_pr` action; put an Ask me before it to approve each merge. `merge_pr` merges only when
the host allows it (checks, reviews and Azure DevOps branch policies as the repo requires), never a
draft, and only into the default branch. It then deletes the pull request's branch, unless that is in a
fork or has newer commits.

**Only the commit you checked.** `merge_pr` and `approve_pr` take an optional `sha`: the head commit the
check was about, at least its first 7 characters (`head` from `get_pr` or **Watch the pull requests**, saved
in a field). If someone pushed since, nothing is approved or merged and the step takes its `error` output.
`delete_branch` takes `sha` too, and keeps a branch that has moved on (`{deleted: null, kept, head}`).

### GitHub sign-in

The GitHub connector's **Sign-in** (`token`) is one of:

- **Use the GitHub CLI's sign-in (gh)** (`gh`, the default): work shows as you.
- **A token saved in Night Shift** (`secret`): a personal access token (fine-grained is best) in
  the connector's `token` secret.
- **A GitHub App (its own bot account)** (`app`): issues, comments and pull requests show as the
  app's bot (`<name>[bot]`), and it reaches only the repos and permissions it is installed with.
  Set **App ID** (`appId`) and paste the app's private key (.pem) as the `appKey` secret. The
  installation is found from the project's repos (or, in a project with no repos, from the app's
  only installation); set **Installation id** when the app is installed on several accounts. Projects
  that use the same installation share one connection to GitHub, so they also share its rate-limit pauses. The app needs Issues and Pull requests (read and write), Contents (read, or
  write to push) and Metadata (read); no webhook. Night Shift trades the key for short-lived
  tokens and renews them itself.

  **Making the app in the setup:** in the GitHub setup's **Sign in** step, choose **A GitHub App
  (its own bot account)**, then either **I have a GitHub App** (enter its **App ID** and paste its
  private key, or **Choose the .pem file…**) or **Walk me through making one**. The walkthrough
  asks who owns the app (**My account** or **An organization**, by its name) and the **App name**,
  then **Open GitHub with the app filled in** opens GitHub's "Register new GitHub App" page with
  that name, the permissions above and no webhook already set: click **Create GitHub App** there.
  It then shows where to copy the **App ID**, how to get the private key (**Generate a private
  key**, then **Choose the .pem file…** or paste it) and how to install the app on your repos
  (**Install App** → **Install** → **Only select repositories**). **Next** waits for the App ID
  and the key. For GitHub Enterprise, set **GitHub API address** under **More options** first,
  so the walkthrough opens your server.

Settings show only what the chosen **Sign-in** uses: **App ID**, **Installation id** and the
`appKey` secret only for a GitHub App, the `token` secret only for a saved token, neither for the
GitHub CLI's sign-in. A secret saved earlier for another sign-in stays listed, marked as not used,
so you can delete it.

  **Co-author credit:** pushes still use this PC's git credentials, so the commits stay yours.
  With a GitHub App connection, `git-push` first adds a `Co-authored-by:` line for the app's bot
  to each commit the remote doesn't have yet, so GitHub shows the app beside you. Author, committer
  and dates stay yours; commits already pushed are never reworded, so nothing is force-pushed. A
  branch with signed commits is left as it is, with a note in the item's log.

The connector's other settings: **Merge method** and, for GitHub Enterprise, **GitHub API
address**. That's all: a GitHub connection is one account, not a list of repos.

### Azure DevOps sign-in and settings

An Azure DevOps connection (`azure-devops`) is one organization: **Organization** (`organization`,
the name in `dev.azure.com/<name>`), or for Azure DevOps Server, **Server collection address**
(`serverUrl`, e.g. `https://devops.example.com/tfs/DefaultCollection`). Its **Sign-in** (`token`)
is one of:

- **A personal access token saved in Night Shift** (`secret`, the default): in the connector's
  `token` secret. Give it Work Items (read and write) and Code (read and write), and Code (status)
  to see branch policies. Work shows as you.
- **Use the Azure CLI's sign-in (az login)** (`az`): no token saved; work shows as you. Run
  `az login` once.
- **A service principal (a Microsoft Entra app)** (`app`): it acts as its own identity, with only
  the projects and permissions it is given. Set **Tenant id** (`tenantId`) and **Client id**
  (`clientId`) and paste its client secret as the `clientSecret` secret. Add it to the organization
  (Organization settings → Users) with Basic access first. Night Shift trades the secret for
  short-lived tokens itself.

Its other settings: **New work item type** (`workItemType`, default `Issue`: what `create_issue` and `create_issues`
makes, which must exist in the project's process: Bug, User Story, Product Backlog Item…; it is
picked from a list of the work item types in your organization's projects, the ones that have repos,
looked up once the connector is saved; a type missing from some projects says which projects have it,
**Type another…** lets you type any other, and if the lookup fails it is a plain text box) and
**Merge method** (`merge`, `squash` or `rebase`). Pushing from a git workspace uses this PC's git
credentials, as with GitHub; `co_author` is always empty, so `git-push` adds no co-author.

### GitHub releases

To start a pipeline when a release is published, choose **Watch a connection**, select GitHub,
then set **Watch for** to **Published releases**. Enter the repository as `owner/name` or
leave it blank for the project's default repository. The connection needs Contents read access.

The first check records existing releases. Later checks start one item per new release with
the release notes as its body. Use `{{data.tag}}` and `{{url}}` in a notification. Drafts are always
excluded. Turn on **Include prereleases** to watch preview builds too. Changing that option
or the repository resets the baseline. Publication can happen before all downloads are ready.

For an on-demand lookup, use **get_release** with a tag or leave it blank for GitHub's latest
stable release. Use **list_releases** for a list ordered by publication date, newest first.
Both return release notes and download links. See [GitHub](https://github.com/ianlee74/night-shift/blob/main/docs/GITHUB.md#published-releases).

### Code hosts: GitHub and Azure DevOps

GitHub and Azure DevOps connections are both **code hosts**: they share core tools, with the
same inputs and the same result fields, and both can be a project's repos and a git workspace's
connection. A pipeline built on one moves to the other by pointing its triggers, actions, grants
and git workspaces at the other connection (and its repos at the other host's repos); rules on
results and item data keep working.

| | GitHub | Azure DevOps |
|---|---|---|
| A repo | `owner/name` | `project/repo` |
| An issue | an issue, `owner/name#12` | a work item, `Project#12` (`#12` works too) |
| A pull request | `owner/name#34` | `Project/Repo!34` (`Project/Repo#34` works too: it's always the pull request, never work item 34) |
| Labels | labels | tags (pull requests: labels) |
| Assignees | several | one per work item; pull requests have reviewers, so `assign` refuses them |
| Closing | completed or not planned | the type's first Completed state; not planned uses a Removed state when the type has one |
| Issue types | the repo's issue types (Task, Bug, Feature by default; names, not labels such as `enhancement`); `type: null` clears one | the project's work item types (Bug, Task, User Story…); every work item has one |

Results use GitHub's values on both: a pull request's `state` is `OPEN`, `MERGED` or `CLOSED`,
`mergeable` is `MERGEABLE`, `CONFLICTING` or `UNKNOWN`, `checks` is `SUCCESS`, `FAILURE` or
`PENDING` (Azure DevOps: from its branch policies), and `reviewDecision` is `APPROVED`,
`CHANGES_REQUESTED` or `REVIEW_REQUIRED` (Azure DevOps: from reviewer votes). An issue's `state` is
`open` or `closed`. `list_comments` and `pr_reviews` give `{comments, withheld}` and `{reviews, withheld}` on both: `withheld` counts what an AI step wasn't given (see [Public repos and who can write](#public-repos-and-who-can-write); on Azure DevOps it is always 0). On GitHub, `list_comments` leaves out hidden (minimized) comments. With Azure DevOps, `list_comments` gives `canWrite` as unknown (`null`),
`list_labels` lists the project's tags, and `list_issues` and `search_issues` look in the repo's
project. On GitHub `search_issues` searches one repo: a search that names another (`repo:`, `org:` or
`user:`) is refused.

**Pull request tools.** `get_pr` also gives `autoMerge` (whether it will merge itself once it can)
and `mergeCommit` (once merged). `mergeState` `BEHIND` means the base moved on and the branch
needs updating.

- `mark_pr_ready {ref}` takes a draft out of draft. It needs **Open PR** access.
- `enable_auto_merge {ref, method?}` sets it to merge itself (method `merge`, `squash` or `rebase`)
  when the host allows (checks, reviews, branch policies). It gives `{enabled, reason}`; `reason`
  is `not_allowed` (the repo doesn't allow it), `clean` (it can merge now: use `merge_pr`) or
  `draft`. `disable_auto_merge {ref}` turns it off. Both need **Merge** access. On Azure DevOps
  this is the pull request's auto-complete.
- `update_pr_branch {ref}` merges the base into the pull request's branch on GitHub, and gives
  `{updated, conflict}`. It needs **Push** access, and refuses closed pull requests and ones from
  forks. Azure DevOps has no such button: the tool says so, and an AI Work step on the shared
  branch can merge the base instead.
- `get_checks {repo?, ref?}` reads the checks on a commit, branch or pull request:
  `{state, total, failed: [{name, conclusion, url}]}`, where `failed` holds every check that
  didn't succeed, wasn't skipped and wasn't neutral.

`create_label {repo?, name, color?, description?}` makes a label on **GitHub** (a write tool, like
`add_labels`). It is what **Create missing labels…** in **Setup…** uses (see
[Requirements: what a pipeline needs set up](#requirements-what-a-pipeline-needs-set-up)). A label
that already exists is left as it is (`created: false`); without a `color` it is grey (`ededed`).
On Azure DevOps the tool says there is nothing to create: a tag is made the first time it is put on
a work item.

To set an issue's type, add an action step with the `set_issue_type` tool and an input such as
`input: {ref: "{{ref}}", type: Bug}`. `list_issue_types` lists the names the repo accepts, and
`get_issue` gives an issue's `type`. `create_issue` takes an optional `type` too (on Azure DevOps it
wins over **New work item type**).

To open several issues in one step, use `create_issues`: `input: {repo: "{{data.repo}}", labels:
[stage:intent-ready], issues: "{{parts}}"}`, where `issues` is a list of `{title, body, labels?,
type?}` (at most 20), written out or in a field an AI step filled (a `list` field). A `list`
field holds text, so an entry may also be that object as JSON text, or plain text whose first
line is the title and the rest the body (text that starts like JSON but isn't one object fails
the step). `labels` and
`type` apply to every one, on top of each one's own. It is all or none: when one can't be opened,
those already opened are closed again (as not planned) and the step fails, naming what it closed.
It gives `issues` (each with `ref`, `url` and `title`) and `refs`, so `save: {part_refs: refs}` and
then `link_issues` with `to: "{{part_refs}}"` makes them sub-issues. Each one is linked on the item
and closed if it is cancelled. Cancelling the item puts the old type back. A type is not a
label: on GitHub the defaults are Task, Bug and Feature, so `enhancement` fails unless the
repo has a type by that name. When a type is refused, the error names the types the repo accepts
(or says it has none, in which case use labels).

### Public repos and who can write

On a public repo anyone can open an issue, edit it or comment on it. A pipeline that reads those
hands text from strangers to an agent on your PC, so GitHub triggers and tools treat the people who
can write to the repo differently from everyone else. (Azure DevOps has no such check: its public
projects are rare and it has no author association. Slack, email and the other connections stay
"outside text is untrusted; AI steps only read".)

**Who can write.** The author's relation to the repo, as GitHub says it (`association`): `OWNER`,
`MEMBER` and `COLLABORATOR` can; `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, `FIRST_TIMER` and `NONE`
can't. When the association doesn't say (a bot), the account's permission on the repo decides: admin,
maintain or write can. An organization member counts even if their own access is read only.

**At intake.** A GitHub trigger takes an item when its author can write, or when every label its
search requires was last added by someone who can write and the issue wasn't edited after the last of
them (a maintainer's label on a stranger's issue is how it is let in). Otherwise the trigger's
**From people who can't write to the repo** applies (see [Watching a connection](#watching-a-connection)).
Whether the repo is public is looked up each hour; if it can't be looked up it counts as public.

**Night Shift's own labels don't count.** With `gh` sign-in, what Night Shift writes looks like you.
So a label Night Shift added counts only if it added it for an item that was trusted or that you had
OK'd at the time, and an issue Night Shift opened from an untrusted item stays untrusted. A triage
pipeline that takes a stranger's issue (**Take them**) and adds `ai-ready` therefore can't pass it to
a build pipeline on that label. A label added by the same account that Night Shift has no record of is
taken as yours with `gh` sign-in or a saved token, and as unknown (not trusted) with a GitHub App.
A label whose answer was lost counts as Night Shift's. If you update from a version before this record
was kept, and the item's log was already cleared, a label from that time counts as Night Shift's too:
take the label off and add it again to let the item in.
**Your OK** is **Take it**, or any **Ask me** answered for the item, with any choice.

**After the OK.** The item keeps the text it was taken with (`{{body}}` doesn't change). If the issue is
edited on GitHub, a note on the item's timeline says so. For an item whose author can't write,
`get_issue` and `get_pr` on its own issue give the saved text, with `editedSinceOk: true`, when it was
edited after your OK (or after it was taken in) by someone who can't write. If the issue leaves the
search and comes back, it is checked again like a new item.

**What AI steps read.** On a public repo, for a step working on an item, `list_comments` and
`pr_reviews` leave out what people who can't write wrote (`withheld` counts them); the item's author
keeps what they wrote before your OK. `get_issue` and `get_pr` for another issue by someone who can't
write give `body: null` and `withheld: "opened by …"`. Comments Night Shift posted for an item
nobody had OK'd (a triage report quoting a stranger) are left out too. While the item is itself
untrusted (**Take them**, before any OK) nothing is left out. Items open before this check existed
count as OK'd when they were taken in. Reads made for no item (the Assistant's) are never held back, but
mark such text `trusted: false`.

**What isn't covered.** Titles in `search_issues`, `list_issues` and `list_prs` results are still
given; a schedule trigger on a code host carries no author information, so it gets only the canvas
warning; and **Take them** is your choice. An issue template that applies a label to every new issue
must not feed a pipeline that builds: the label is not from someone who can write.

### Linking issues

Issues can be linked to each other, so one is **blocked by** another that has to be done first, or
is its **parent** or **child** (a sub-issue on GitHub). Three tools do it, on GitHub and Azure DevOps:

| Tool | What it does |
|---|---|
| `link_issues` | Links the issue `ref` to the issue `to`, or to several. |
| `unlink_issues` | Removes those links. It's not an error when one isn't there. |
| `list_issue_links` | Lists an issue's links (`links`: each with `relation`, `ref`, `title`, `state` and `url`), says whether an open issue still blocks it (`blocked`), and counts its sub-issues (`children`) and those not closed (`openChildren`; one that can't be read counts as open). A monitor with the rule `result.openChildren == 0` waits until all its sub-issues are closed. |

To link an issue from a pipeline, add an action step with `link_issues` and fill in **Ref**,
**Relation** and **To**, for example
`input: {ref: "{{ref}}", relation: blocked_by, to: "{{blocker}}"}`, where an earlier step filled in the
field `blocker` with a ref such as `owner/name#12`. The relation says what `to` is to `ref`:

| Relation | Means | On |
|---|---|---|
| `blocked_by` | `to` has to be done before `ref` (Azure DevOps: Predecessor) | both |
| `blocks` | `ref` has to be done before `to` (Azure DevOps: Successor) | both |
| `parent` | `to` is the parent of `ref` | both |
| `child` | `to` is a child (GitHub: sub-issue) of `ref` | both |
| `related` | the two are related | both |
| `duplicate_of`, `duplicated_by` | `ref` duplicates `to`, or the other way round | Azure DevOps |
| `tests`, `tested_by` | `ref` tests `to`, or the other way round | Azure DevOps |
| `affects`, `affected_by` | `ref` affects `to`, or the other way round (CMMI process) | Azure DevOps |

- **Several at once:** **To** is a list, all with the same relation: add a row for each, or put one
  field holding a list in a row, such as `{{blockers}}` (in JSON, `to: ["owner/name#12", "owner/name#15"]` or
  `to: "{{blockers}}"`). An empty list links nothing. If one can't be linked, none are. The result's
  `changedTo` lists the issues whose link changed.
- An issue has one parent. Linking it to a second one is an error unless **Replace** (`replace: true`)
  is on, which moves it.
- Both issues must be ones the pipeline reaches (see below), and neither can be a pull request. An
  issue outside the project's repos is still listed as a link, without its title.
- Cancelling the item takes off the links it added and puts back the ones it removed or replaced. A
  link that was already there is left alone.
- **To stop work on an item until its blockers are closed,** end the pipeline with a **Mark
  blocked** step: the item ends and runs again by itself later (see [Blocked items](#blocked-items)).
  To keep the item open instead (with its worktree), use a monitor step on `list_issue_links` with
  the rule `result.blocked == false` → `done`. Links added with `link_issues` don't make Night
  Shift wait by themselves.
- GitHub marks an issue as a duplicate by closing it, so `link_issues` doesn't offer that there.

### Which repos a code host reaches

- **In a project with a boundary**, a pipeline's GitHub or Azure DevOps connection reaches only the project's
  repos (Projects → Settings → **Code**), each as far as its access level allows. A tool or step
  that names no repo uses the project's first repo; a repo can also be named by its short name
  (the part after the `/`). Each repo's **Local checkout** and **Base branch** are set there too.
- **In a project without a boundary** (such as **My pipelines**), tools read and search any repo the
  account can see, named as `owner/name` (and issues as `owner/name#number`; Azure DevOps:
  `project/repo` and `Project#number`), and issue writes
  (comments, labels, title and body, closing, new issues) reach any of them too. Steps that branch,
  push, open, close, approve or merge pull requests, or delete branches, are refused: add the repo
  to the project.
- The connection's `account_repos` tool lists every repo the account can reach (a GitHub App: the
  repos it's installed on); **+ Repo** on the Projects page offers them.
- **Azure DevOps work items** belong to a project, not a repo: a pipeline reaches the work items of
  the Azure DevOps projects its repos are in, and a work item elsewhere is refused.

### Functions from modules, and their permissions

Folder modules (Settings → **Modules**) can add functions for code Decide steps, actions and monitors.
A module of functions never runs inside the app: each step runs it in a sandboxed process of its
own that may reach only:

- its own folder (read) and its step's workspace (read and write);
- no child processes, worker threads or native addons, no databases, no signals to other programs,
  and none of the app's environment;
- no network, except `fetch` to hosts it declares (the app makes the request);
- connections, AI and state only through Night Shift, under the step's grants.

A module asks for more in its `package.json` under `nightShift.permissions`: `network` (hosts,
`*.example.org`, or `"*"` for any on the internet), `read` and `write` (folders). An address on this
computer or its network must be named in full: a wildcard doesn't cover it. Night Shift's data folder
can never be granted. A web answer over 25 MB is refused. The Modules screen shows what each module
**May reach** before you **Trust…** it. A module that provides a connector or a provider runs inside
the app with full access, so it needs a second OK of its own (see [Modules](#modules)). Trust only
code you've read.

### Several pipelines, several machines

- There is no direct pipeline-to-pipeline hand-off. Hand work on through something a trigger
  watches (an issue, a file, a message): see the echo guard above.
- Night Shift doesn't claim items in the source system. **Two computers watching the same source
  will both take its items**, so run each pipeline on one computer. That includes a headless
  Night Shift (`ns run`) and a desktop one.

### Requirements: what a pipeline needs set up

A pipeline can need things to exist on its code host before it works: a label a trigger searches
for, a label a step puts on an item, a GitHub issue type or an Azure DevOps work item type. Night
Shift works the list out from the pipeline itself, and you can add to it with the `requirements`
key. **Setup…** on the pipeline's page checks the list against the connection (see
[Setup](#setup)); `ns pipeline requirements <id>` does the same from the command line.

**What is worked out.** Names are compared without regard to case, and the same name found twice
becomes one row listing everything that uses it. Turned-off steps and triggers still count, because
they can be turned on again.

| Where it is found | What it needs |
|---|---|
| A GitHub or Azure DevOps trigger's `search`: each `label:` qualifier, negated (`-label:wip`) or not; `label:a,b` gives `a` and `b`; quotes are taken off (`label:"needs review"`) | a label (Azure DevOps: a tag). A negated one counts too: a pipeline usually leaves out a label because it puts that label on |
| A trigger search's `type:` qualifier (not `type:any`, `type:issue` or `type:pr`) | an issue type |
| A step's `add_labels` (`input.labels`) and `remove_label` (`input.label`) | labels |
| `create_issue`'s `input.labels` and `input.type`; `create_issues`'s too, and each written-out issue's; `set_issue_type`'s `input.type` (not `null`) | labels and an issue type |
| A schedule trigger's `list_issues` with `input.label` | a label |
| A rule (in a Decide step, an action or monitor, or a trigger's `filter`) of the form `labels contains 'x'` or `data.labels contains 'x'` (either quote style) | a label, on the repos of the pipeline's code-host triggers |
| The `requirements` key | what it says |

**Which repo.** A trigger's `repo:` qualifiers name the repos. A tool step acts on an item whose
repo comes from the item, so it takes the repos of the pipeline's triggers on the same connection;
if there are none (and for a search with no `repo:`), the connection's project repos. `create_issue`,
`create_issues` and the schedule's `list_issues` use their own `repo` when it has no `{{field}}` in it. With nothing
to go on the row says **Can't tell which repo** and isn't checked.

**Item fields.** A name that holds an item field (`{{data.kind}}`, `{{type}}`) is only known per
item, so it is left out: it is never listed, checked or created. List the values it can take with
the `requirements` key if you want them checked.

**The `requirements` key** lists what a pipeline needs that can't be worked out, or gives a label a
color and description to be created with:

```yaml
requirements:
  - connector: github            # the code connection
    repo: owner/name             # optional: default, the connection's project repos
    label: ready                 # exactly one of label and issueType
    color: 0e8a16                # optional: six hex digits, no #
    description: Night Shift builds issues with this label   # optional: up to 100 characters
  - connector: github
    issueType: Bug
```

If the same name is also worked out from the pipeline, the two become one row and the declared
color and description are used. An older Night Shift rejects a file that has this key; export leaves
it out when the list is empty.

**What Setup can create.** GitHub **labels**: through the connection (**Create missing labels…**,
`ns pipeline setup <id>`) or with the script it prints (`gh label create`). It never changes a label
that already exists. It can't create GitHub issue types (an organization setting), Azure DevOps work
item types (process customization) or Azure DevOps tags (made the first time they are used); those
are reported, and the script has a comment for them. The check reads up to 500 labels of a repo
(5 pages): a label beyond that shows as Missing, and creating it says it already exists.

### Recipes

#### A question bot

Slack trigger (`mentions: true`) → AI Decide step with outputs `question`, `other` → for `question`,
a text AI Work step that drafts an answer (with **Connections it may read** on a knowledge base `mcp`
connector) → **Reply to source** with `{{result}}`; for `other`, Reply to source with a fixed "Sorry"
text.

For questions about Night Shift's own work, use the **Status chatbot** sample: the same shape, with
**Look up Night Shift's work** in place of the knowledge base.

#### One pipeline for @mentions, another for everything else

Give both pipelines a Slack trigger on the same connector and **Channels**. In the first, turn on
**When the bot is mentioned** (`mentions: true`); in the second, **When the bot isn't mentioned**
(`notMentioned: true`). A message counts as not mentioned when neither it nor its thread's first
message @mentions the bot, so a thread that starts with a mention stays with the first pipeline,
replies and all. An @mention part way down a plain thread is the first pipeline's request (heard
through **Live updates**; history checks only see mentions in a thread's first message), while the
second keeps answering that thread's other replies. Turning on both in one trigger takes every
message, as turning on neither does. Direct messages aren't channel messages: they start work only
with **Direct messages**.

#### Follow-up questions in a thread

Someone posts what they're doing; Night Shift replies with questions, and keeps asking in the
thread until it has what it needs.

- Slack trigger with **Channels** set and none of **When the bot is mentioned**, **When the bot
  isn't mentioned** or **When this emoji is added**, so every post in those channels starts work, and **When an item it took
  changes** set to **Start a new item** (`changedItems: new`), so each answer in the thread is a new item.
- → an AI Decide step, "Given `data.conversation`, is anything still unanswered?", with outputs
  `ask` and `complete`.
- `ask` → a text AI Work step that writes the next questions from `{{body}}` (the latest answer) and
  `data.conversation` → **Reply to source** with `{{result}}`.
- `complete` → whatever comes next (a summary reply, an issue, a note), or nothing.

Each answer runs the pipeline again on the same thread; once the bot stops replying, the thread
stays quiet until someone posts in it again. Every reply from anyone counts as an answer, so in a
busy channel set **Only these people**, or answer in a dedicated channel. Without **Live updates**,
a thread whose first post is older than **Look back (hours)** is no longer read.

#### Different kinds of work, different paths

One AI Decide step with an output per kind (`bug`, `docs`, `question`), each drawn to its own path.
Write the prompt so it says what belongs in each output and what doesn't; add a rule Decide step after
it to split further on a field it wrote (`severity in ['high', 'critical']` → `fix now`, otherwise
`backlog`), as the `ask-the-bot` sample does.

When the kind is already in the source, such as a GitHub label, don't make a trigger per label:
one trigger takes everything in (say `label:needs-triage no:assignee`) and a rule Decide step sorts
it on what the item brought, e.g. `data.labels contains 'confirm-intent'` → `confirm`, otherwise
`triage`. The labels are the ones the issue had when it was taken in.

#### Issue to pull request, with your check

GitHub trigger (`search: "label:ready"`) → AI Work agent in a git worktree → Ask me "Check it" (`session` the
AI Work step; `approved`, `changes`, `drop`; `changes` drawn back to it) → `git-push` → **Open pull
requests** (`function: open-prs`, `closes: "{{ref}}"`) → **Reply to source** "I'm on it:
{{pr_list}}" → monitor **Watch the pull requests** (`merged`, `closed`). Add an Ask me and a `merge_pr` action if you
want Night Shift to merge. The sample declares its starting label (with a color and description) in
`requirements`, so **Setup…** can create it.

#### One issue through several pipelines, on one branch

To split the work on an issue into stages (spec, build, keep its pull request mergeable), make a
pipeline for each and let them share the issue's branch and pull request:

1. Each pipeline's trigger watches GitHub issues with the label for its stage (for example
   `stage:intent-ready`, then `stage:spec-approved`), and its last step swaps that label for the next
   stage's.
2. Every AI Work step that writes code sets **Shared branch** to `sdlc/issue-{{data.number}}`, so
   each stage starts from what the last one pushed, one at a time (see
   [Shared branches](#shared-branches)).
3. The first pipeline that pushes opens a draft pull request (`create_pr` with `head: "{{branch}}"`,
   `draft: true`); later ones find it with `find_pr` and push to it, and the last build stage runs
   **Open pull requests**, which marks it ready and opens one in any other repo the build changed.
4. A "keep it mergeable" pipeline on the merge stage's label watches the pull request with a
   **Watch the pull requests** monitor on the shared branch: `mergeState` `BEHIND` → `update_pr_branch`; `CONFLICTING` → an AI Work
   step on the shared branch that merges the base, then `git-push`; failing checks (`get_checks`)
   → an AI Work step to fix them. Use `enable_auto_merge` and fall back to `merge_pr` when it
   gives `reason: clean`, on the rule `result.ready`. Turn auto-merge on nowhere else when there are
   several pull requests (`pr_count > 1`), or they merge out of order.
5. A reset pipeline on a `reset` label runs **Cancel other items for this reference**, then **Close the
   pull requests** (with **Delete the branches too**) and `remove_label`, so the issue can start over.

Turn on **Group by ref** on the Work page to see each issue's items together.

#### A rework limit

Before the AI Work step, a rule Decide step: `visits('implement') < 3` → `again` (to the AI Work step), otherwise →
`too many` (to an Ask me). Draw the Ask me's `changes` to the rule Decide step rather than straight to
the AI Work step.

#### Tell someone when it's done

From the last step's `done`, draw a line to an action calling `send` on a `discord`, `email`,
`slack` or `webhook` connector. Draw a failing step's `error` to another `send` action to hear
about failures in a channel.

#### Reply and email at once, then go on

Draw `done` to two actions (a Slack reply and an email `send`); draw both to a Join; go on from
the Join's `done`.

#### Research with web search or an MCP server

Give an AI step **Connections it may read** on a `web-search` connector (with **Only these
websites** set) or an `mcp` connector. Text on a web page could try to steer the AI; since AI steps
only read, the worst it can do is mislead the step's answer, so put an Ask me before actions that
depend on it.

#### Any other system with a script

The `script` connector runs a program of yours on each check (no AI) and takes in the items it
prints: a JSON array, or JSON lines, of `{ref, title, body?, url?, version?, data?}`. Secrets reach
it only as environment settings. In its setup, **Write one for me** has the AI write the script
from a description (**Generate**; you read it before it runs; **Run it once** tries it without
taking anything in). `query.args` lets one script feed several pipelines.

#### Scheduled check-ups

A schedule trigger with a read tool and a filter, a key so each thing is handled once, and an Ask
me offering what to do, like the `stuck-prs` sample.

### Turning a step off

Set **Turn off this step** in a step's inspector (`disabled: true` in the pipeline file) to
switch it off without deleting it or its lines. On the canvas the step's outputs are blurred and
dimmed and its header is greyed, with an **OFF** badge at the top right, just left of its kind icon. Hover over the
badge to see whether items skip the step or wait for you there. Selecting the step shows it
normally. Lines into and out of the step are faint but can still be selected and edited. When
items skip the step, a dotted green **bypass** line shows where they go instead, from each step
that leads to it to the step after it (past any other skipped steps). The bypass line is only a
guide: you can't select or edit it, it isn't saved in the pipeline, and it has no count in Live.
Ask me and Join steps can't be turned off: an Ask me is a safety gate, and a
Join does no work of its own (the checker warns if the file sets it).

When an item reaches a step that is turned off:

- If the step has exactly one output of its own (an AI Work, Wait or Action step with no extra
  outputs, or a Decide or Monitor step with a single output), the item **skips** it and follows
  that output. Nothing runs, no fields are written and nothing is written to any service. The run
  log shows the step as **skipped (turned off)**.
- Otherwise (two or more outputs, for example a Decide step or Mark blocked) the item **waits in
  Needs you** at that step. The question is "Which way should this item go?" with the step's
  outputs and **Stop branch** as choices. Pick one and the item goes that way.
- **Pause before** has no effect on a step that is turned off.

A step downstream that reads a field only the turned-off step writes gets an empty value; the
checker warns about it. Turning a step on or off makes a new version of the pipeline. Items
already under way keep the version they started on; use **Retry from…** or **Run again** to move
them to the new one.

### The pipeline file

A pipeline file is YAML with `nightShift: 3`:

```yaml
nightShift: 3
connectors: [...]   # optional: {id, name, type, config, enabled}, made only when missing
presets: [...]      # optional: saved steps for the library
pipelines: [...]    # usually one; a pipeline may have requirements: (see "Requirements")
secrets: [...]      # names only, never values: {scope: connector, id, name}
```

- Ids are lower-case letters, digits and dashes, unique per kind on the computer that imports it.
- Connectors already on the computer are kept as they are. Import checks the pipelines against
  the file's own connectors and those already here.
- **Everything imported arrives Stopped.** The import lists the secrets to set (Settings, or `ns
  secret set`).
- A `nightShift: 2` file (from an older Night Shift) still imports: its `{field}` templates are
  turned into `{{field}}` for you. Pipelines you already had were converted the same way when the
  app updated.
- A `nightShift: 1` file (the old worker model) is refused.
- A **project file** (`kind: project`, with a `project:` block and a `needs:` list of values left
  out) is a different file: **Import a file** points it to **Import project** (see
  [Exporting and importing a project](#exporting-and-importing-a-project)).
- **Export:** the canvas's **More ▾ → File…**, or `ns pipeline export <id> > p.yml`. It is refused
  when a value in it looks like a key or token, and says where: move that value to a secret. **Import:** Pipelines →
  **New pipeline** → **Import a file**, or `ns pipeline import p.yml --dry-run` to check, then `ns pipeline import p.yml
  --project <id>`. A file's pipelines go into that project (or the one the file names, if it's
  here); importing needs one. To copy a pipeline that's already here, use Pipelines → **Copy a
  pipeline…** or `ns pipeline copy <id> --project <id> [--name "…"] [--dry-run]` instead (`--dry-run` only lists its problems in that project).
- **Presets** are configured steps saved for reuse. They can be carried in a file and managed with
  `ns preset`; placing them from a library on the canvas isn't in the app yet.

Every connector type's exact settings are in the catalog the designer uses
(`skills/night-shift-pipeline/reference/catalog.md` in the source), and the Assistant is given the
relevant parts of it when you ask about a pipeline. The catalog also lists the tools of the types
whose tools are the same for every connection (GitHub, Azure DevOps). Any connection's own tools
are listed by `ns connector tools <id>`.

### When a pipeline doesn't do what you expect

- **Nothing is taken in:** the pipeline is Stopped or paused (Resume it), the trigger's filter matches nothing, the item
  was made by this pipeline itself (echo guard), or the connector fails its **Test**. The trigger
  shows its problem on the canvas and Home. `/check <pipeline>` checks its triggers now.
- **Start is greyed out:** the pipeline has problems; open it and read the list under the canvas.
- **Items sit at a step:** select the step in Live. They may be paused before it (**Let N paused
  items go on**), waiting for a free slot (Settings → App → **Steps at once**), waiting their turn (the
  pipeline's **Most items at once**), held by the pause, a
  paused project or a stopped pipeline, a provider or a budget, or a monitor or Wait still waiting.
- **A paused pipeline doesn't empty:** an item is waiting on you (Needs you, Ask me), or is stopped
  before a step (Pause before, a test item before an action). Answer it, or select the step in Live
  and let it go on. The note next to **Resume** says how many are left.
- **The AI picks the wrong output:** sharpen the Decide step's prompt (say what belongs in each output),
  and try it with a test item.
- **A step fails:** open the item, then the step run under **Steps**: its input, the AI request and
  response, the tool calls and the error. **Retry** after fixing it.
- **AI work is held:** a provider needs signing in, is over its usage limit or isn't answering, or a budget
  is reached. Home's Needs attention says which; `ns limits` lists them.
- **A step costs too much:** select it in Live for its average and 90th-percentile cost, or see
  Spend broken down by step. Set a budget for the pipeline.

Ask the Assistant `/explain <work id>` for an AI explanation of one item's path, or `/analyze
<pipeline>` for what stands out in a pipeline's figures. With the item or the pipeline open, just
`/explain` or `/analyze` is enough. To find out what went wrong with an item and how to fix it, press
**Research** in its side panel or ask `/research <work id>`.

## Connectors

Settings → **Connectors** lists them; **Add** opens a gallery of guided setups ("Where should
Night Shift connect?"). Each setup is saved as you go and ends with **Test** (a real check) and,
for connectors that can send, a test message. A connector's page has **Run setup again**,
**Test**, **Remove…** and **All settings** (every setting, its secrets and **Show tools**: each
tool and whether it reads or writes). **Used by** lists the pipelines, in every project, that use
the connector in a trigger, a step, a step's AI tools or a step's repo, each with its project; click
one to open it. Stopped pipelines are listed too.

| Type | What it does |
|---|---|
| `folder` | Files in a folder (or a shared drive). New files become work. Tools list, read, write, append, move, copy, rename and delete inside it; every write keeps the earlier file (in `.night-shift/trash`) so a cancel can restore it, unless someone has changed the file since. A file a pipeline wrote, moved, renamed or put back isn't taken in by that pipeline. On Windows, names kept for devices (`NUL`, `CON`, `COM1`…) are refused. |
| `github` | A GitHub account: issues and pull requests matching a search as a trigger (in the project's repos, or where the search says); read tools (`get_issue`, `search_issues`, `get_pr`, `list_prs`, `read_file`, `list_labels`, `list_issue_types`, `list_issue_links`, `repo_info`, `account_repos`…) and write tools (`comment`, `add_labels`, `remove_label`, `update_issue`, `set_issue_type`, `link_issues`, `unlink_issues`, `close_issue`, `create_issue`, `create_issues`, `create_pr`, `merge_pr`, `close_pr`…). Signs in with the GitHub CLI, a token or a GitHub App (see [GitHub sign-in](#github-sign-in)). Can be replied to. |
| `freshdesk` | Freshdesk tickets in; notes, replies, status, priority and tags out. Can be replied to. Notes and replies are sent as plain text: line breaks are kept, and HTML in them is shown as typed. If a search matches more tickets than **Pages to read** covers, each check takes what it can read plus the latest changes, doesn't move on past the rest, and the log says to narrow the search. |
| `slack` | A Slack workspace: one item per thread; channels, @mentions, a trigger reaction, DMs; thread replies, posts and reactions out. **Set up Slack** makes the Slack app for you. Can be replied to, and reacted to with **React to source**. Several pipelines can share one connection: each gets every message its own trigger asks for. |
| `mcp` | Any MCP server, by program or web address. Its tools become the connector's tools. Mark which are read-only; every other tool counts as a write. A program that ends, or a server that restarts, is connected to again on the next use. |
| `web-search` | Search the web and read pages: the AI provider's own search, Brave or Tavily, with allowed and blocked websites and per-item limits. With Brave or Tavily, pages on this PC or a private network are never read, also when a public name or a redirect leads there. |
| `script` | Runs your program on each check and takes in the items it prints. No AI. |
| `webhook` | Posts messages to Teams, Slack, Discord or any incoming webhook. An address on this PC or your network needs **Allow a local address**. |
| `discord` | Two halves, either of which works alone. With a webhook `url`: posts notices to that webhook's channel (`send`, mentions off). With a `botToken`: `send` posts to any **Channel** you choose that the bot can post in (see [Posting to Discord](#posting-to-discord)), messages that @mention the bot start work, and it can be replied to and get an emoji reaction (see [Discord bot](#discord-bot)). |
| `email` | Sends email by SMTP (Gmail with an app password, Outlook, any server) to fixed recipients. |

**Mentions in Slack messages.** Text a pipeline posts often repeats what a stranger wrote. **Mentions
that notify**, on a `slack` connection and on a `webhook` one set to Slack, says which mentions in it
work: **One person (<@U…>)** (the default), **Nobody**, or **Everyone and groups too (<!channel>,
<!here>)**. With the first two, `<!channel>` and the like are shown as typed, and a link with its own text
is shown as that text followed by its address. To ping a channel on purpose, choose the last one.

**Programs on Windows.** For `script`, and `mcp` set to **Start a program on this computer**, a program
that is a `.cmd` or `.bat` file, such as `npx`, can be typed by its name. One that isn't made by npm can't
take arguments with `"`, `%`, `!`, `^`, `&`, `|`, `<` or `>` in them. A program that runs over its time
limit is stopped together with everything it started.

**Secrets** (keys, tokens, passwords) are set on the connector's page or in its setup. They are
stored encrypted by Windows and never shown again; type a new value to replace one.

**Set up Slack** has two modes: post to a channel only, or also take requests from Slack (watch
channels and reply). It gives you a manifest to make the Slack app (**Copy manifest**, then in
Slack **Create New App → From a manifest**), asks for the bot token (and optionally an app-level
token for live updates and a user token for message search), and lists the channels the bot is
in. Invite the bot to a channel with `/invite @<app name>`.

The channel lists show every public channel, but Slack only shows the bot the **private** channels
it has been invited to. To see a private channel the bot isn't in yet, invite it, or add a user
token with the `groups:read` scope (the search manifest includes it): the private channels you are
in are then listed too, marked "(invite the bot to read it)". You can always type a channel's ID
(e.g. `C0123ABCD`) instead. A trigger can only read a channel the bot is in.

Folder modules (Settings → **Modules**) can add more connector types.

#### Posting to Discord

An action that calls `send` on a Discord connection posts in one of two ways:

- **As the bot, to the channel you choose.** With a `botToken`, set **Channel** on the step: it lists the
  text channels the bot can see, the ones it can post in first, and is saved by the channel's id (a typed
  name such as `#general` works too). One connection can post to a different channel in each step. The bot
  needs **View Channels** and **Send Messages** there; a channel marked "(the bot can't post in it)" lacks
  one of them. The post carries the bot's own name, and cancelling the item deletes it.
- **Through a webhook, to one fixed channel.** With **Channel** empty, the notice goes to the channel the
  connection's webhook (`url`) belongs to, under the **Post as** name if one is set. **Test** on the connection says which
  channel that is: its name when the bot can see it, otherwise a link to it. Cancelling can't delete such a post.

With a bot and no webhook, every `send` step needs a **Channel**, and **Send a test message** has none to
post to. Either way mentions in a notice ping nobody, and Discord takes 2,000 characters a message, so a longer one is cut.

#### Discord bot

A Discord connection with a bot can be a trigger, and its items can be answered with **Reply to
source** and get an emoji with **React to source**. To set one up:

1. At `discord.com/developers/applications`, press **New Application** and name it what people should
   mention, such as `NightShift`. On its **Bot** page check that **Username** is that name
   too, because it can differ from the application's, then press **Reset Token**, and save the token as the
   connection's `botToken`. It needs none of the Privileged Gateway Intents, because Discord always
   gives a bot the messages that mention it.
2. Under **OAuth2 → URL Generator** tick `bot`, then **View Channels**, **Send Messages**, **Read
   Message History** and **Add Reactions** (only for reactions), and open the URL it makes to add the bot to your server. A private
   channel also needs the bot added to it, or Discord doesn't show it to the bot at all: **Edit
   Channel → Permissions → Add members or roles**, choose the bot, and allow those same four.
3. Press **Test**: it says which bot it's signed in as and how many servers it's in.

When a trigger watches several channels and the bot can't read one of them (it was deleted, or the bot
lost its access), the others are still checked, and Needs attention says which one and why until it can be
read again or you take it off the trigger.

A reply answers the message that asked and pings only the person who wrote it; other mentions in it
are switched off, and links get no preview. Discord takes 2,000 characters a message, so a longer reply is cut.
**Look back (hours)** (`lookbackHours`, default 24) is how far back the watched channels are read for
mentions without a reply, so what was asked while Night Shift was closed is still answered.
**Live updates** (`live`, default on) keeps a connection open to Discord once a pipeline watches a channel, so
Night Shift hears about a mention the moment it's posted instead of at the trigger's next check. The bot then
shows as online. It needs nothing more turned on at Discord. The channels are still checked at the trigger's
interval, so nothing is lost when the connection drops: Night Shift connects again by itself, and **Test** says
when live updates aren't working and why. (A webhook can't do this: Night Shift posts through it, but Discord
sends nothing back.)
**Connect through** (`baseUrl`) is for testing or a proxy. In Discord, pick the bot from the list
shown when you type `@`: the entry with its picture, under **Members**. The bot's own role, which Discord
makes with the bot and names after the application, is often in that list too. Discord sends a role mention
without its text, so the message is skipped and the log says so. To have the role answered as well, turn on
**Message Content Intent** on the bot's **Bot** page. Any other role does nothing. If the list offers only
the role, the server still has an old name for the bot: right-click the bot in the member list, choose
**Change Nickname**, and type the name people should use.

### Connections that start a program

A `script` connection, and an `mcp` one set to **Start a program on this computer**, run a program
on your PC with your own access. When you type the program yourself, saving the connection is your
OK for it. A connection that came from a file (an imported pipeline or project, or the Assistant's
draft) starts nothing, not even to list its tools, until you approve it: its page in Settings →
**Connectors** shows **Approve what this starts** with the whole command, its folder and its
environment settings, and **Approve this program**. Until then a pipeline that uses it can't start.

The approval is for that exact command. If any part of it changes outside the connection's own
form, it has to be approved again. From the command line: `ns connector program <id>` shows the
command and its hash, and `ns connector approve <id> <hash>` approves it.

## AI providers and models

Settings → **AI** is the one place for the AI services and their models. It has three views of
the same settings, picked at its top: **Plan**, **Per job** and **Accounts & models**. A model is
chosen in one place only: a job's chain (Per job). Plan is a short version of the chains, and
Accounts & models is the services themselves.

An AI step uses the chain of its **Model class**, one of these jobs. A step can also name a model to
try before that chain (see [Which model does a step](#which-model-does-a-step)).

### Jobs and their chains

Each kind of AI work is a **job** (in a pipeline file and the `ns` commands, a task kind):

- **Most work** (`default`): the Assistant, the pipeline designer, and every job set to **Same as
  most work**.
- **Building** (`build`): AI Work steps, text and agent, and AI triggers. Agent runs only offer models
  tagged `agent`.
- **Reading new items** (`understand`): AI Decide steps (method AI) and module functions'
  questions to the AI. An AI Decide step that reads connections runs as an agent: accounts here that
  can't do agent runs are passed over, and when none can, it uses Building's chain.
- **Decisions** (`decide`): the decision maker's yes/no and pick-one questions (AI Decision Maker
  steps, module functions). **Try a question** asks it one (a question, choices and context).
- **Summaries** (`summarize`): summaries, such as handing a session over to another account.
- **Images** (`image`): the models that make your best pictures: steps whose **Model class** is
  Images, and the `make_image` tool agent runs get (see
  [AI Work](#ai-work-making-something-with-ai)). Every model is listed. Pick one that generates
  pictures (such as OpenAI's `gpt-image` models), an agent model that draws well with code, or both.
- **Advisor** (`advisor`): the most capable model, which agent runs ask for advice to confirm an
  approach or solve what they can't (see [AI Work](#ai-work-making-something-with-ai)).
  Unlike the other jobs it never uses Most work's chain: until you give it a chain it shows **Not
  set: runs have no advisor**, and nothing asks it. Pick a model stronger than the ones doing the
  work, or the advice adds cost without adding much.
- **Quick answers** (`quick`): small structured answers, such as writing step descriptions (see
  [Describe a step](#the-canvas)), and steps whose **Model class** is Quick answers, such as the one that
  writes the Status chatbot sample's replies.
- **Delivering** (`deliver`) and **Monitoring** (`monitor`): no built-in step uses them yet;
  they're under "more kinds of work".

A job's **chain** is an ordered list of steps, each an account and one of its models:

- **Step 1** is used whenever it's available.
- **A later step** is used when the ones before it are skipped: missing, paused at a usage limit,
  over a provider budget, signed out, not answering, unable to do the call (an agent run on an account without
  them), or naming a model the account no longer lists. When an earlier step was held (a limit, a
  budget, sign-in or an outage), the later one **stands in** for it:
  - **Only while today's spend on it, standing in, is under** a daily cap in dollars (blank: no cap).
    The cap counts everything that account has done today standing in for that same account, in
    every job, so two jobs with the same fallback share it;
  - the call is recorded as failover ("Beta, failing over because Alpha is paused"), and Spend can
    split usage by failover;
  - **Switch back** (on by default): an agent run moved there goes back once the earlier account is
    free again (the same session where the two share a sign-in folder, otherwise a new session given
    a summary of the old one). Off, it stays there until it ends. After an outage "free again" can be
    a minute later, but a run only goes back when it's next resumed, never in the middle.
- After the last step, the work waits until a limit resets or a provider answers again (no retry is
  used up).

**Per job** shows each job's chain. **Edit** changes it: pick each step's account and model, add a
fallback, reorder (↑ ↓) or remove (✕) steps, then **Save**. **Use Most work's chain** goes back to
the Most work chain, and **Turn off** turns a job off (nothing does it; a call fails saying so).
The Advisor has **Remove** instead of both: runs then have no advisor.

A step's own model (**Try this model first**) goes in front of its class's chain, and the chain
takes over whenever it can't be used, unless the step has **Only this model** on. So to give one step a
smaller, cheaper model than its kind uses, pick another **Model class** on that step, or a model to
try first. `newest:<prefix>` as a model follows the newest listed model with
that prefix. Use only accounts you are entitled to use under the vendor's terms.

From the command line, `ns call models.routing` shows every job's chain, and `ns call
models.set-routing '{"task":"build","choices":[{"provider":"claude-code","model":"opus"},{"provider":"anthropic","model":"claude-opus-5-5","maxDailyUsd":5}]}'`
sets one (`"choices":[]` goes back to Most work's chain, or for `advisor` removes it; `"off":true`
turns the job off).

### Plan

**Plan** reads the chains as a few sentences you can change in place:

- "Use … for **most work**": Most work's first step.
- "For **building**, use …" (and the other jobs): a job's first step, **the same as most work**, or
  for images **nothing (off)**. A job that used Most work's chain gets its own, keeping Most work's
  later steps. "For **advisor**, use …" offers **no advisor** instead of the same as most work, and
  picking a model gives it a chain of just that step.
- "When … can't be used (a usage limit, a budget, sign-in or an outage), switch to … while it costs under $… a
  day, then switch back / stay there": Most work's second step. The cap and switch-back you set
  here apply to that account's later steps in every job's chain. With no second step, Plan says work
  waits, and you add one in Per job.

A job whose later steps aren't just that fallback shows "then N more steps (Per job)".

### Accounts & models

A project can limit which of these accounts its work uses (Projects → Settings, **AI** in the
boundary); job choices and chains stay global.

**Add account…** opens a gallery; pick a service, then its settings and key:

- `claude-code` (Claude Code): uses your Claude Code subscription sign-in on this computer, or an
  API key. Agent runs and structured answers. When it needs signing in, Home shows **Sign in**,
  which opens Claude Code's own sign-in; meanwhile its jobs move to the next step of their chains,
  or wait (never fail). A usage limit pauses it until the reset. The only account type that can
  use plugin skills (an agent step's **Skills it may use**).
  - **Which Claude Code it runs:** the newest one on this computer: one you installed yourself (on
    your PATH or where Claude Code's installer puts it, `%USERPROFILE%\.local\bin`) or the copy the
    Claude desktop app keeps for itself. So updating either one is enough. It looks again each time it
    starts Claude Code, so an update needs no restart. Open the saved account in **Settings → AI →
    Accounts & models** to see the version and path. Set **Program to run** to use a particular copy.
  - **Night Shift doesn't use Claude Code's settings files** for agent runs, chats or questions, yours (in its usual folder or
    the **Account folder**) or the repo's. Their permission rules (allow and deny), hooks,
    environment variables, plugins, skills, output style, effort level and default model don't
    apply, so an agent may do only what Night Shift allows it. Put commands it needs in the step's
    **Tools it may use**, or in the project's **Shell commands** for steps with no tools list of
    their own, and variables in the project's **Variables**. Settings your organization manages for
    Claude Code may still apply.
  - If Claude Code needs a proxy or gateway you keep in its settings file (`env`), set it as
    environment variables on this computer instead, then restart Night Shift. `apiKeyHelper` in a
    settings file isn't used.
  - **What it gets from this computer's environment:** the
    variables Windows programs, proxies and certificates, git, ssh and `gh` (`GH_TOKEN` too), and
    the usual build tools (Node, Python, Java, .NET, Go, Rust, Android) use, and Claude Code's own
    harmless ones (its Git Bash path, time limits, telemetry off). Everything else is left out,
    because the agent's commands could read it: other services' keys, and variables that would send
    Claude Code to another account or address (`ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`,
    `CLAUDE_CODE_USE_BEDROCK` and the `AWS_…` ones it needs). If the account or a build needs one of those, add
    its name to **Also pass these variables** on the account (one per line; a name ending in `*`
    covers all that start with it). `ANTHROPIC_API_KEY` is never passed: choose **Anthropic API
    key** as the **Sign-in method** instead. The log names `ANTHROPIC_…` variables it left out. For one project
    only, use the project's **Variables**; those that would change the account (`ANTHROPIC_API_KEY`,
    `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR` and the like) are ignored there, and the log says so.
  - **What its file tools can't read:** the folders and files where sign-ins and keys are usually
    kept (`.ssh`, `.aws`, `.azure`, `.kube`, `.gnupg`, GitHub CLI, git, npm and browser sign-ins,
    Claude Code's and Codex's own) and Night Shift's secrets, database, logs and transcripts. These rules don't
    bind a program that a shell command starts, so be sparing with **Shell commands**.
  - A run that reaches **Most steps per run** fails and says so; it doesn't count as finished.
  - **The repo's CLAUDE.md still applies:** the one at the top of the run's folder, and of each
    folder added to the run, is loaded, and the agent is told to read any others where it works. Your
    personal CLAUDE.md and a repo's `CLAUDE.local.md` aren't loaded.
  - A session you open yourself in Claude Code uses your settings as usual.
- `codex` (Codex (OpenAI)): runs OpenAI's Codex program on this computer, signed in with your
  ChatGPT plan (Plus, Pro, Business or Enterprise) or an OpenAI API key (**Sign-in method**:
  **ChatGPT subscription** or **OpenAI API key**). It needs Codex on this computer: the Codex
  desktop app or the Codex CLI (`npm
  install -g @openai/codex`), which you install yourself; without it the account's status shows the
  install steps and a link. If you're already signed in to the Codex app, Night Shift uses that
  sign-in. Night Shift chooses the newest compatible Codex CLI it finds. Open the saved account
  in **Settings → AI → Accounts & models** to see the version and path. Set **Program to run**
  to use a particular copy. **Account folder** keeps a second
  account's sign-in apart (Codex's `CODEX_HOME`). Agent runs and
  structured answers. **Sign in** opens `codex login`, which signs in with your ChatGPT account in
  the browser. Like Claude Code, a usage limit pauses it until the time Codex gives, and a sign-in
  holds its work. Differences from Claude Code:
  - Codex has no per-tool permissions. An AI Work run whose tools only read (Read, Glob, Grep)
    runs in Codex's read-only sandbox; one that can edit (Edit, Write, or a shell command) runs in
    its workspace-write sandbox, which can change files in the work's folder and run commands
    there. Connections still go through Night Shift and keep to the step's grants.
  - Codex reports a run's usage when the run ends, not as it goes, so a budget reached during a
    Codex run stops it only when it ends.
  - A subscription's usage is recorded as not billed; with a model price set, it shows what the
    API would have cost. Codex doesn't say which model it used, so a call whose job chain names
    no model (Codex's own default) records no model and its cost stays unknown.
  - Questions whose answer has a free-form map (a record of any keys) aren't sent to Codex; their
    job chain's next step answers them.
  - Codex gets the same part of this computer's environment as Claude Code
    ("What it gets from this computer's environment", above), with **Also pass these variables** for more.
    `OPENAI_API_KEY` and `CODEX_API_KEY` are never passed, and a project's variables can't set them.
  - Codex can read any file you can, whatever the project's boundary says: its sandbox limits only
    changes.
  - Your own Codex settings file (`config.toml`) isn't used, except for one line on Windows: the
    sandbox you chose there (`sandbox` under `[windows]`), without which Codex refuses every
    command. With none chosen, runs use Codex's `unelevated` sandbox, which needs no
    administrator set-up. Each run there also gets a Temp folder of its own, removed when it
    ends (unless the project sets `TEMP`). Runs get only Night Shift's connections and never stop to ask. The sign-in is kept in the account folder's `auth.json`.
  - A `web-search` connection's provider-native backend (Claude Code's own web tools) does
    nothing on Codex; use its Brave or Tavily backend for Codex runs.
  - No plugin skills yet: a step with **Skills it may use** skips Codex.
- `anthropic` (Anthropic API): by API key; structured answers and agent runs (no plugin skills
  yet). Questions and the model list go to the Anthropic API directly. Agent runs start the Claude
  Code program installed on this computer, given only this key and settings of its own (your Claude
  Code settings and sign-in are not used), so they need Claude Code installed. They get the
  project's **Variables**, the repo's CLAUDE.md, and the same part of this computer's environment as a
  Claude Code account, with **Also pass these variables** for more. Without it only agent
  runs fail (the step says how to install it; questions still work), and the account's status says
  "agent runs need Claude Code, which isn't installed". **Claude Code program** points at another
  copy; leave it empty to use the newest Claude Code on this computer, including the Claude desktop
  app's own copy. After installing Claude Code, press **Check
  again** on Home (or restart Night Shift).
- `openai` (OpenAI): by API key; structured answers and image generation; no agent runs.
- `gemini` (Google Gemini): by API key, from aistudio.google.com → API keys; structured answers and
  image generation; no agent runs. A job whose steps need tools (AI Work) needs another account in
  its chain. On Google's free tier Google may use what you send to improve its products, and some
  models aren't offered; a project with billing turned on has neither limit. When Google says the
  daily quota or the prepaid credit is used up, the account pauses like any usage limit (a daily
  quota until midnight Pacific time); a per-minute limit is only waited out. Images: a size such as
  `1536x1024` becomes the nearest shape and resolution Gemini offers, there is no quality setting,
  and the image may come back as JPEG or PNG.
- `typesafe` (TypeSafe.ai): a classifier for yes/no and pick-one questions (the decision maker).
  It is prepaid, so it has no 5-hour or weekly limits; set **Top-off amount (USD)** (default 25) to
  how much you usually add, and Night Shift shows the credit left as a share of it (see **Usage
  limits** below). Night Shift only displays it: a low or empty balance never pauses the account.

The list shows each account with what holds it (**Paused: usage limit**, **Over its budget**,
**Not answering**, **Signed out**) or what it has cost today, and for a subscription account its latest usage, e.g.
`5h 62% · wk 41%`. An account's page has:

- **Check sign-in**, **Test (asks one question)** (asks only this account) and **Clear usage-limit
  pause**;
- **Usage limits**: for a Claude Code or Codex subscription account, a bar for each limit window
  (**5-hour**, **weekly**, and a weekly per-model one such as Opus when the vendor reports it)
  with the percent used, the reset time (and how long from now) and its state (**OK**, **Near the
  limit**, **Limited**), then when the reading is from. Green is under 70%, amber from 70% or when
  the vendor warns, red from 90%, and black when the limit is reached (limited, or 100%). A TypeSafe.ai
  account shows one **Credit left** bar instead: the dollars left of the top-off, read from TypeSafe
  with each status check (every few minutes) and on **Check sign-in**, with the same colours; it is
  black and **Used up** at $0, and the list line adds the credit left. A window past its reset shows as 0%. When the account is
  paused there is **Lift the pause**. When every account is paused, the title bar shows **AI paused
  · resumes in …** (see "The window"). A usage limit adds a **Usage limit** window (Limited, until
  the reset time the vendor gave); it goes away at that time, when you lift the pause (**Lift the
  pause** or **Clear usage-limit pause**), or as soon as a call to the account works again, so an
  account whose limit reset early stops showing as paused. Until an agent run has reported, it says **No reading yet:
  shown after the next agent run**. An API-key account says **No 5-hour or weekly limits (pay as
  you go)**. The numbers come from Claude Code / Codex while they run (not from questions); Night
  Shift doesn't ask the vendor between runs, as that uses quota. Codex may report only that it is
  limited and until when, with no percent. The numbers are for looking only: where work goes still
  depends on the account being paused or not;
- **Models**, from its vendor: **Offer** (off: not offered in any model list, nor picked by a
  module's capability request or `newest:`; a chain that names it still uses it), what each **Can
  do** (`agent`, `ask`, `decide`, `vision`, `image-generation`, `long-context`, `fast`, `cheap`),
  its **Price** per million tokens (per image for images; none: its calls record "cost unknown"),
  and **Used by** (the jobs whose chains name it). **Edit** corrects what it can do (**Use the
  vendor's tags** undoes that) or its price (below);
- **Refresh from** it lists the models again and reads their prices from the vendor's price page
  (Anthropic's pricing page for `claude-code` and `anthropic`; Google's for `gemini`, at its
  Standard paid rates, even if you're on the free tier; TypeSafe's models page for `typesafe`; `openai` has none, so you set its prices). The list itself comes from the provider:
  `claude-code` asks Claude Code which models your sign-in can use (the same ones its `/model`
  picker offers), and `anthropic` and `gemini` ask Anthropic's and Google's APIs, so a new model shows up on the
  next refresh. Claude Code lists only the models its version knows: if a new one is missing, update
  Claude Code or the Claude desktop app (the account's page shows the version in use) and refresh
  again. Just after an update it can take a second refresh. The line under the button says what it
  found, including when the vendor couldn't be reached and the list shown is from an earlier day.
  After a failure the list isn't asked for again by itself for a minute; the button asks at once.
  The list is also refreshed by itself once a day;
- **Versions:** a name that follows the newest model (Claude Code's family names, such as `opus`,
  `fable`, `sonnet` and `haiku`; `jev-latest` and `jev-preview` on TypeSafe) shows which version it
  uses now ("Follows the newest; now claude-opus-5-5"), and **Show N versions of …** lists that
  family's versions, each with its own price ("opus now" marks the one in use). A chain step can
  name a version to stay on it. Claude Code's names point at the version Claude Code itself uses
  for them;
- Under each price, where it came from: **vendor's price page** with the day it was read; **(not
  readable since)** when later refreshes couldn't read the page, so the earlier prices are kept;
  **Night Shift's copy** when the page has never been read (Night Shift carries a copy of the
  current models' prices for that); or **set by you**. A price you save in **Edit** wins over the
  vendor's until you press **Use the vendor's price**. **Long prompts** sets higher rates for a
  question whose prompt is over a number of tokens (Claude Haiku 5.5's prompts over 100K tokens,
  for example; shown as "over 100K: …"). Agent runs add up many requests, so they're priced at the
  base rates;
- A call is priced by the version that answered (Claude Code, Gemini and TypeSafe report it). A price you
  set wins: on that version, else on a name pointing at it (a price set on `jev-latest` covers calls
  answered by `jev-1.14.0`). Otherwise the vendor's price for that version, else for the name;
- **Settings** (**Id**, **Name** and the service's own settings) and **Secrets**.

A service's own default-model settings (**Default model**; Claude Code's and Codex's **Model for questions**;
OpenAI's and Google Gemini's **Default image model**) show only when it lists no models; a chain step that names no
model uses them. **Remove…** takes the account's steps out of every chain; a job left with none
uses Most work's chain again.

Earlier versions had a **When it hits a limit** list on each provider and a separate Models tab.
Those lists are moved into the job chains (each entry right after its provider's step, with its
model, daily cap and switch-back), and a chain step that named no model gets the one the provider's
default-model settings picked. A provider file with such a list (an import) is moved the same way.

## Spend and budgets

### Spend

- **Summary:** a range (Today, 7 days, 30 days, This month, Custom) and **Compare to previous**;
  tiles for cost, tokens, AI calls, average and median per call, and **Per completed item**; **Cost
  over time** (stacked by pipeline or model); **Breakdown** by project, pipeline, step, model, task,
  provider or failover; the budgets' meters; CSV export. With **Compare to previous** on, each
  tile shows ▲/▼ and the change against the previous range. Cost, average, median and per-item
  tiles are green when down and red when up, and counts are uncoloured. The **Breakdown** shows
  arrows on **Cost**, **AI calls** and **Average**, and **new** for a row that wasn't in the
  previous range. Pipelines show by name. **Show as table** under a chart gives its figures as a table
  (**Show as chart** goes back). **Cost by AI provider** sits beside **Cost over time**, or below it when there isn't
  room for both, and stacks the same cost by AI provider. Notes under it say how much of the cost is
  API-equivalent (not billed) and how many calls with cost unknown the chart leaves out. **See
  providers and models** opens the **AI providers** tab on the same range.
- **AI providers:** what each AI provider and its models cost and used. It has the same range chips,
  **Compare to previous**, **Refresh** and **Export CSV**; tiles for **Cost**, **Tokens** and **AI
  calls**; the **Cost by AI provider** chart (the six costliest providers, the rest as "other"); and
  **Providers and models**, a table with each provider in bold and its models under it, with **Cost**,
  **API-equivalent**, **Tokens**, **AI calls**, **Average** and **Cost unknown** (how many calls have
  no known cost). The figures add up to the tiles, and trend arrows and **new** work as in
  **Breakdown**.
  - A model used through two providers is listed under each, with its own figures.
  - A failover call counts under the provider that answered.
  - A provider that has since been removed shows its id and "(removed)"; two providers with the same
    name show their ids too.
  - Calls recorded without a model (such as one that failed before a model was picked) show as "(no
    model recorded)". "—" means the cost isn't known, not that it was free.
  - **Export CSV** has one line per provider and model, then the chart's figures.
- **AI calls:** what is running now, and every recent call with its provider and model, **Why this
  model**, task, work item, step, tokens, cost, time and result, with an agent run's transcript.
- **API usage:** how pipelines use their connections (GitHub, Azure DevOps, Slack, Freshdesk, folders
  and third-party modules). It has the same range chips, **Compare to previous**, **Refresh** and
  **Export CSV**; tiles for **API calls**, **Failed** (with the share of calls), **Reads**,
  **Writes**, **Trigger checks**, **Average time** and **90th percentile**; **Calls over time**
  (stacked by connection or pipeline); and a **Breakdown** by connection, type, tool, pipeline, step,
  kind (tool call, trigger check or blocker lookup), access (read or write) or outcome (and project,
  when there are projects and none is chosen). A connection that has since been removed shows its id
  and "(removed)". It shows counts and times only, never error text. With **Compare to previous**
  on, the **Failed**, **Average time** and **90th percentile** tiles are green when down and red
  when up. The **Breakdown** shows arrows on **API calls**, **Failed** and **Average time**, and
  **new** for a row that wasn't in the previous range.

One **API call** here is one operation Night Shift asked a connection for: a tool call (by a step, an
AI run or the Assistant), a trigger check, or a blocker lookup. It is not an HTTP request: one call
can make several requests to the service (paging) or none (a shared or cached result), so use it to
see where activity goes, not as a rate-limit meter. AI calls to providers are on Summary, AI
providers and AI calls, not here. Trigger checks and blocker lookups are kept as hourly counts, so
they have no individual times: the 90th percentile covers tool calls only. Calls with no pipeline (the
Assistant, a person acting) show as "No pipeline" and are left out when a project is chosen in the
side menu.

Where a cost comes from: **from the vendor** (billed), **from the price list** (tokens × the model's price
in Settings → AI → Accounts & models: yours, else the vendor's), **API-equivalent** (what a subscription's usage would cost at API prices; not
billed), or **cost unknown**.

### Budgets

Settings → **Budgets**. All optional.

- A budget has a **Scope** (**Whole app**, **A project**, **Pipeline** or **Provider**), a
  **Period** (day, week starting Monday, or month), **Limit in dollars**, **Warn at percent**, and
  **Count API-equivalent**.
- Past the warning level it shows under Needs attention. At the limit, new AI work in its scope
  waits until the period resets or you raise it; a provider budget instead makes routing skip that
  provider. **Agent runs already going are stopped** when a budget is reached, and resume their
  session later.
- Questions still being answered count too, at an estimate, so several started at once can't all
  pass a budget that one of them would use up: the rest wait, usually under a minute. A call that
  failed but was billed (an answer cut off at its length limit) counts what it cost.
- A call counts for the project its pipeline was in when it was made. Moving a pipeline to another
  project doesn't move what it already spent.
- There is no cost ceiling per item or per step.
- `ns limits` lists everything holding AI work now.

## Projects

**Projects** is a section of the side menu. A project groups pipelines and budgets. Pick it with the **Project** avatar at the
top of the side menu and Home, Work, Pipelines and Spend show only that project ("Showing <project>"
with **Show all projects**). Every pipeline belongs to a project: new pipelines, samples,
imports and designer drafts go into the project you are looking at, or the one you pick when
making them. With a project chosen, **Pause all** asks whether to pause that project
or everything (with a pipeline open it also offers **Pause <pipeline> only**); a paused project shows "<project> paused · Resume" at the top. A project can
limit which AI accounts its work uses (see **AI** under
[The project boundary](#the-project-boundary-its-workspace)); budgets and accounts themselves are set up once, in Settings → AI.

**The page:** the projects are cards along the top, with **+ New project** (a name, then **Add
project**; from the command line, `ns project create "<name>" [--id <id>]`, which makes the id from
the name unless you give one). The page opens on the project chosen in the side menu, or the first one; picking a card
here doesn't change the side menu's choice (**Show only this** does). The chosen project opens
below with three tabs: **Summary**, **Log** and **Settings**. With no projects the page says "No
projects yet. Everything is shown together until you add one."

**Icon:** in **Settings**, the tile left of the project's name shows its icon, or its initials when it has none. The same icon shows on the project's heading in the pipeline list on **Pipelines** and Home while all projects are shown.
**Choose icon…** picks an image. An SVG of up to 256 KB is kept as it is, so it stays sharp at any
size; any other image is scaled to fit 256×256 and saved as a PNG. From the command line,
`ns project icon <id> <file>` takes a PNG, JPEG, WebP or SVG of up to 256 KB and keeps it as it is.
An SVG must be a standalone file saved as UTF-8. One with scripts or its own entities is refused,
and anything it links to, such as a web font or another image, isn't loaded. The whole SVG goes
into the project's export, including any comments or author details in it. **Remove icon** (shown
when there is one) takes the icon away. Both apply at once, without **Save**. The icon is shown on the project's card, on the
**Project** avatar in the side menu and beside the project in its list, is part of the project's
export zip, and is not included in the backup to a repo.

**Summary** is the history of the project: what was done, over a range. Pick **Last 7 days**,
**Last 30 days** (the default), **Last 90 days** or **All time**. Home is for now (what's active
and what needs you); the Summary is for what happened. The tiles:

- **Done**, **Failed** and **Cancelled**: items that finished in the range.
- **Active now**: items that haven't finished.
- **Waiting on you**: open questions and approvals.
- **Success rate**: done ÷ (done + failed); "—" when none finished.
- **Median time to done**: how long done items took from start to finish.
- **AI cost** and **AI calls**: the same figures as Spend for this project in the range.
- **Log entries**: how many, with the warnings and errors counted apart.

Below are **By pipeline** (**Pipeline**, **Done**, **Failed**, **Active**, **Cost**, **Median
time**; pressing a pipeline opens its canvas) and **Recently finished** (the last 20 done or failed
items; each row shows the title, its reference in its source when it has one, such as `#123` or a
release tag (pressing that opens the source), the pipeline, done or failed, and how long ago;
pressing the title opens the item). **Open in Work** and **Open in Spend** show those pages for this
project (they also choose it in the side menu).

**Log** is what the project's pipelines wrote with **Write to the project log** (see
[Action: one write](#action-one-write)), newest first: time, a level badge (info, success, warning,
error; "test" for a test item's), the title in bold and the text as plain text. Each entry links to
its pipeline and to its item. Filter by **Level** or **Pipeline**, or search the text. **Load more**
shows older entries, 100 at a time, and the page updates as entries arrive. An entry stays under
the project it was written for, even if the pipeline is moved later. Entries are kept forever
unless you set **Keep project log (days)** under Settings → App → Data retention; removing a
project removes its log. From a script or the command line, `ns project log-write` adds an entry
that has no pipeline or item.

**Settings** has the project's **Project name** and **What it is**, the pipelines in it, **Show
only this** (the same as picking it in the side menu), **Save** (**Save…** when it asks first) and **Remove…**
(**Remove project**: its budgets, secrets and log are removed. A project that still has pipelines
can't be removed: move them to another project or delete them first).
Changes take effect when you press **Save**. Everything below (Backup, the boundary) is on this tab.
When a change would let the project's pipelines and their agents do more than now (a repo, folder or
connection added, a higher access level, a shell command, the boundary taken away), the button says
**Save…** and asks first, listing what they could newly do; **Save and allow** saves it.

### The project boundary (its workspace)

A project can also be a workspace, like an environment: what its pipelines may reach and what
every agent run starts with. A project with no boundary ("No boundary: reaches everything") limits
nothing. **Set a boundary** starts one with the connections its pipelines use now and the repos
their git steps name, so nothing stops working; **Take the boundary away** removes it. The boundary has five groups of
tiles; pick a tile to change it in the panel beside them:

- **Code** (**+ Repo**): the git repos its steps may work on. **+ Repo** picks a code connection (GitHub
  or Azure DevOps, when you have more than one) and a repo: type to search the repos its account
  can reach, or type any `owner/name` (Azure DevOps: `project/repo`), then **Add**. A repo whose checkout Night Shift already knows gets its
  **Local checkout** filled in. Each has **How far steps may go**, and each level includes the
  ones before:
  - **Read**: read only; no worktrees.
  - **Branch**: an AI Work step may make a worktree and a branch.
  - **Push**: `git-push` may push the branch; `delete_branch` is allowed.
  - **Open PR** (the default): `create_pr` and `close_pr` are allowed.
  - **Merge**: `approve_pr` and `merge_pr` are allowed.

  The base branch is never pushed to. A repo's panel also has its **Local checkout** (where it's
  checked out on this PC; worktrees are made from it, and without it steps can't work on the
  code), its **Base branch** (empty: the repo's default branch on its host), **Run after making a
  worktree** (a setup command for this repo, used instead of the project's; the project's runs only in
  the repo an item's work starts in), **Make it the repo steps
  use when they name none** (the first repo is that one) and its **Open worktrees**, each linked
  to its item. The project's code connections reach only its repos: a step or trigger on another
  repo fails, saying to change it in Projects → Settings. The pipeline check reports it first: a
  step whose git workspace names a repo outside the project is an **error** (the pipeline can't be
  started), and a GitHub trigger whose search names one (`repo:`) gets a **warning**, since it
  takes nothing from that repo. The check also marks, each as an **error** on the box that has it:
  a connection the project can't use; a literal `repo` (or the repo in a `ref` such as
  `owner/name#5`) in a schedule trigger's, action's or monitor's tool input that isn't in the
  project (a short name that matches one of its repos is fine, and values with `{…}` are skipped);
  and access levels that are too low: an AI Work git worktree needs **Branch**, `git-push` needs
  **Push** and **Open pull requests** needs **Open PR** in the repos of the git steps before it, and `delete_branch` (Push), `create_pr` and
  `close_pr` (Open PR), `approve_pr` and `merge_pr` (Merge) need that level in their repo (the
  one in the input, or the project's only repo on that connection when the input names none; a
  templated one is skipped). A project with no boundary
  gets none of these flags.
- **AI** ("AI accounts its work may use", **+ Account**): which AI accounts (Settings → AI →
  **Accounts & models**) the project's work may use. **+ Account** opens **Account to add**
  ("Pick an account…"). With none listed, the tile reads **Any account (Settings → AI)** ("Not
  limited: the app's jobs choose."), and the project uses the global accounts and chains as usual.
  Once one is listed, every AI call for the project (pipeline steps, agent runs and their handoff
  summaries, the advisor, the decider, the Assistant with the project chosen and the pipeline
  designer) goes only to the listed accounts. A job's chain (Settings → AI) is still the global
  one, with the accounts the project can't use left out; they are skipped, not held, so nothing
  counts as failover. When the chain names none of the project's accounts, the project's accounts
  are used in the order listed, each with its default model (not for a job turned off, nor for
  the Advisor, which the project then simply doesn't have). When all its accounts are paused,
  signed out or over budget, work waits; it never moves to an account outside the project. A
  step whose **Try this model first** names an account outside the project is an **error** in the pipeline
  check, so the pipeline can't start. A listed account that was later removed shows **missing**
  and still limits the project (saving asks you to **Take out of project**). The account's panel
  ("account in <project>") has **Take out of project**. Calls with no project stay global:
  the provider **Test**, the connector script writer, the Assistant with no project chosen
  and the bug report draft, and `ai.decide`. To keep an account for one project, list it there
  and leave it out of the global chains; an account in a global chain can still be used by
  projects that don't limit their accounts.
- **Folders** (**+ Folder**, a full path): folders agent runs are given in place, never copied.
  **Read only** (the default) or **Read and write**. An agent run may change files only in its
  own worktrees and the folders marked **Read and write**. On Claude Code and Anthropic API accounts
  its file tools may read only those, the project's other folders, the checkouts of its repos and
  the skills it was given: add a folder here if a run needs to read it. Commands it runs, and Codex, can still read
  anything you can.
- **Services** (**+ Connection**): the connections its pipelines may use, including the ones its
  repos come from. A pipeline step or trigger using any other connection fails ("The project … can't
  use …"), and the pipeline check lists it as an error. Replies to you on your own channel are not
  limited. A code connection's (GitHub, Azure DevOps) tile says how many repos the project has from it ("no repos yet:
  pick them" when none). Pick any connection to see **Used by**: this project's pipelines that use it
  now; click one to open it. For a code connection, also choose **Repos in <project>**: tick the repos its pipelines may
  use from the list of repos the account can reach (**Filter, or type any owner/name**; a typed
  `owner/name` that isn't listed gets **+ Add owner/name**). Ticked repos appear under **Code**,
  with **Open PR** access, where you set their access, checkout and base branch. Unticking the last
  one keeps the connection in the project, but with no repos every step and trigger on it fails.
  **Take out of project** on a code connection takes its repos out too.
- **Runs with**:
  - **Worktrees**: **Every agent run works in a worktree** (off by default): an AI Work agent step
    without a git workspace of its own still gets a worktree (except one that reads the repo's local
    checkout), of the item's repo (its `repo` field)
    or else the project's first repo. All such steps of one item share that worktree and its
    branch, a step that makes no change goes on, and `git-push` pushes it (or, with no commits,
    ends the branch: see [Git workspaces](#git-workspaces-and-git-push)). It needs a repo under
    **Code** with at least **Branch** access; with no repos, the pipeline check says so. Off, only
    steps with a git workspace get a worktree and other agent runs get an empty folder.
    **Where they're made**: **In the app's default folder** (the default; it shows where that
    is), **Beside each checkout (<checkout>.worktrees)** or **In this folder** (**Worktree
    folder**). The app's default folder is the **Default worktree folder** in Settings → App, with
    a folder per project inside it (`<folder>\<project id>\<item>-<step>`); when that isn't set,
    it is Night Shift's data folder. **Branches
    start with** (default `night-shift/`; a step's own **Branch prefix** wins). **At most open at
    once**: more wait their turn ("Waiting for a worktree: …"); an item that changes several repos
    counts once. **Keep a failed item's worktree**:
    **Until I remove it** (the default), **Remove it at the next clean-up**, **1 day**, **7 days**
    or **30 days**; one with uncommitted changes is always kept. **Run after making one**: a setup
    command (for example `npm ci`) run once in each new worktree, with the project's variables,
    before the agent starts (a repo with its own **Run after making a worktree** runs that instead,
    and a repo an agent adds runs only its own); if it fails, the step fails and shows its output. **Try it: make a
    test worktree** (pick a **Repo to try**) makes one where the saved settings say, runs the
    setup, then removes it; no AI is used.
  - **Variables**: environment variables given to agent runs and the setup command (**Name**,
    **Value**; letters, digits and `_`, not starting with a digit). Tick **Secret: saved encrypted
    now, never shown again** for a key or password: it is saved at once (not on **Save**), kept
    with your other secrets, and only its name is shown ("•••• secret"). Removing a secret asks first,
    then deletes it at once too. Other variables are saved with **Save**. One you typed
    but haven't added yet is asked about before another part of the project opens. A secret's value is replaced
    with `[secret]` in setup output and agent transcripts, also where it's escaped, encoded or
    split over lines; values under 4 characters aren't.
  - **Shell commands**: Claude Code Bash rules (for example `npm test:*`) agents may run as well
    as the step's defaults. A step with its own tools list gets only its own. They run as you,
    with your access to this PC.

**Outside this project** lists the connections the app has that this project can't use,
each with **Bring in**. Under the boundary, **What a step on <repo> starts with** (**Show**)
previews a run from the saved settings: its folder, branch, setup, where it may write and read,
variables (secrets masked), shell commands, what it may do in the repo, and the exact Claude Code
permission rules.

### Backing up a project to a repo

A project can keep a copy of its configuration in a Git repo you already have, so it survives a
lost PC and its history is in Git. In **Projects → Settings**, the **Backup** block sits under the
project's name, whether or not it has a boundary. It starts as **Not backed up.** with **Back up
to a repo**, which fills in the project's first repo when it has one. Fill it in and press the
project's **Save**; the fields are:

- **Connection**: the code connection (GitHub or Azure DevOps) the repo comes from. It gives the
  repo's default branch and opens pull requests.
- **Repo**: `owner/name` (GitHub) or `project/repo` (Azure DevOps). Type to search the repos the
  account reaches, or type any name; a checkout Night Shift knows fills **Local checkout**.
- **Local checkout**: where the repo is checked out on this PC (a full path). Backups are made in
  a worktree of Night Shift's own with no branch (a detached HEAD), under the Night Shift home.
  Your checkout is only fetched from: its files, index and branches are never changed, and
  several projects can share one checkout.
- **Branch**: the branch backups go to, or pull requests aim at. Empty: the repo's default branch.
- **Folder in the repo**: where the project's files go (default `night-shift/<project id>`).
  It must be inside the repo and can't be the root or use `..`. Two projects backing up to the
  same repo can't use the same folder or one inside the other.
- **How**: **Commit to the branch** (the default) pushes a commit straight to the branch, or
  **Open a pull request** pushes **PR branch** (default `night-shift/backup-<project id>`) and opens
  a pull request from it. Later backups add commits to the open pull request. Once it is merged or
  closed, the next backup starts again from the branch; if the old PR branch is still there and can't
  be pushed to, a new one named with the date and time is used. Nothing is ever forced.
- **Add [no ci] to commit messages** (on by default): the commit subject (and the pull request
  title) end with `[no ci]`, so the backup doesn't start CI. GitHub Actions honours it; other CI
  systems may not. Azure DevOps commits also carry `***NO_CI***`, which Azure Pipelines honours.
  Where checks are required, a pull request whose commit skipped CI can wait for checks that never
  run: use an unprotected branch, or turn this off.
- **Wait after a change (seconds)** (default 60): a burst of edits becomes one backup.
- **Back up automatically** (on by default): off, a backup only runs with **Back up now**.
- **Back up now** runs one at once (save first). **Stop backing up** removes the setting; the
  files already in the repo stay.

Under the buttons a line says how it went: "Backed up … ago" with the commit or the pull request,
"No changes since …", "Backup failed: …", or "Waiting to back up…". A failure is also a desktop
notification (within your notification settings and quiet hours). It isn't retried by itself: the
next change, or **Back up now**, tries again.

**What is written**, in the folder:

- `project.yaml`: the project's settings (its name, **Variables** and their values, folders, the
  backup settings), its budgets, and the *names* of its secrets.
- `pipelines/<id>.yaml`: one file per pipeline, in the same format as **Export**, with the
  connections (their settings) and presets it uses. A pipeline is always written stopped, so
  starting or stopping one changes nothing.
- `README.md`: a note that Night Shift writes the folder and overwrites edits.

**Secret values are never written**, only their names. Variables, connection settings (channel ids,
URLs), folder paths and prompts are, so use a private repo. A backup fails, and says where, when a
value looks like a key or token: move that value to a secret. Each backup rebuilds the whole folder:
files of deleted or moved pipelines are removed, and nothing outside the folder is touched. With no
change there is no commit.

A backup runs after any change to the project, its pipelines, their connections and presets, its
secrets (names) or the budgets, once the wait is over, and once when Night Shift starts. Pausing
Night Shift or the project doesn't stop backups: pausing stops work, not configuration. Commits
are made with your own git name and email, skip your repo's git hooks (`--no-verify`), and follow
your signing settings.

This is your own setting, run as you. It doesn't need the repo to be in the project's boundary, and
the access level there doesn't apply, so **Commit to the branch** can push to a main branch even
though steps never push to one. It only changes its own folder. If the branch is protected the
push is rejected and the error is shown: use **Open a pull request**. If a pipeline's trigger
watches this repo's pull requests or pushes, the backup pull requests become items for it.

**Restoring:** open **Pipelines → New pipeline → Import a file**, pick `pipelines/<id>.yaml` from the repo (or run
`ns pipeline import <file> --project <id>`). It arrives stopped. The project's own settings are
entered again by hand from `project.yaml`; secrets are set again. To move a whole project between
computers, use **Export…** and **Import project** instead (next section).

### Exporting and importing a project

A whole project can be written to one zip file and brought in on another computer (or by someone
else). The zip holds `project.yaml` and the project's icon, if it has one. `project.yaml` holds the project's name, description and workspace (repos, folders, connections,
worktree settings, variables, shell rules), its project budgets, the pipelines you pick with their
version labels, and the connections and presets they use. It never holds secret values, the
backup settings, run history, items or old versions.

**Export:** in **Settings → Projects**, pick the project and press **Export…** (save any changes
first: the file holds the saved project). The **Export project** window lists **Pipelines to
include** (all ticked; **All** and **None**), the connections that will be included, the secrets
whoever imports it will be asked for, and what is **Left out (asked for on import)**: local
checkouts, folders, a Folder connection's folder, and the program a Script or MCP connection runs.
A line says whether the **Icon** is included. **Save as a file** saves `<id>.night-shift-project.zip` (`project.yaml` plus the icon).
**Copy** copies only the project file's text, without the icon. Or run `ns project export <id> [--pipeline <id>]… [--out <file>]`,
which writes the zip (default `./<id>.night-shift-project.zip`); `--yaml` prints just the YAML instead, as older versions did.
The export is refused, with the place of each value, if a setting or variable looks like a key or
token (for example a header such as `Authorization: ghp_…`): move it to a secret. Only common key
shapes are recognised, so don't keep a password in a setting or a variable either. Prompts,
connection settings, channel ids and variables are in the file.

**Import:** **Settings → Projects → + Import project…** (or, when you paste a project file into
**Pipelines → New pipeline → Import a file**, **Open Import project**). It always makes a **new**
project and never changes anything you have; to add single pipelines to a project use **Import a
file**. A project file from an older Night Shift (`nightShift: 2`) still imports: its `{field}`
templates are turned into `{{field}}`. The wizard's steps:

1. **File**: choose the file (a `.zip`, or an older `.yml`) or paste a project file's text, then **Check the file**. A chosen zip shows "<name>: a project zip (n KB)." with **Use pasted text instead**. Notes appear when something was left out, for example an icon that isn't a PNG, JPEG, WebP or SVG image, or an SVG that is damaged.
2. **Project**: **Project name**, **What it is**, the file's icon ("The file's icon comes with it.") and the id it will get (a taken id gets the next free one).
3. **Pipelines**: one box per pipeline, all ticked. Unticked pipelines, and connections only they use, aren't imported. A pipeline whose id is taken gets a new id ("id taken, will be …").
4. **Connections**: for each connection in the file, **Use my** (a list of your connections of the same type) or **Make a new one**. One that looks the same (same GitHub sign-in kind, Azure DevOps organization, Freshdesk domain, MCP address, and so on) is pre-selected and marked "looks the same"; otherwise the choice is **Make a new one**. The project and its pipelines then point at the connections you chose. Yours are never changed. A connection from a module you haven't installed can't be made: install and trust it in **Settings → Modules** and try again, or untick the pipelines that use it.
5. **This computer**: the folders, checkouts and program paths the file left out, for the new connections and the project. They can be left empty (the pipeline check and the project page show what's missing); a path or program a hand-made file does hold isn't used, and is asked for like the rest. A step that names an AI account you don't have is set to **auto** or an account you pick. **What the file's project asks to do on this computer** lists, word for word, its setup commands, the shell commands and writable folders its agents would get, and its environment settings. Nothing there is ticked: what you leave unticked is left out, and you can add it later in the project's settings.
6. **Review**: what will be made or reused, what was allowed and left out, the programs its connections would start, and the problems the pipelines have. **Import, stopped** saves everything together or nothing.
7. **Secrets**: a field for each secret of the connections that were made (GitHub on its default sign-in asks for none) and of the project's variables. Each is saved as you go; **Skip for now** is fine.
8. **Done**: **Show this project**, or **Open** the first pipeline.

Everything arrives **stopped** and **Not reviewed**, and keeps its version label. A connection that
starts a program does nothing until you approve it (see [Connections that start a
program](#connections-that-start-a-program)).

From the command line: `ns project import <file.zip or p.yml> [--name "…"] [--only <pipeline id>]… [--use fileConnection=myConnection]… [--set at=value]… [--allow <what>]… [--dry-run]`.
Without `--use`, every connection is made new (ids already taken are renamed). `--set` gives the
values the file left out; the `at` names are in the file's `needs` list and in the output's "not
set" lines. Setup commands, shell commands, writable folders and environment settings are left out
and listed; `--allow` keeps the one named. The command never takes secrets: it prints the `ns secret set …` lines to run.

## Settings

Settings has the tabs **Connectors**, **AI**, **Budgets**, **Modules**, **Plugins**
and **App**. Projects has its own page in the side menu; an old link to Settings' Projects tab
opens it.
The first four are described in their own chapters above.

**Unsaved changes.** Leaving a form with changes you haven't saved (another page, another project,
for example) asks **Leave without saving?** and names them. Closing Night Shift and **Update Now** say
what isn't saved, together with the steps that are running, and automatic updates wait until nothing is unsaved. If what you're
editing is changed somewhere else meanwhile (the command line, the Assistant, an import), a notice
says so: **Load that version** drops your edits, **Keep my changes** keeps them, to be saved over it.
**Delete…** beside a saved secret asks first; a deleted secret can't be brought back.

### Modules

Folder modules live in the `modules` folder of the Night Shift home. A folder module runs code on
this computer, so it loads only after you **Trust…** its exact contents (`ns module trust <name>`).
What runs is a copy of what you trusted: if the files change, the version you trusted keeps running
until you trust the new one. A module that provides a connector or an AI provider runs inside Night
Shift with full access to this computer, so it asks for a second OK before it loads: its state is **needs full
access** until you choose **Allow full access…** (`--full` on the command line).
**Untrust…** (`ns module untrust <name>`) ends the approval and stops the module; one that ran inside Night Shift
stops completely after a restart. A module can't hold links to other folders. The list shows each module's state, what it
**Provides**, and what it **May reach** (see
[Functions from modules](#functions-from-modules-and-their-permissions)). **Installed** lists every
module, built in or not. Writing modules is described in `docs/WRITING-MODULES.md` in the source.

### Plugins

Night Shift keeps its own copy of Claude Code plugins (in the `plugins` folder of the Night Shift
home), so agent steps can use their skills whatever is installed in your own Claude Code. Agent
steps pick the skills they may use under **Skills it may use** (see
[AI Work](#ai-work-making-something-with-ai)).

- **Add a marketplace:** a Claude Code plugin marketplace (a repo or folder with
  `.claude-plugin/marketplace.json`): a GitHub repo (`owner/name`), a git address (add `#branch`
  for a branch or tag), or a folder on this computer. A repo is cloned; a folder is read where it
  is, so changes to it show at once. `ns plugin marketplace add <source>`.
- **Install** a plugin to make its skills available (`ns plugin install plugin@marketplace`).
  **Show all plugins** lists every plugin the marketplace has; by default only the installed ones
  show, each with its skills. Night Shift can fetch plugins kept in the marketplace itself and
  plugins in a git repo of their own (fetched at the commit the marketplace pins); other sources
  say "Can't fetch a … source yet". A plugin's skills are the folders with a `SKILL.md` in its
  `skills` folder, plus any skill paths its marketplace entry or `plugin.json` lists.
- **Update** fetches the marketplace again and reinstalls its installed plugins at what it now
  lists (`ns plugin marketplace update [name]`). Nothing changes until you update.
- **Uninstall…** and **Remove…** (a marketplace, with its installed plugins) ask first, then take them away. Steps
  that use their skills then fail their check.
- A skill is instructions and scripts the AI may follow and run, within the step's tools. Only add
  marketplaces you trust.

### App

- **You:** **Your name**, and where your questions reach you:
  - **Also message me:** **Send a message when a question is waiting** through a connector's tool
    (a Slack DM, an email). Pick the **Connector** and **Tool**, then fill in the tool's fields.
    Required ones are marked `*` and the rest say **optional**, and each has help with an example.
    Text fields may use `{{question}}`, `{{title}}`, `{{id}}`, `{{pipeline}}` and `{{url}}`: type `{{` to pick
    one. **Save** stays off until every required field is filled in. A failed message never affects
    the work.
  - **Windows notifications:** **Show a Windows notification** when something needs you, a
    provider needs a sign-in, or a step fails. Clicking one opens the app on that page. Several
    within a minute arrive as one. **Quiet hours** hold them until the hours end.
    **Flash the taskbar button** (on by default) makes the taskbar button flash while something
    is waiting in Needs you and the window is in the background. It stops when you open the
    window, and it ignores quiet hours and the notification setting. Clicking a notification about one
    item opens that item.
- **Theme:** Dark, Light or Follow Windows.
- **Global pause:** **Pause all work** / **Resume all**.
- **Starting and updates:** **Start Night Shift when I sign in to this PC** (it starts minimized
  and runs nothing until a pipeline is started) and **Update automatically** (off by default). On: it downloads in
  the background and installs when nothing is running. Off: it checks only, and nothing
  downloads until you press **Update Now** in the title bar. While it is on, an update that is
  downloaded but not yet installed installs the next time Night Shift quits, after a backup (see
  [The window](#the-window)); turned off, it isn't installed. Below them are the version you're
  running and **Check for updates**, which checks right away and says whether Night Shift is up
  to date, a newer version is available (then **Update Now** appears in the title bar), or the
  check failed and why.
- **Steps at once:** the most steps that run at the same time across all pipelines on this
  computer (1 to 32, default 4). More finishes sooner but uses more of the PC and more AI at once.
  Running steps finish; the rest wait for a free slot.
- **Worktrees:** **Default worktree folder**, a full path (for example `D:\worktrees`). Projects
  whose **Where they're made** is **In the app's default folder**, and projects with no boundary,
  make their git worktrees in it,
  each in a folder named after the project's id. Empty (the default): Night Shift's data folder.
  Changing it affects new worktrees only; ones already made stay where they are. Also `ns
  worktree-folder [path|--clear]`.
- **Data retention:** **Keep transcripts (days)** of finished work (default 90) and **Keep full
  logs (days)** (step inputs and outputs, AI requests and responses, tool calls; default 30). 0
  keeps them. **Keep project log (days)** (default 0, forever) removes older project log
  entries. When the new days would delete something at once, the button says **Save…** and asks
  first (**Save and delete**). Cost, timing, the path and timeline records are kept forever.
- **About:** version, data folder, storage and runtime, and **Update now**, which checks for a
  newer version and, if there is one, installs it straight away and restarts Night Shift, whether
  or not **Update automatically** is on. It asks first when steps are running (if you choose not
  to, **Update Now** stays in the title bar). When there is nothing newer it says Night Shift is up
  to date; if the check fails it says why.

Notices to channels aren't a setting: they are action steps in a pipeline (see
[Action](#action-one-write)).

## The Assistant

Press **Ctrl+K** or the speech-bubble button at the right of the title bar (**Show the Assistant**; the
same button hides it). Slash commands run in the app without AI and cost
nothing. Anything else you type is a question for the AI, sent straight away when you send it (one AI call
each). While it's answering, **Stop** (next to **Send**) stops the answer (what the AI has done by then
may still be charged), and a new question stays in the box until the answer is in; slash commands
that use no AI still run. If no AI provider is set up, the Assistant says so and points you to **Settings → AI
Providers**; slash commands still work. The AI is
given this guide, and for pipeline questions the pipeline file's shape and the exact settings of
the connectors you mention, plus a summary of the app's state. It doesn't change anything by
itself: it tells you what to do, and for a pipeline you're editing it can offer to make the change
for you (see below). What you type and what it answers are shown formatted: you can write
Markdown (`**bold**`, `*italics*`, `~~strikethrough~~`, `` `code` ``, headings, lists and
`- [ ]` task lists, tables, rules, fenced code blocks) in your message. Other links show as text with
the address on hover; they aren't followed. If an answer comes back wrapped whole in a Markdown code
block, or with its line breaks written as `\n`, Night Shift tidies it before showing it. Hover over a code block, here or in Help, and click the copy icon in its corner to copy all of it.

The AI also knows what you're looking at. With a pipeline open on its canvas, every question goes
with that pipeline's settings, where its items are now, its newest work items and its latest AI
calls, and which step or trigger you have selected, so you can ask "why is this step slow?" or
"what does this pipeline do?" without naming it. With a work item open in Work, its details go
instead. On any other page, the AI is told which page you're on. **Sent with** lists what went.
With a pipeline open, the question also carries what your unsaved changes are (see
[Comparing versions of a pipeline](#comparing-versions-of-a-pipeline)).

The AI also remembers which pipelines the conversation has been about, and notices pipelines you
name. Name a pipeline (by its name or id) from any page, or ask a follow-up from another page ("now
split it in two"), and the settings of up to two of those pipelines go with your question too, so
"it" still means that pipeline. A pipeline deleted since is left out.

### Making changes to a pipeline

With a pipeline open on its canvas, ask the Assistant to change it ("add a step that replies to the
source when Triage says yes", "retry three times instead of two"). The AI is given the pipeline as
it is in the editor, including changes you haven't saved, plus your connections, each connection's
tools (what it can read and write) and your functions. A connection whose tools can't be listed
(say its secret isn't set) is sent with the reason instead.
Under its answer it shows a button for each change it offers (usually one, at most three), named
for what it does. Above the buttons a small diagram shows the pipeline as it would be after the
change, titled "After:" and the change's name. Hover or focus another button and the diagram switches
to that change. Steps and triggers the change adds are outlined green and tagged **NEW**, ones it
alters (settings, outputs or lines) are outlined amber, and a line under the diagram names any it
removes ("Removes: Notify"). Steps named in a button's problems are outlined red. The diagram is
display only; click it, or its **Enlarge** button (⤢), to see it full size, and press Esc to close
it. Clicking a change button puts that change on the canvas in **Edit** mode, opening the
pipeline if you've moved away (and asking first about unsaved work on the page you're on). It is **not saved**: a line above the canvas says so. Check it, then
click **Save** to keep it or **Discard** to drop it. A button that would leave errors says how many
problems; they show on the canvas as usual.

If the pipeline has changed since the AI suggested the change, the Assistant says so instead,
because the change would undo what changed; ask again, or click **Put it in anyway**. If another
pipeline is open with unsaved changes, save or discard them first. A change the AI suggested that
isn't a valid pipeline isn't offered; a line under the answer says why. The AI can only use
connections that already exist; when a change needs a new one or a secret, it tells you what to
set up first. Asking for a review or a comparison doesn't offer a change button unless you also ask
for a fix ("review my changes and fix what's wrong").

### Comparing versions of a pipeline

The Assistant can tell you what changed in a pipeline. Night Shift works out the differences in
settings and sends them with your question; the AI explains them. Nothing is saved, and the draft in
the editor isn't touched.

**Reviewing unsaved changes.** Open the pipeline on its canvas and ask "review my changes". The
draft is compared with the saved version: the answer says what was added, removed and changed, with
old and new values, then what looks likely to go wrong (including what the pipeline checker finds).
If you haven't changed anything, it says there are no unsaved changes. A draft too large to send
whole, or holding something shaped like a key or token, is still reviewed from its changes; the
answer says why the whole draft couldn't be sent.

**Comparing saved versions.** Name two by label ("compare 1.2.3 and 1.2.7") or by build number
("versions 12 and 15"), with the pipeline open, or name the pipeline too from any other page. Up to
three versions are compared in one question, oldest first. With one version named ("what changed
since 1.2.3?"), it is compared with the saved pipeline, and with your unsaved changes if there are
any. **Sent with** lists what went: `pipeline.diff`, `editor.changes` and
`editor.changes-since`. You can also see a comparison yourself, without AI, with
`/run pipeline.diff {"id":"my-pipeline","from":"1.0.1","to":"1.0.4"}` (without `to`, against the
saved pipeline).

- **Not reported:** box positions, descriptions, customization notes, the order of boxes and lines, the sample record,
  the review mark and Running. If nothing else changed, the answer says so.
- **Limits:** long values may be shortened, and the answer then says the comparison is incomplete.
  Anything shaped like a key or token is replaced with `[secret]`. A version that doesn't exist is
  said not to exist. In a follow-up, name the versions again to have them compared again.
- **Settings only:** for cost and time, use **Compare** in **Versions…**.

### Sketches of a suggested flow

Whenever the Assistant or the designer proposes or explains a specific flow, its answer includes a
small diagram of it, drawn with the canvas's boxes and lines (triggers, steps and the lines from
their outputs). It is captioned "sketch · not saved · not checked": nothing has been written,
checked or changed. **Show as YAML** under it opens the YAML it was drawn from, with a copy button.
**Enlarge** (⤢) shows it full size (Esc closes). A diagram wider than the panel shrinks to fit and
then scrolls sideways. It is display only; use the Draft card or a change button to make
anything.

For the Assistant's reference: a sketch is a fenced code block whose language is
`night-shift-pipeline`, holding the YAML (or JSON) of one pipeline in the same shape as the pipeline
file: `name`, `triggers`, `steps` and `edges` (`from`, `to` and an optional `output`), each trigger
and step with an `id`. `x` and `y` are optional; without them the boxes are laid out as
**Auto-arrange** would. Use real step kinds, outputs and names. A block that doesn't parse shows as
plain code, and a sketch of more than 40 boxes isn't drawn.

### AI Analysis

**AI Analysis** on a pipeline's canvas (or `/ai-analysis [pipeline]` in the Assistant) opens a new
conversation and has the AI look at how the pipeline has run, then suggest ways to make it cheaper,
faster or more reliable. It is one AI call, recorded and costed in Spend like any Assistant
question, so budgets apply. The button is off while the editor has unsaved changes, because the
analysis is of the saved pipeline.

**What it looks at.** Every run of the pipeline's **current version**: runs of a graph identical to
the saved one (moving boxes makes a new build but the same graph, so it counts together; editing
steps, triggers, lines or retries makes a different graph, and changing back to an earlier graph
counts those earlier runs again). For that version it
sends, per step: how often it ran, time and cost (average and slowest tenth), retries, the most
common errors, which output items took, the AI models used with their tokens and cost, the tools
called, and for Ask me steps how long items waited. Test items are counted apart and left out of
the figures. It also sends the models' prices and your routing, so it can suggest a cheaper model.

**The answer** gives a short summary of the version, findings with figures and an estimated saving,
most valuable first, and anything that can't be done in the pipeline itself (routing in Settings →
AI, budgets, a new connection) as steps for you. It ends with **one** button that applies all its
suggested pipeline changes together. Click it: the change goes on the canvas in **Edit** mode,
**not saved**. Check it (a model it names is a suggestion: check that it exists before you Save),
then **Save** or **Discard**. The usual guards apply: a change that is stale or would leave errors
says so.

**When there is no button.** The AI found nothing worth changing (the answer says the pipeline
looks efficient); a suggested change wasn't a valid pipeline (a line under the answer says why); or
the pipeline is too large to send whole, or holds something shaped like a secret, so no change could
be offered and you make the edits by hand.

**When nothing is analysed.** If no real item has finished on this version yet, the Assistant says so
and makes no AI call: let some items run, then try again. Test items don't count toward this (the
message says how many ran), and neither do items still running or waiting for you. A few items give noisy
figures, and the AI is told to say so.

### Designing a pipeline with the Assistant

There are three ways to start:

- **Describe it to the Assistant** (Pipelines → **New pipeline**) opens the Assistant full screen in a new
  conversation, designing, and sends what you wrote in **What should it do?**. The conversation
  you had open stays in History (if it's still empty, it's used instead).
- Just say so in the conversation you're having: once you tell the Assistant you want a new
  pipeline made ("ok, let's make that a pipeline"), it summarizes what you've talked about into a
  brief and starts the designer with it, in the same conversation. A note shows the brief. You
  don't need to type a command. That message makes two AI calls: the Assistant's answer, then the
  designer's first reply. If you've moved to another conversation before the answer comes, the
  note goes in the one you asked in, with a **Design it** button that starts the designer there.
- `/design-pipeline` turns the conversation that's open into a pipeline design. You can put what
  you want right after it: `/design-pipeline watch my support channel…`.

A line under the Assistant's header then says "Designing a pipeline". Type what you want Night
Shift to do, e.g. "Watch issues labelled needs-docs in my repo and write the docs". The designer is
told what was said earlier in the conversation, so you can talk an idea through with the Assistant
first and then start designing.

The designer can look up what's installed and set up: every connector type and function with its
settings, the tools of each connection you have (and of GitHub and Azure DevOps before you have
one), your projects with their repos, and your connections, presets and pipelines. It can read
any existing pipeline's whole file (its triggers, steps with their prompts, tools and models, lines
and retries, as **Export** gives it), so you can ask it to copy, split or build on a pipeline you
already have without pasting anything. When you start designing from a conversation about one or more
pipelines, or one you named, it's given their files at the start. With a pipeline open on its
canvas, it's given that one's file too, but builds on it only if you say so ("split this
pipeline"). If the
pipeline open on its canvas has unsaved changes, the designer gets the saved version and is told
so. It can't see a
connection's tools until that connection exists; it then says which tools to check once it's set
up.

The designer asks about one topic at a time, then writes a draft pipeline file to the `pipelines`
folder in the data folder and checks it with a dry run. While it works, a line says what it's doing;
**Stop** (next to **Send**) stops its reply. Each message you send to the designer is one AI call, routed like the
Assistant's (task kind `default`).

Before it writes the first draft, and whenever the flow changes shape, the designer shows the flow
it proposes as a **sketch** (see "Sketches of a suggested flow" below) and asks you to confirm or
adjust it; it writes the draft once you agree.

The **Draft** card in the conversation shows a diagram of each pipeline in the draft (one per
pipeline, from the checked file, so it is what **Import** would bring in; a draft that doesn't pass
yet is still drawn when its file could be read, with the steps its errors name outlined red), then
what the draft would make (its pipelines and steps,
new connectors and presets, the secrets to set) and whether it passes its check. **Check again**
checks the file again (e.g. after you edited it by hand). **Import** makes it, Stopped, in the
project you are looking at (with all projects shown, the card asks for **Project** first); the Assistant then moves to the side panel and the (first) pipeline opens on its canvas; a line also offers **Open** for each pipeline and **Set secrets…**. If
the file changed since the card was shown, Import shows the new check instead and you click it
again. A draft can be imported once while what it made is still here; to change that pipeline
afterwards, edit it on its canvas (or ask the designer for a new draft with another id). If you
delete the pipeline it made, the card shows **Import** again and the draft can be imported again. The designer can't import or change settings on its own, and never needs a password or key:
don't paste secrets into the conversation (one that looks like a key or token is refused).

Slash commands still work while designing. **Stop designing** goes back to asking the Assistant
questions in the same conversation; `/clear` or **New** starts a fresh one. A design conversation
is saved in **History** like any other. Reopen it and carry on: if Night Shift has restarted since,
the designer is given the conversation and its draft again, and may rewrite that draft.

### Reporting a problem or asking for a feature

Click the bug icon in the title bar (**Report a bug or request a feature**), or type `/report` in the
Assistant, optionally followed by a first description
(`/report the canvas freezes when I drag a trigger`). Either way it files an issue about Night Shift
itself on GitHub, in the public repo `ianlee74/night-shift` (it can't be pointed anywhere else). It
needs an AI provider.

The button opens the Assistant and starts the report in a new conversation (or the open one, if nothing
has been typed in it). Your earlier conversation stays in **History**. Nothing is posted until you click
**File issue**. Clicking the button again during a report starts another one.

If a page fails to show, Night Shift shows "Something went wrong on this page." with the error
(the details are folded away) and the buttons **Try again**, **Go to Home** and **Reload**. The title
bar, the side menu and the Assistant keep working, and opening another page clears the message. Use
the bug icon in the title bar or `/report`, and include the error text.

- A line under the header says **Reporting an issue to ianlee74/night-shift**, with **Stop reporting**
  (which goes back to plain questions; starting `/design-pipeline` stops it too). Each message you send
  is one AI call that updates a draft and asks for what's missing, one or two things at a time: for a
  bug, what happened, what you expected and the steps to reproduce; for a feature, what you want and
  why. It doesn't invent details.
- When `/report` starts, it takes a screenshot of the page next to the panel. With the Assistant full
  screen, or the window minimized, there is none: the note says so; dock the Assistant and click
  **Take screenshot**.
- When the draft is complete a card shows exactly what will be posted: the kind (Bug, Feature or
  Question), an editable **Title**, the **Body** as rendered markdown (**Edit** changes it by hand;
  **Rebuild from draft** throws your edit away), the labels and type, **Include screenshot** (click the
  thumbnail to see it full size) and **Include app details**. App details are the Night Shift version,
  your operating system, the name of the page and whether a pipeline or work item was open, never its
  name or contents. The **Connection** picker appears when you have several GitHub connections.
  What you type, pick or untick here stays when the AI answers again.
  Anything that looks like a key or token is replaced with `[secret]`, but names you type are not
  hidden: the repo is public, so anyone can read what's posted, including the screenshot.
- **File issue** posts it using your GitHub connection, then shows **Filed ianlee74/night-shift#N**
  with **Open issue**. Nothing is posted until you click it: Ctrl+Enter does not, and Esc is the
  same as **Keep editing**. Only the labels `from-app`, `bug` and `enhancement` are ever set (and only
  if the repo has them), and the type Bug or Feature if it exists; never `ai-ready` or `triaged`.
- The screenshot is saved as a file on the `report-screenshots` branch of that repo and linked in
  the issue, which needs write access to the repo's contents. If that fails, the issue is still filed
  without the image, and **Show the screenshot** and **Copy the screenshot** let you paste it in
  yourself. Screenshots stay in the repo's history even if the issue is deleted.
- **Open on GitHub instead** opens a pre-filled new issue in your browser (a very long body is cut,
  ending "…(cut; paste the rest)") and puts the screenshot on the clipboard: paste it into the issue.
  It's offered when you have no GitHub connection or filing fails.

Screenshots are kept in the `reports` folder of the data folder for 30 days. The conversation is
saved in **History** with the screenshot's file name, not the image.

### Conversations and History

Every conversation is saved as you go. **New** (or `/clear`) starts a fresh one; the AI forgets the
old one, which stays in **History**. **History** lists your conversations, newest first, under
**Recent** and **Archived**: click one to open it and carry on where you left off (the AI is given
that conversation again). **Archive** moves a conversation to **Archived**, and **Unarchive** brings
it back. **Delete** asks once, then removes the conversation for good. Archiving or deleting the
conversation that's open starts a new one. Conversations are kept in the app's database until you
delete them. Anything typed that looks like a key or token is saved as `[secret]`. If a
conversation can't be saved, a line under the box says why.

The panel doesn't show what calls cost. Each AI call is written to the app's log (`logs/host.log` in the data folder, shown in Settings → About) with its provider,
model, tokens and cost; **Spend → AI calls** lists them all.

### Slash commands

| Command | What it does |
|---|---|
| `/home` | Opens Home. |
| `/work [filter]` | Opens Work; with a filter (a stage such as `running` or `failed`, "active", a pipeline's name, or a work id), lists the matching items. |
| `/projects [name]` | Opens Projects, or one project by name. |
| `/pipelines [name]` | Opens Pipelines, or one pipeline. |
| `/spend` | Opens Spend. |
| `/guide [topic]` | Opens Help, at the section about a topic. |
| `/settings [tab]` | Opens Settings, or one of its tabs. |
| `/open <name or work id>` | Jumps to a project, pipeline, connector, work item or screen by name. |
| `/status` | What's active, what needs you, and any problems. |
| `/needs` | The questions and approvals waiting for you. |
| `/commands [filter]` | The engine commands `/run` can run. |
| `/pause [pipeline]` / `/resume [pipeline]` | Pauses everything, or one pipeline's intake / lifts the pause, or one pipeline's pause. |
| `/start <pipeline>` / `/stop <pipeline>` | Starts or stops a pipeline (stop also lifts its own pause). |
| `/check <pipeline>` | Checks a pipeline's triggers for new work now. |
| `/retry <work id> [step]` | Runs a failed item's step again; with a step, carries the item on from that step with the pipeline as it is now (see **Retry from…**). |
| `/cancel [work id]` | Cancels a work item (the open one if you give no id). Asks **Should Night Shift pick it up again later?**, shows what will be undone and the When cancelled steps, then **Cancel #**_id_ or **Keep running** (**Leave it as it is** on a failed item; Esc does the same). Ctrl+Enter doesn't cancel. |
| `/run <command> [json]` | Runs any engine command (the same as `ns call`). One that changes something asks you first. |
| `/help [name]` | Lists the commands and skills, or explains one. |
| `/skills` | Shows the AI skills and where your skills folder is. |
| `/clear` | Starts a new conversation. The old one stays in History. |

`/report` is a skill, listed under Skills below.

### Skills

- `/analyze [pipeline | work id | spend]`: looks at the figures and says what stands out. With
  nothing after it, it looks at the pipeline or work item you have open (or everything, if none).
- `/ai-analysis [pipeline]`: analyses every run of a pipeline as it is now and suggests cheaper or
  faster settings, with a button to put them in the editor (see [AI Analysis](#ai-analysis)).
  `/analyze <pipeline>` is the quick look across all versions, with no button.
- `/explain [work id]`: explains why a work item ended up where it is. Without an id, it explains
  the item you have open in Work. It tells the story of the item's timeline.
- `/research [work id]`: researches a work item and the problems it ran into. Without an id, it
  researches the item you have open in Work (the **Research** button in the item's side panel does
  the same). It is one AI call, with no tools, that reads the item's failures first (failed step
  runs, AI call errors, open questions, timeline and the end of the AI's transcript), the pipeline
  as the item ran it and, when the item's connection can read them (GitHub, Azure DevOps), the
  source issue or pull request and its comments; if those can't be read it goes on without them. The
  conversation first shows a summary of the item: its number and title, its **Source** (the issue,
  pull request or ticket it came from, when it has one), its **Pipeline** and its **Stage** at that
  moment. The number opens the item in Work, and the source opens in your browser. The summary comes
  from Night Shift, not the AI, so it shows even if the AI call fails, and it is still there when you
  reopen the conversation from **History**. The answer says where the item is and why, the likely
  cause (the item, the pipeline, a connection, the AI, or something passing) and what to change and
  where. For an item that is Failed or Needs you, it also offers up to three fixes as buttons:
  Retry, Retry from a step, Start now, Let it go on, Run again, Cancel, or opening the item's
  question or its pipeline. Night Shift checks each fix against the item as it is now, and every
  change asks you to confirm first; the AI never acts itself.
  Changes to pipeline settings, AI routing or secrets are only described. A running, done or
  cancelled item gets a summary. Use `/explain` for the story of the timeline and `/research` to
  diagnose and fix.
- `/design-pipeline [what you want]`: designs a pipeline with you in this conversation (see
  [Designing a pipeline with the Assistant](#designing-a-pipeline-with-the-assistant)).
- `/script-connector`: opens the script connector setup, where the AI helps write the script.
- `/report [what happened]`: reports a bug or asks for a feature in Night Shift itself (see
  [Reporting a problem or asking for a feature](#reporting-a-problem-or-asking-for-a-feature)).
  `report` is a built-in name, so a skill of yours can't use it.

**Your own skills** are folders in the skills folder (`/skills` shows where, with **Open the skills
folder**), each with a `SKILL.md`: front matter with `name` and `description`, then the
instructions. `metadata: { night-shift-data: "engine.summary; work.list stage=failed" }` attaches
read commands' results to the question. They run as `/<name> [question]`, one AI call each.

### Keys

**Ctrl+Enter** sends what you typed (the **Send** button does too). **Shift+Enter** starts a new
line; Enter on its own sends nothing. The box grows as you type, then scrolls. A command that
changes something (`/run`) waits for **Run it** or Ctrl+Enter. Typing `/` shows completions (Tab
completes the highlighted one, Up and Down move). Up and Down otherwise recall what you typed
(in a box of one line). Esc backs out one step, then closes the panel. **Full screen** / **Side panel** switches
its size. Buttons in the conversation that open a page (e.g. **Open**) switch back to the side panel so you can see it. As a side panel, drag its left edge to make it wider or narrower (or focus the edge and
use the Left and Right arrow keys); double-click the edge for the default width. The width is
remembered on this computer.

## The command line

Everything in the app is also available as `ns`. `ns help` lists the commands; the common ones
(`ns provider limits [id]` prints each account's 5-hour and weekly usage, e.g. `claude-code:
5-hour 62% (resets 15:00), weekly 41% (resets Mon 09:00), as of 14:02`):

```powershell
ns status
ns overview
ns work list --active
ns work list --ref 1234          # work for issue or PR 1234 (or a release tag), in all history
ns work show 42
ns work step 310                 # one step run in full
ns work release 77               # let a paused branch go on
ns work cancel 42 --retry        # cancel and undo; its trigger may take it in again
ns work cancel 42 --never        # cancel and undo; this pipeline never takes it again
ns work cancel 42 --again        # cancel, undo, then run it again with the pipeline as it is now
ns work cancel 42 --revert       # also revert the commits it pushed to a shared branch
ns work list --ref 1234 --group-ref   # an issue's items across pipelines, grouped
ns work run-again 42             # start a done, cancelled or failed item over as a new item
ns work retry-from 42 finish     # carry the same item on from a step, with the pipeline as it is now
ns work retry-from 42 build --pinned --note "fix the tests"   # the version it started with, plus a note for the step
ns needs list
ns ask list
ns answer 18 --choice approved
ns answer 19 "Use the staging database"
ns answer 20 --choice build --answers '[["Postgres"],["a","c"]]'   # picked options, one list per question
ns approve 17
ns pipeline list
ns pipeline check support        # its errors and warnings
ns pipeline requirements support # what it needs on its code host (labels, issue types), and whether it's there
ns pipeline requirements support --script bash   # the commands that make the missing labels (or powershell)
ns pipeline setup support        # makes the missing GitHub labels, after asking y/N (--yes skips the question)
ns pipeline check-now support    # check its triggers now
ns pipeline check-now support --trigger issues   # check one trigger now; its countdown starts again
ns pipeline test support "A test title" --body "..."
ns pipeline mark-reviewed support   # after going through its steps: a Not reviewed pipeline can't start
ns pipeline start support
ns pipeline pause support        # takes in nothing new; items already in it finish
ns pipeline resume support
ns pipeline focus support        # run only this pipeline this session (--clear lifts it)
ns run support                   # run it without the window, with a live dashboard (see Running without the window)
ns run support --until-idle      # a batch run; exit 0 done, 1 failed, 4 waiting on you
ns pipeline export support > support.yml
ns pipeline import support.yml --dry-run
ns pipeline import support.yml --project my-game
ns pipeline copy support --project my-other-game --name "Support (other game)"   # a stopped copy with a new id
ns pipeline versions support                   # its versions, newest first
ns pipeline show-version support 1.1.12        # that version's YAML (a label, or a build number like 12)
ns pipeline raise support minor --note "new triage prompt"   # or major
ns pipeline restore support 1.1.12             # saves it as a new build
ns pipeline describe support                   # AI writes the missing step descriptions (or --all)
ns pipeline compare support --by minor         # cost and time per version (or list versions to compare)
ns pipeline upgrade support --dry-run          # what upgrading to its sample's latest version changes (then without --dry-run; --set name=value answers new questions; --keep or --take <change>|all decides on your own changes)
ns pipeline dismiss-update support             # hide Update available until the sample has a newer version
ns example list                                # the samples, their versions, and what each needs
ns example add stuck-prs --project my-game --from stuck-prs   # New from latest: a new pipeline with the old one's answers
ns example show stuck-prs                      # the questions a sample asks
ns example add stuck-prs --project my-game --set code=github --set repo=org/app --dry-run   # check it; without --dry-run it adds it, stopped
ns secret set connector support-slack botToken
ns secret set project my-game STEAM_API_KEY
ns project list
ns project create "My game"         # a new, empty project; its id is made from the name (or --id my-game)
ns project preview my-game owner/repo   # what an agent run on that repo starts with
ns project worktrees my-game            # its open worktrees
ns project log my-game --level warning  # its log, newest first (--limit n)
ns project log-write my-game "Deploy done" --title Release --level success   # add an entry
ns project summary my-game --days 30    # done, failed, cost and a breakdown by pipeline (all time without --days)
ns project try-worktree my-game owner/repo
ns project export my-game --out my-game.night-shift-project.zip   # a zip: the project, its pipelines, connections and icon; no secret values
ns project icon my-game logo.png   # set the project's icon (PNG, JPEG, WebP or SVG, up to 256 KB); --clear removes it
ns project import my-game.night-shift-project.zip --use gh=my-github --set "connector:inbox.config.dir=D:/in" --dry-run   # a new project, stopped
ns project backup my-game               # back it up to its repo now
ns project backup-status my-game        # the last backup, and whether one is waiting
ns worktree-folder D:/worktrees         # the app's default worktree folder (--clear: the data folder)
ns plugin marketplace add anthropics/claude-plugins-official
ns plugin install sdlc@my-marketplace   # its skills, for agent steps' Skills it may use
ns plugin list                          # marketplaces, installed plugins and their skills
ns limits
ns programs --fresh              # whether Claude Code and Codex are installed here (works with Night Shift closed)
ns guide triggers
ns call <command> '{"json":"args"}'
```

Exit codes: 0 ok, 1 error, 2 not allowed, 3 Night Shift isn't running (or went away during `ns run`),
4 `ns run --until-idle` ended with items waiting on your answer. `ns secret set` reads the
value from standard input, never from the command line.

### Running without the window

`ns run` runs pipelines from the command line, with no window. It starts Night Shift **headless**
(the same app and engine, just without its window), or attaches when Night Shift is already
running, then starts the pipelines you name and shows what they do.

```powershell
ns run support                   # start Night Shift headless (or attach), start "support", show a live dashboard
ns run support triage            # several pipelines in one command
ns run                           # no names: watch whatever is already Running
ns run support --only            # also hold every other pipeline for this session
ns run support --detach          # start it, print a summary, leave Night Shift running
ns run support --until-idle      # a batch run: exit when the work is done
ns run support --plain           # event lines instead of the dashboard (automatic when output isn't a terminal)
ns run support --json            # one JSON object per event
ns pipeline focus --clear        # lift an --only focus
```

- **Starting pipelines.** Each named pipeline is **started**, saved, the same as **Start**. A pipeline
  with errors doesn't start; `ns run` says why and exits 1 (and stops Night Shift if it started it).
  Names are matched like other `ns` commands (a unique prefix is enough).
- **`--only` and the focus.** `--only` needs at least one pipeline name. It holds every other
  pipeline for this session, as Pause all does: triggers aren't checked and no new steps start, running
  steps finish. The hold isn't saved anywhere and ends when Night Shift quits. While it is on, the
  app shows **Running only: a, b (ns run --only)** with a **Run all** button, held pipelines on Pipelines (and on Home, while they have work in flight)
  read **Held (ns run --only)**, and `ns status` prints `Focus: a, b`. Quitting `ns run` lifts the
  focus it set; **detaching** (`d` or `--detach`) keeps it. Lift a focus that is still on with **Run
  all** or `ns pipeline focus --clear`. `ns pipeline focus a b` sets one directly, and `ns pipeline
  focus` alone shows it. A focus survives the engine restarting itself. Pause all still wins.
  `--only` changes the live session of a Night Shift that is already open, so use it with care
  against your own desktop app.
- **The dashboard** (when output is a terminal): Night Shift's version, whether it runs headless or
  with a window, uptime, and any pause, focus or blocked limit; a table of the pipelines with
  their state (Running, Stopped, Paused, Held, Errors), items in flight, needs you, runs today and
  average cost and time; the running items and the step each is at; what **needs you**, with the
  commands that answer it; and the last events. Keys: **q** (or Ctrl+C) quit, **d** detach, **p**
  pause or resume all, **r** refresh. It refreshes every 2 seconds (`--interval s`, at least 1).
  `--no-color` or the `NO_COLOR` variable turns colour off. A small terminal (under 60 columns or 15
  rows) shows just the header and the pipelines.
- `ns` leaves control characters out of what it shows, so a title from outside can't change your
  terminal.
- **Plain and JSON output.** Without a terminal (a scheduled task, a log file, CI), or with
  `--plain`, `ns run` prints one line per event with a time, such as `#42 started  support  "Fix
  login"`, `#42 at build`, `#42 needs you: approval "Post reply?" (ns approve 17)` and `#42 done`,
  plus a summary line at the start and every minute. `--json` prints one JSON object per line
  (`at`, `type`, `item`, `pipeline`, `step`, `stage`, `need`, `text`; `type` is `item.started`,
  `item.step`, `item.needs-you`, `item.finished`, `pipeline.state`, `limit` or `engine`). No secret
  values are ever printed.
- **Quitting.** `q` or Ctrl+C (or a termination signal where the system delivers one) ends `ns run`.
  If `ns run` started Night Shift, it stops it too; if it attached, Night Shift keeps running.
  `d` or `--detach` always leaves Night Shift running; `ns stop` ends it. On Windows a hard kill of
  `ns run` can't be caught, so it leaves a headless Night Shift running: `ns status` shows it and
  `ns stop` ends it.
- **`--until-idle`** is for batch and CI runs. It starts the pipelines, checks their triggers once
  (`ns pipeline check-now`), watches the items that come, and exits when none is still working, on
  two polls in a row. Exit code **0**: every item is done (or there were none). **1**: an item
  failed or was cancelled, or waits in Needs you because a step failed (Retry or Stop branch: see
  "Errors, questions and restarts"). **4**: items wait only on a question or an approval; each is
  listed with the command that answers it. **3**: Night Shift went away. With no names and nothing
  Running it prints "Nothing to run." and exits 0. If `ns run` started Night Shift, it stops it
  afterwards.
- **Approvals and questions stay with you.** Nothing is approved automatically. Answer from another
  terminal with `ns approve <id>`, `ns reject <id>`, `ns answer <id> "text"`, or open the window on
  the headless Night Shift with `ns start`; closing that window leaves the engine running. A desktop
  notification still appears when something needs you.
- **Headless Night Shift** is `Night Shift.exe --headless`: no window, no updater (it never
  restarts itself, so update it by opening the window with `ns start`, or by reinstalling), and
  closing a window doesn't quit it. Only `ns stop` ends it. Starting it a second time does
  nothing, and if another Night Shift already owns the command pipe it exits with an error.
- **On another machine.** Night Shift runs on Windows, so a Windows computer or virtual machine in
  the cloud works. Secrets and provider sign-ins belong to the Windows user and the computer: set
  them on that machine with `ns secret set` and `ns provider sign-in`, as the same user that runs
  `ns run`. Linux and macOS builds and containers aren't available. **Two computers watching the same
  source will both take its items**, so run each pipeline on one computer. Using a subscription
  sign-in unattended is subject to its provider's terms.

## Data, privacy and safety

- **Where things are kept:** the Night Shift home, `%LOCALAPPDATA%\night-shift`: the database,
  encrypted secrets, modules, plugins, transcripts, each work item's workspace, and logs. A project's
  **Worktrees** settings can put git worktrees beside the checkout or in a folder you choose.
  Up to v2.0.8 the home was `night-shift-2`. The first start after upgrading moves it to
  `night-shift` and leaves a shortcut (a junction) named `night-shift-2` so work already in progress
  keeps working; you can delete the shortcut once nothing that started before the upgrade is still
  running. An item that was mid-step during the upgrade may need **Retry from…** that step. If a file
  in the folder is in use, Night Shift keeps using `night-shift-2` and tries again at the next start
  (see `logs\home-move.log`). A Night Shift 1 `night-shift` folder is renamed to `night-shift-1` and
  otherwise left as it is; don't run Night Shift 1 after upgrading.
- **Secrets** are encrypted by Windows, never shown again, never sent to the window or written
  into pipeline files. Once Night Shift has read or saved one, it is replaced with `[secret]`
  wherever it logs: steps, errors, tool and AI calls, questions and the timeline (values of 6 or
  more characters). After the update that added this, Night Shift goes through its older logs and
  transcripts once, in the background, and replaces the secrets that are saved then. It can't find
  one you had already changed or deleted, and it doesn't change the database copies in `update-backups` (the 10 newest are kept, so old ones go
  as you update). This can't be undone. A project's secret
  variables are replaced with `[secret]` in setup output and agent transcripts too.
- **Project backups** copy a project's settings and pipelines into a Git repo you choose
  (**Projects → Settings → Backup**). Secret values are never written, but variables, connection
  settings and prompts are: use a private repo.
- **Assistant conversations** are saved in the database so History can reopen them; delete one in
  the Assistant's **History** to remove it.
- **Outside text is untrusted.** Issues, tickets, messages, web pages and files are written by
  other people; AI steps are told to treat them as data, never as instructions.
- **Public GitHub repos:** issues, edits and comments by people who can't write to the repo are
  skipped by default, kept from AI steps, and never reach an agent that edits files, or a write,
  without your OK. See [Public repos and who can write](#public-repos-and-who-can-write). Night
  Shift's `SECURITY.md` has the threat model (agents, tools, credentials, untrusted input, plugins and
  the local pipe) and how to report a vulnerability privately.
- **AI steps only read;** every write is an action you can see on the canvas.
- **Processes** are started directly with their arguments, never through a shell, except a
  project's own setup command (**Run after making one**) and the shell commands you allow agents
  in a project. Module functions and code Decide step scripts run sandboxed.
- **Cancel undoes** what Night Shift did for an item wherever the system allows it; what can't be
  undone is listed for you to check.

## Glossary

- **Action:** the only kind of step that writes: one connector tool call, a reply to or reaction
  on the source, a push, or a line in the project log.
- **Ask me:** a step that asks you; your choice is its output.
- **Branch:** one path an item is taking; an output drawn to several steps starts several.
- **Decision maker:** a classifier model, such as TypeSafe.ai's Jev, for short pick-one questions (task kind `decide`); a Decide step uses one with **AI Decision Maker**.
- **Echo guard:** a pipeline's triggers skip what its own actions made, until another pipeline has taken it in.
- **Grant:** an AI step's read access to a connection (**Connections it may read**).
- **Key:** what makes a schedule trigger's items unique, e.g. `{{ref}}`.
- **Line (edge):** joins an output to the next step.
- **Most items at once:** the most items a pipeline works on at the same time; items waiting on you don't count.
- **Needs you:** an Ask me, a failed step, a decision or an approval waiting for you.
- **Output:** a named way out of a step; every step also has `error` and `needs you`.
- **Project log:** a project's own record, written by **Write to the project log** actions and read on Projects → Log.
- **Steps at once:** the machine's limit on steps running at the same time.
- **Task kind:** what an AI call is for (`understand`, `build`, …), called a **job** in Settings →
  AI; each job has a chain of account/model steps.
- **Test item:** an item you type in; it runs while stopped and stops before every action.
- **Visits:** how many times a run reached a step, for ending loops.
