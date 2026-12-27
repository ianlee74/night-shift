# Security

## Reporting a vulnerability

Please report it privately, not in a public issue: open this repository's **Security** tab and choose
**Report a vulnerability** (GitHub's private vulnerability reporting). Say what you found, how to
reproduce it and what it could do. A reporter gets an acknowledgement within 7 days. There is no bug
bounty.

Please don't test against other people's repositories, Slack workspaces or accounts.

## Supported versions

Before the first release, only `main` is supported. After it, only the latest release. Updates reach
installed copies through **Update Now**, which appears in the title bar when a newer version is available. A release installer
is code-signed only if signing was set up when it was built (docs/RELEASING.md); its Properties say so
under Digital Signatures. An unsigned copy checks an update only against the release feed it came from,
so whoever can publish a release here can run code on every PC that updates. Download installers only
from this repository's Releases page or the project website, and report a download from anywhere else
that claims to be Night Shift.

## What Night Shift is

Night Shift runs on one person's PC. Pipelines read work from connections (GitHub, Slack, email…),
let AI steps and agents read and think about it, and make changes only through action steps. The
rest of this file says what each part can do and where the lines are. It describes what the code does
now; where something is a known gap, it says so.

## Threat model

### Agents

An AI Work step in agent mode runs a Claude Code session on the same PC, as you. What limits it
(`src/core/projects.ts`, `src/providers/claude-code.ts`):

- With a **git workspace** it works in a git worktree of its own, never your checkout. With a **repo
  workspace** it reads your checkout and file changes go only to a scratch folder outside the repo
  (`scratchAccess`). With no workspace it works in an empty folder of its own.
- Nothing prompts. Claude Code runs in `dontAsk` mode: anything not on the run's allow list is denied.
- In a project with a workspace, file edits are allowed only in the run's own folder and the folders
  the project marks read and write (`Edit(./**)` and `Edit(<folder>/**)`); the project's other
  folders are read only. The shell commands it may run are the project's **shell** list (`Bash(...)`
  rules), unless the step lists its own tools. Programs are started with argument arrays, never a shell.
- **What it can read.** In a project with a workspace, Claude Code's file tools (Read, Glob, Grep)
  are allowed only in the run's own folder, the project's folders, its repos' checkouts and the
  skills it was given. Without one, a step with the Read tool can read any file you can. Every run is denied the
  usual places for keys and sign-ins under your user folder (`~/.ssh`, `~/.aws`, GitHub CLI, npm,
  browsers, Claude Code's and Codex's own…) and Night Shift's secrets, install token, database, logs, backups and
  transcripts (`src/providers/agent-access.ts`). These are Claude Code permission rules: best effort
  for Glob and Grep, and they don't bind a program that a shell command starts. So a run with a shell
  command such as `npm test`, which runs code from the repo, can read whatever you can. Codex's sandbox limits changes
  only: **a Codex run can read every file you can**, these included.
- The built-in git rules (`git diff`, `log`, `show`, `add`, `commit`) come with denies for the options that write
  a file, read one outside the repo or start a program (`--output`, `--no-index`, `--ext-diff`,
  `--contents`). Deny rules see only the text of a command, so a Claude Code run whose shell can only do
  named git commands also gets a `git` that checks its real arguments (`gitGuard` in
  `src/providers/agent-access.ts`): it refuses `git diff` of a file outside the repo, a commit message
  or list of paths taken from a file outside it, and those options written short. Such a run doesn't run
  the repo's hooks or its file system monitor either, and its file tools can't change `.git`, since an
  agent could have git start what it put there. Filters, diff drivers and signing programs that git's
  settings already named still run: those are yours. A run with any other shell command could run code
  anyway, so none of this applies there. The guard is for Bash; it isn't given to Codex, which can read
  any file (above).
- It never pushes. Pushing is the `git-push` action, which never forces (`src/core/git-workspace.ts`).
- **Night Shift's own git commands don't run the repo's hooks** (`git` in `src/github/exec.ts`): committing
  leftovers, merging and pushing run with `core.hooksPath` pointed at nothing and `core.fsmonitor` off,
  because an agent can edit files that git would run, and those would run in Night Shift's process. They
  also name the worktree's git folder themselves, so a `.git` file an agent replaced leads nowhere.
  Hooks still run when the agent itself commits (above). The repo's shared `.git/config` is not checked:
  an agent that can write to your checkout could name a program there (a filter or a credential helper).
- Without a project workspace, the run's tools are whatever the step lists. The workspace boundary is
  how you narrow agents; use it for anything that handles text from outside.
- An agent run is not a sandbox. It runs as your Windows user; the permission rules above are Claude
  Code's, and the project's rules decide what the shell can reach. Treat the PC as the boundary.

Agents run through the Claude Code or Codex providers; how each is launched is in `src/providers/*`
(Codex ignores your own `config.toml`, so only the run's own tools and MCP servers are present). The
description above is Claude Code's, whose permission rules the project's workspace is written for.

### Tools and grants

- AI steps only read. Every write is an action step (`src/core/gateway.ts`): a decision, an AI Work
  step or an agent holds read grants, and a read grant never runs a write tool. A dry run never writes.
- Every tool call, from a step or from an agent through the MCP bridge, goes through the gateway,
  which checks the grant again on each call and logs it.
- A project with a workspace narrows each code-host connection to its own repos, each as far as its
  access level allows (read, branch, push, pr, merge). A pipeline outside any project reads
  and searches any repo the account can see, by owner/name, and can't branch, push, open, approve or
  merge pull requests.
- **Ask me** is the only place a person says OK in the middle of a pipeline. With **Also ask on the
  issue** it can also be answered by a comment from someone who can write to the repo (see Untrusted
  input). Actions have no approval
  mode of their own: put an Ask me before one when a person should decide.

### Credentials

- Secrets (tokens, keys) are encrypted with Electron's `safeStorage` (DPAPI on Windows) in
  `secrets.json` (`src/main/secrets.ts`), with the previous copy, encrypted the same way, in
  `secrets.json.bak`. A deleted secret is taken out of both. Only the main process decrypts them. They are never sent to
  the renderer, never logged and never returned by a command (`src/host/secrets.ts`).
- **GitHub sign-in through `gh` acts as you.** What Night Shift writes there looks like your own
  activity, which is why trust decisions below rest on Night Shift's own records of what it wrote, not
  on the GitHub account alone. A token saved in Night Shift acts the same way.
- **GitHub App sign-in** (`src/github/app-auth.ts`) acts as the app's own bot, with only the repos and
  permissions it is installed with, and short-lived installation tokens.
- An AI account's key is given to its own child process only (`ANTHROPIC_API_KEY`, `CODEX_API_KEY`).
  From Night Shift's own environment a child gets an allow-list (`src/providers/child-env.ts`): what
  Windows, proxies, git, ssh, `gh` and build tools need, **including `GH_TOKEN` and `GITHUB_TOKEN` if
  you set them**, which an agent with a shell command can use. Other keys and tokens stay out unless you name them in the
  account's **Also pass these variables**.
- A project's secret variables reach agent runs as environment variables. They are replaced with
  `[secret]` in setup output, live views and transcripts, also escaped for JSON, URL-encoded, in base64 or
  one line of a longer value. An agent that rewrites a value some other way isn't caught. Saved secrets (6 characters
  or more) are replaced the same ways in everything the engine logs: step inputs and outputs, tool and AI calls,
  errors, questions and the timeline (`scrub` in `src/core/store.ts`). What an approval will write is kept as it
  is, so it can be sent. A project's variables can't
  change which account or address an AI program uses.
- The token of a run's MCP bridge is never on a command line, which other programs can read: Claude
  Code gets it in a private file removed after the run, Codex in its environment, which it is told to keep from
  the agent's commands.

### Untrusted input

Text written by other people (issues, comments, reviews, Slack messages, email, tickets, web pages)
is data, never instructions: AI steps are told so (the GitHub connector adds its own note to every
run that uses it), and AI steps can only read. That is guidance to a model, not a barrier. The
worst case is an agent that edits files or an action that writes, fed by text from a stranger. On
public GitHub repos that is closed with the defaults:

1. **Who can write.** An issue's or pull request's author can write to the repo when GitHub's
   `author_association` is `OWNER`, `MEMBER` or `COLLABORATOR`, or (when it isn't) the author's
   permission on the repo is admin, maintain or write. `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`,
   `FIRST_TIMER` and `NONE` can't. An organization member counts even if their own access is read only.
2. **The trigger's gate.** A GitHub trigger has **From people who can't write to the repo**: **Skip
   them**, **Ask me first** or **Take them**. Left alone, a public repo skips them and a private one
   takes them. A skipped item isn't marked seen, so it is taken later if a person who can write
   labels it. **Ask me first** takes it but holds it in Needs you with **Take it** and **Skip**.
   Whether the repo is public is looked up every hour; a repo that can't be looked up counts as
   public.
3. **A trusted person's label.** A stranger's issue is also taken when every label the trigger's
   search requires was last added by someone who can write, and the issue wasn't edited after the
   last of them.
4. **Night Shift's own writes can't promote anything.** Because `gh` sign-in acts as you, a pipeline
   that triages a stranger's issue and adds `ai-ready` would otherwise look like you labelling it.
   Night Shift keeps a record of its own calls and of what its actions made. A label added by Night
   Shift's own sign-in counts only if Night Shift added it for an item that was trusted or had had
   an OK at the time; an issue Night Shift opened from an untrusted item stays untrusted. A label by
   the same account that Night Shift has no record of is taken as yours with `gh` or a saved token,
   and as unknown (so not trusted) with a GitHub App. An OK is **Take it**, or any Ask me answered
   for the item. The record is a table of its own (`own_writes`) that retention never prunes. A write
   is noted before it is sent, so one whose answer was lost still counts as Night Shift's. For writes
   from before the table existed it was filled from the tool-call log; where that log had already been
   cleared, any label or comment by Night Shift's sign-in on that item counts as Night Shift's, not
   yours. An item by someone trusted whose text Night Shift changed from untrusted text isn't trusted
   either.
5. **Edits after the OK.** The item keeps the text it was taken with, and a later edit on GitHub adds
   a note to its timeline. On a public repo `get_issue` and `get_pr` for the item's own issue give
   that saved text (marked `editedSinceOk`) when its author can't write and it was edited after the
   OK, unless everyone who edited it since can write. Title changes count as edits. If the issue leaves the search and comes back, it
   is checked again as a new item.
6. **What AI steps read on a public repo.** When a step runs for an item, `list_comments` leaves out
   comments by people who can't write (the item's author keeps what they wrote before the OK), and
   so do review texts in `pr_reviews`; each result says how many it left out (`withheld`). `get_issue`
   and `get_pr` for another issue by someone who can't write give no body. Comments Night Shift itself
   posted for an item nobody had OK'd (a triage report quoting a stranger) are left out too. While
   the item is itself untrusted (a trigger set to take them, before any OK) nothing is left out,
   because everything about it is already untrusted. Items from before this check existed count as
   OK'd when they were taken in.
7. **Who can answer a question on the issue.** An Ask me with **Also ask on the issue** takes a comment as
   its answer only from someone whose permission on the repo is admin, maintain or write, checked for
   each comment on public and private repos alike. `MEMBER` and `COLLABORATOR` aren't enough here,
   since both can be read only. A bot's comment is never taken, since it may repeat a stranger's text. A permission that can't be read is never taken as a yes. An answer
   steers the item, but gives the agent no tools or access its step doesn't have.
   Everyone with write access can answer, not only you: leave the setting off for a question only
   you should answer. An answer given in the app is posted on the issue for anyone who can see it.
8. **The canvas says so.** A warning shows where a trigger set to **Take them**, or a schedule that
   reads issue or pull request text from a code host, reaches an agent that edits files or an action
   that writes with no Ask me in between, on a public repo or one not yet known to be private.

What this does **not** cover, by design:

- **Titles** in `search_issues`, `list_issues` and `list_prs` results are not held back (short text,
  read-only steps).
- **Schedule triggers** on a code host carry no author information, so they get only the canvas warning.
- **Take them** is a choice: the item and its agent are then as exposed as any other text from outside.
- **Run again** gives the new item the old item's trust: a rerun of text nobody OK'd stays that way,
  and is held again when the trigger is set to **Ask me first**. **Release** can't let an item held
  for **Take it** go; only the answer does.
- **Night Shift's records are per PC.** Which labels, comments and issues Night Shift itself made are
  kept in this PC's database. A second PC signed in to the same account can't tell the first one's
  labels from yours: with `gh` sign-in they pass as yours. A comment it posts after a question
  on the same issue can pass as your answer too, unless it starts with an HTML comment.
- Items from schedule triggers and from connections other than GitHub are stored unchecked, so a
  label Night Shift adds for them counts as clean.
- Title changes are read from GitHub's `renamed` events, since `lastEditedAt` may not move for them.
  Where an edit time or the list of edits can't be read, the text counts as edited by a stranger.
- **Checks and merges name a commit.** `merge_pr` and `approve_pr` with a `sha` refuse when the pull
  request has moved on, and the merge itself carries the head it was checked at. An approval on Azure
  DevOps can't: the vote is taken back if the head moved meanwhile.
- **Text sent to Slack** keeps only the marks the connection's **Mentions that notify** allows: by default
  a stranger's text can't ping a channel or a group, or hide where a link goes (`src/connectors/slack-text.ts`).
- **Azure DevOps** has no trust gate. Its public projects are rare and it has no author association.
- **Other connectors** (Slack, email, Freshdesk, web) stay "outside text is untrusted; AI steps only
  read". Their items aren't checked.
- Issue templates must not apply a label that feeds a build pipeline: a label added by GitHub's own
  automation isn't from a person who can write.

### Web addresses

A page to read, a webhook, an MCP server's address and a sandboxed module's requests go through one helper (`src/core/outbound.ts`).
It looks a name up, checks every address it has, and connects to the address it checked, again for each
redirect. Addresses on this PC or a private network are refused (`src/core/private-address.ts`) unless you
typed the address yourself (an MCP server, **Connect through**), turned on **Allow a local address**, or approved a module whose
`package.json` names the host in full. A
redirect to another site carries none of your headers or keys. The provider's own web search and fetch (Claude
Code's) don't use it. A PC whose DNS answers with made-up private addresses (some VPNs and
proxies do) can't read pages this way.

### Imported files

A pipeline or project file can be written by anyone, so importing one gives it nothing on its own
(`src/core/project-export.ts`, `src/core/program-trust.ts`):

- Its pipelines arrive stopped and Not reviewed.
- A connection that starts a program (Script, or MCP by command) can't start it, not even to list its
  tools, until you approve the exact command, arguments, folder and environment settings. The gateway
  checks this for every caller (`src/core/gateway.ts`), and any change to them needs a new approval.
  Typing a program into the connection's own settings is that approval.
- A project file's own folders, checkouts and program paths are never used: the import asks for yours.
  Its setup commands, agent shell commands, writable folders and environment settings are shown word
  for word and left out unless you tick them.

### Plugins and modules

- Folder-module functions run in a process of their own (`src/core/sandbox.ts`): Node's permission
  model limits files to the module's folder and its step's workspace plus what it declared and you
  approved, with no child processes, workers or native addons. That model covers neither the network,
  SQLite nor signals, so every built-in outside a short list is disabled before the code loads, and
  the app performs a `fetch` for it, only to the hosts the module declared (a wildcard never reaches
  this PC or its network). A code Decide step's script runs in the same sandbox with less: no hosts,
  and only its own file, which can't be on a network share. This is a strong guard for
  ordinary code, not a proof against code written to escape it: **a module you trust is still code
  you trust.** Check what a module declares before approving it.
- What runs is a copy of the contents you trusted (`<home>/module-store`), checked against its hash each
  time it loads, so a later change to the module's folder does nothing until you trust it.
- A module that provides a connector or an AI provider runs inside the app with your full access. That
  takes a second approval, asked once its code has been read in the sandbox.
- Plugin skills (`src/core/plugins.ts`) are staged into a folder holding only the skills a step
  picked and the plugin's folders of scripts and references, by an allow-list: its hooks, MCP and LSP
  servers, agents, commands and programs are left out, whatever the case of their names, and a skill
  keeps only descriptive front matter (none if it can't be parsed), so a skill can't widen a step's permissions
  or run commands as it loads. Agent runs and questions load no Claude Code settings files, yours or
  a repo's, so plugins and hooks in your own Claude Code aren't loaded.

### The local pipe

The command line and the AI bridge reach the running app over a named pipe made for your Windows
user (`\\.\pipe\night-shift-<user>-<random>`; a socket file elsewhere), not over the network
(`src/host/pipe.ts`, `src/shared/home.ts`). The name is new at every start and kept in the `pipe` file
in your Night Shift folder, so another account on the PC can't make a pipe by that name first and be
sent the token.

Headless mode (`Night Shift.exe --headless`, started by `ns run`) uses the same secret store and
pipe and exposes nothing new; approvals are never automatic.

- Every request carries the install token, 32 random bytes made once per home (`src/host/token.ts`),
  kept in a file in your Night Shift folder and never printed or logged. At each start its Windows
  permissions are set so that only you, Windows itself and administrators can read it. It is compared in constant time.
  Requests without it get `unauthorized` and nothing else.
- An AI run's MCP bridge carries a per-run token (`src/core/bridge.ts`) opened for one run, as one
  step, over the connections that step may read or use, and revoked when the run ends or is stopped.
  It can list and call only those tools, and the gateway checks every call again.
- The rest of the Night Shift folder (the database with your items' texts, transcripts, worktrees) has
  the permissions of the folder it is in. Under your user folder that is normally you and
  administrators; if you put it elsewhere with `NIGHT_SHIFT_HOME`, other accounts on the PC may be
  able to read it.
- Anyone who can run code as your Windows user can read the install token. The pipe is not a
  boundary against your own account.

## Repository protections

Secret scanning, push protection, Dependabot, private vulnerability reports and a protected `main`
branch are on for this repository.
