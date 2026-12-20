# Security

## Reporting a vulnerability

Please report it privately, not in a public issue: open this repository's **Security** tab and choose
**Report a vulnerability** (GitHub's private vulnerability reporting). Say what you found, how to
reproduce it and what it could do. A reporter gets an acknowledgement within 7 days. There is no bug
bounty.

Please don't test against other people's repositories, Slack workspaces or accounts.

## Supported versions

Before the first release, only `main` is supported. After it, only the latest release. Updates reach
installed copies through **Update Now**, which appears in the title bar when a newer version is available. Release installers
aren't code-signed yet: download them only from this repository's Releases page or the project
website, and report a download from anywhere else that claims to be Night Shift.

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
- It never pushes. Pushing is the `git-push` action, which never forces (`src/core/git-workspace.ts`).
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
  `secrets.json` (`src/main/secrets.ts`). Only the main process decrypts them. They are never sent to
  the renderer, never logged and never returned by a command (`src/host/secrets.ts`).
- **GitHub sign-in through `gh` acts as you.** What Night Shift writes there looks like your own
  activity, which is why trust decisions below rest on Night Shift's own records of what it wrote, not
  on the GitHub account alone. A token saved in Night Shift acts the same way.
- **GitHub App sign-in** (`src/github/app-auth.ts`) acts as the app's own bot, with only the repos and
  permissions it is installed with, and short-lived installation tokens.
- For the Claude Code provider, an API key is given to the AI child process only, as
  `ANTHROPIC_API_KEY` for that run; one in Night Shift's own environment is removed from the child's.
  A project's secret variables reach agent runs as environment variables and are replaced with
  `[secret]` in setup output and transcripts.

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
   for the item. These records are the item list and tool-call log; if retention ever prunes them,
   the match fails closed for anything it can't find, except as stated for your own labels.
5. **Edits after the OK.** The item keeps the text it was taken with, and a later edit on GitHub adds
   a note to its timeline. On a public repo `get_issue` and `get_pr` for the item's own issue give
   that saved text (marked `editedSinceOk`) when its author can't write and it was edited after the
   OK, unless someone who can write made the edit. If the issue leaves the search and comes back, it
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
- Whether GitHub moves `lastEditedAt` for every kind of edit (a title rename, say) has not been
  verified against the live API; where an edit time can't be read, a label counts as edited.
- **Azure DevOps** has no trust gate. Its public projects are rare and it has no author association.
- **Other connectors** (Slack, email, Freshdesk, web) stay "outside text is untrusted; AI steps only
  read". Their items aren't checked.
- Issue templates must not apply a label that feeds a build pipeline: a label added by GitHub's own
  automation isn't from a person who can write.

### Plugins and modules

- Folder-module functions run in a process of their own (`src/core/sandbox.ts`): Node's permission
  model limits files to the module's folder and its step's workspace plus what it declared and you
  approved, with no child processes, workers or native addons. The network is taken away and replaced
  with a `fetch` the app performs, only to the hosts the module declared. This is a strong guard for
  ordinary code, not a proof against code written to escape it: **a module you trust is still code
  you trust.** Check what a module declares before approving it.
- Plugin skills (`src/core/plugins.ts`) are staged into a folder holding only the skills a step
  picked: the plugin's hooks, MCP and LSP servers, agents and commands are left out, and a skill's
  front matter loses `allowed-tools`, `hooks` and `model`, so a skill can't widen a step's permissions
  or run commands as it loads. Agent runs with skills read only project and local Claude Code
  settings, so plugins installed in your own Claude Code aren't loaded.

### The local pipe

The command line and the AI bridge reach the running app over a named pipe made for your Windows
user (`\\.\pipe\night-shift-<user>`; a socket file elsewhere), not over the network
(`src/host/pipe.ts`, `src/shared/home.ts`).

Headless mode (`Night Shift.exe --headless`, started by `ns run`) uses the same secret store and
pipe and exposes nothing new; approvals are never automatic.

- Every request carries the install token, 32 random bytes made once per home (`src/host/token.ts`),
  kept in a file in your Night Shift folder (created readable by its owner only) and never printed or logged. It is compared in constant time.
  Requests without it get `unauthorized` and nothing else.
- An AI run's MCP bridge carries a per-run token (`src/core/bridge.ts`) opened for one run, as one
  step, over the connections that step may read or use, and revoked when the run ends or is stopped.
  It can list and call only those tools, and the gateway checks every call again.
- Anyone who can run code as your Windows user can read the install token. The pipe is not a
  boundary against your own account.

## Repository protections

Secret scanning, push protection, Dependabot, private vulnerability reports and a protected `main`
branch are on for this repository.
