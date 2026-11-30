# Night Shift: specification

Status: draft 1, 2026-11-27. "Night Shift" is a working name.

Night Shift is a standalone application that runs three jobs against any GitHub project:

| Job | What it does |
| --- | --- |
| **Triage** | Picks up issues waiting for triage, researches and reproduces them, posts a spec, and marks them ready (or asks a question, or closes them as duplicates or already fixed) |
| **Implementation** | Picks up ready issues, builds them (in slices only when the ticket asks), verifies them and opens PRs. **Never merges.** |
| **Pull requests** | Merges its own PRs once they're ready, keeps them free of merge conflicts, announces releases and cleans up |

It runs outside the Claude desktop app. It uses each user's own Claude subscription through the
Claude Code CLI to do the work that needs judgment. Everything else is ordinary code.

It replaces the Claude-app supervisors in `skills/reckless-realms` (`triage`, `supervise-implementation`)
and generalizes them, so Reckless Realms becomes one project configured for it.

UI mockup: [Night Shift UI](https://claude.ai/artifact/46je7cTPixdKBGZz8oZC4w) (private; share it from
its page if others need it).

---

## 1. Decisions

| # | Decision | Choice |
| --- | --- | --- |
| D1 | What the PR job may merge | Only PRs opened by Night Shift runs. These are found from GitHub state (the run marker in the PR body), never from a list of live sessions, so PRs from finished runs still count. What a merge needs beyond that (checks, reviews) is the repo's own GitHub setup. |
| D2 | Approval gates when nobody is watching | Workers skip `implement-issue`'s two gates by default. `jobs.implementation.approval: always`, or a spec marker with `approval=required` (triage sets it when the ticket asks), turns gate 1 back on: the worker posts its proposal and waits. |
| D3 | Runtime | TypeScript on Node.js. A local daemon with a local web UI. |
| D4 | Discovering work | Polling GitHub, not webhooks. |
| D5 | Where the skills live | A new generic plugin, `skills/github-automation/`, holding `triage`, `implement` and `supervise-prs`. Reckless Realms becomes a project config. Its copies of the skills are retired once parity is reached (§13). |
| D6 | Provider | Claude first, behind a runner interface so an OpenAI Codex adapter can be added later. |
| D7 | Desktop-app mode | None. Standalone only. |
| D8 | Research context | Every run on a ticket is given the earlier runs on that ticket, including finished ones (§7.3). |
| D9 | Settings scope | App settings are per machine and per user (provider, theme, notifications, checkout paths). Project settings are shared and live in the repo (`.nightshift/project.yaml`). |
| D10 | Release-note webhook | A GitHub Actions secret on the project repo, posted by a workflow the app triggers. No instance stores it (§10). |
| D12 | Labels | As few as possible, none of them Night Shift's own, so the app suits open-source projects: `needs_triage`, `ready`, `question` and `manual_review`, each optional. All bookkeeping is in hidden markers (§4). Names are set per project and can differ per repo (§4.1). |
| D13 | Where runs work | One session folder per run, with a worktree for each repo it changes; repos it only reads come from shared checkouts that the app alone moves, by fast-forward (§6.5). |
| D11 | Several instances | Several users may run Night Shift on the same project at once. Every piece of coordination state lives on the issue or PR it concerns: claim comments and markers. There is no shared state store and no owner of anything. Before doing any work, an instance checks the issue or PR for someone else's live claim or assignment. If there is none, it claims the item and works on it. This covers merging and resolving PRs as well as tickets (§8). |

---

## 2. Architecture

```text
┌──────────────────────── Night Shift (one per user/machine) ────────────────────────┐
│                                                                                        │
│  Web UI (localhost)  ◄──►  HTTP API  ◄──►  Daemon core                                 │
│                                            ├─ Scheduler (poll loop per project & job)  │
│                                            ├─ Jobs: triage · implementation · PRs      │
│                                            ├─ GitHub layer (REST/GraphQL via gh token) │
│                                            ├─ Coordinator (claims on issues and PRs)   │
│                                            ├─ Runner interface ──► Claude adapter      │
│                                            │                       (claude CLI, -p)    │
│                                            ├─ Worktree manager (git)                   │
│                                            └─ Run store (SQLite + transcript files)    │
└────────────────────────────────────────────────────────────────────────────────────────┘
            │                                   │
            ▼                                   ▼
      GitHub (shared state)              Claude Code CLI workers
      issues, labels, comments,          one process per run, in its own
      PRs, markers, Actions              git worktree, loading the
      secret + release-note workflow     github-automation skills
```

### 2.1 Principles

- **GitHub is the shared truth.** Anything another instance, or a later run, needs to know is
  written to GitHub, on the issue or PR it concerns: labels, assignments, marker comments, PR labels
  and bodies. Nothing else is created in the repo.
  The local run store is a cache plus history, and it can be rebuilt from GitHub (apart from
  transcripts).
- **Use the model only for judgment.** Picking tickets, caps, claims, stale-claim cleanup,
  merge-readiness, conflict detection, batching, cleanup and the status display are all code. The
  model runs for:
  - triaging a ticket;
  - implementing a ticket;
  - resolving a conflict;
  - writing a release note.
- **A cycle with nothing to do costs no tokens.**
- **Untrusted text never reaches a command line.** Issue titles, bodies and comments are passed to
  workers only inside the prompt, fenced as data. The worker command line carries only
  `<repo>#<N>` style references and run ids (the rule from `triage-poll.ps1`).

### 2.2 Components

| Component | Responsibility | Notes |
| --- | --- | --- |
| Scheduler | One loop per enabled project × job. Default interval 5 min, plus an immediate cycle when a run ends or the user acts in the UI. | Off-minute jitter so instances don't poll in lockstep. |
| Jobs | Deterministic logic of each job (§6). | Ported from the supervisor halves of the current skills. |
| GitHub layer | Typed client over REST/GraphQL. Takes its token from `gh auth token`, so there is one GitHub sign-in per user. | `gh` is a prerequisite. Rate-limit aware (§2.4), and uses ETags for conditional requests. |
| Coordinator | Claims on tickets and PRs (triage, implement, resolve, merge) (§8). | All on GitHub. |
| Runner | `start`, `status`, `send` (resume with a message), `stop`, `cleanup`. | §5. |
| Worktree manager | Creates one worktree per run from the user's local checkout and removes it after the run's work is merged or abandoned. | Worktrees live under the app data folder, not inside the checkout. |
| Run store | SQLite (`runs`, `events`, `tickets`, `prs`, `instances`) plus one transcript file per run. | §7. |
| HTTP API + UI | Bound to `127.0.0.1` only, protected by a random per-install token. | §11. |

### 2.3 Tech choices

- Node.js 22 or later (tested on 26), TypeScript, ESM.
- HTTP: Fastify. SQLite: `better-sqlite3`. UI: React and Vite, built to static files that the daemon
  serves.
- Packaging: an npm package with an `ns` CLI (`ns start | stop | status | open |
  doctor | add-project | adopt`, plus `daemon` to run in the foreground). Windows first, since that's the current host: a Task Scheduler task at logon
  running as the user, so the user's `gh` and `claude` sign-ins work. macOS and Linux need only a
  launchd or systemd unit.
- Location: `apps/night-shift/` in this repo for now. It can move to its own repo once it
  stabilizes.

---

### 2.4 GitHub rate limits

The app shares the user's GitHub rate limits with everything else signed in as them, so it keeps its
own use small:

- **No search for label queues.** Overview counts (waiting, in progress, open PRs, needs you) are
  worked out from the queue, PR and question listings it already reads. Only a queue defined as a
  search uses the search API.
- **One PR query per project.** Open PRs for all of a project's repos come from one GraphQL query
  (later pages only for repos that have more). The PR job's query also carries each PR's comments,
  so a cycle doesn't read them PR by PR; a PR with more than 100 comments is read through REST.
- **Conditional reads.** Every REST GET sends the ETag it last saw; GitHub answers 304 when nothing
  changed, which doesn't count against the primary (hourly) limit, and the client reuses its kept
  copy. It doesn't help with secondary limits, which pacing and backing off cover.
- **Pacing.** Search calls run one at a time, GraphQL two and other REST calls four. Writes are
  spaced at least a second apart. One client is shared by the scheduler and the Overview.
- **Overview refreshes:** every 5 minutes (or just after a rate limit lifts), and at most four a
  minute however often "Refresh now" or a restart asks (a request inside 15 seconds gets the
  snapshot already held). Project settings keep their GitHub part for a minute and poll every 5.
- **Backing off.** A 429, or a 403 that is a rate limit (a `retry-after` header, no requests
  remaining, or a "rate limit" message), pauses that API (search, GraphQL or REST) until
  `retry-after`, the reset time, or a minute that doubles on each hit in a row (up to 15). Calls on
  it fail fast until then; scheduler ticks are
  skipped while REST or GraphQL is paused, with one event logged; Overview keeps its last good
  snapshot and says when updates resume. A 403 for missing permission is an ordinary error.

## 3. Skills

The three skills become **worker instructions** plus a **policy** section that the app's code
implements. The supervisor loops move out of the skills and into the daemon. That is where they
stop costing model turns.

```text
skills/github-automation/
├── .claude-plugin/plugin.json
├── README.md
└── skills/
    ├── triage/            # worker: one ticket, claim → spec → relabel → release
    │   ├── SKILL.md
    │   └── references/{policy.md, harness-nightshift.md}
    ├── implement/         # worker: one ticket, unattended implement-issue, slices, PRs
    │   ├── SKILL.md
    │   └── references/{policy.md, harness-nightshift.md}
    └── supervise-prs/     # workers: conflict resolver, release-note writer
        ├── SKILL.md
        └── references/{policy.md, harness-nightshift.md}
```

- **Generic.** Repos, labels, test commands, the docs to read, the live-repro hook and release rules
  all come from the project config (§9). The app passes them in the brief. Skills never name
  Reckless Realms.
- **`implement` builds on `sdlc:implement-issue`.** It adds an *unattended mode* to `implement-issue`
  rather than forking it:
  - Gate 1 posts the proposal as an issue comment. It continues straight on, unless approval is
    required (D2), in which case it ends the run with a `question` report.
  - Gate 2 opens the PRs as drafts instead of asking, and marks the ticket's PRs ready together
    once verified (`jobs.pull_requests.ticket_prs`).
  - Slices only when the ticket asks for staged delivery; triage never proposes them on its own.
  - The other rules carry over: "never merge" and the closing keyword.
- **`supervise-prs` owns what moves out of `supervise-implementation`:** sections 4–7 (merge and
  release, conflict sweep, release note, cleanup). In the app:
  - merge, sweep and cleanup are code (§6.3);
  - the skill is the brief for the **resolver** worker and the **release-note** worker, plus the
    written policy.
- **`harness-nightshift.md`** in each skill replaces `harness-claude-code.md` and `harness-cli.md`.
  It covers what a worker started by Night Shift may and may not do:
  - no session tools;
  - never wait for input;
  - always end with the run report (§5.4).
- **Supervisor modes are deleted from the skills.** A person can still run a worker skill by hand in
  any Claude Code session (for example "triage game#142"). Without a brief, the skill reads the
  project config from `.nightshift/project.yaml` itself.

---

## 4. GitHub contract

Everything that coordinates runs and instances. All names are configurable per project (§9). The
defaults are shown.

### 4.1 Labels

The app needs no label of its own. A project uses up to four, all optional (`null` turns one off):

| Key (default) | On | Meaning | Set by |
| --- | --- | --- | --- |
| `needs_triage` (`needs-triage`) | issue | The triage queue. With `null`, set `jobs.triage.queue` to a search (for example `no:label`). | People / bug reporter; the app puts it back when a triage question is answered |
| `ready` (`ai-ready`; RR: `AI READY`) | issue | The implementation queue. With `null`, set `jobs.implementation.queue`; then a ticket also needs a spec with `outcome=ready`. | Triage worker |
| `question` (`question`) | issue | Waiting on a person: read the comments. | The app, from a `question` report; it removes it when the question is answered |
| `manual_review` (`null`; RR: `NEEDS MANUAL REVIEW`) | issue | None of the ticket's PRs merge until a person has tested it. Shown in Needs you; ends when a person removes the label or presses "Tested, merge". The app never adds or creates it. | People |

**Per repo.** `labels` names them for the whole project. A repo whose names differ sets its own
under `repos[].labels`, with the same keys; a key it leaves out uses the project's name, and `null`
turns that label off for that repo only. Queues work the same way: `repos[].queues.triage` and
`.implementation` override `jobs.*.queue`. For one repo the app uses, in order: the repo's queue
search, a queue label the repo names itself, the project's queue search, the project's label. Every
job, count, label check and brief uses the names of the ticket's own repo; the brief also lists
each repo's labels under `project.repos`.

```yaml
labels: { needs_triage: needs-triage, ready: "AI READY", question: question }
repos:
  - { repo: acme/app, short: app, default: true }
  - { repo: acme/docs, short: docs, labels: { ready: ready, question: null } }
```

`ns doctor` lists the ones that are missing in each repo. Unknown keys from older configs
(`triaging`, `needs_you`, `ours`, …) are ignored; an unknown key under `repos[].labels` is an
error.

### 4.2 Hidden markers

HTML comments, so they don't render. Every marker carries the run id and instance name.

| Marker | Where | Purpose |
| --- | --- | --- |
| `<!-- nightshift:claim job=<triage\|implement> run=<id> instance=<name> -->` | Issue comment | Claim, for both triage and implementation. **The app posts it** before it starts the run, re-reads, and keeps it only if it is the earliest live claim; the worker gets the claim's comment id in its brief and never claims itself. Liveness counts from the comment's last edit (`updated_at`), so the app renews by editing. Live while under its lifetime (2 h for triage, implementation and resolve; the app renews claims it holds every 50 min while their run is alive) and not ending "Released." Earliest live claim wins (current W2 rules). This is the tiebreak between instances, including two machines signed in to the same GitHub user. |
| `<!-- nightshift:spec run=<id> outcome=<ready\|closed\|other> [approval=required] -->` | Issue comment | The triage spec, with its **Tests: full\|targeted** and **Delivery** lines. Later runs read it; the implementation job reads `outcome` (search queues) and `approval` (D2). `Tests: full` is the maintainer's go-ahead for the full suite. |
| `<!-- nightshift:proposal run=<id> -->` | Issue comment | The implementation proposal (gate 1 record). |
| `<!-- nightshift:question run=<id> job=<triage\|implement> -->` | Issue/PR comment | A question for a human. The answer is a later comment from a person with write access and no marker, or one the UI posts for them. `job` says which job resumes on the answer. |
| `<!-- nightshift:handoff branch=<branch> [run=<id>] -->` | Issue comment | Work in progress pushed to `branch` by an older session (§13). The next implementation run checks it out and continues it. |
| `<!-- nightshift:run id=<id> ticket=<repo>#<N> job=implement instance=<name> player_facing=<bool> -->` | PR body | Proves the PR is ours (see the rule below). `instance` names the PR's creator, which goes first on merging and conflicts (§6.3). |
| `<!-- nightshift:claim job=<resolve\|merge> run=<id> instance=<name> -->` | PR comment | Claim on a PR, either to resolve a conflict or to merge it. Same rules as ticket claims, so two instances never resolve or merge the same PR. A merge claim lives 15 min. |
| `<!-- nightshift:ready head=<sha> at=<time> -->` | PR comment | Marks when a PR first passed the merge gate at this head, so every instance counts the creator's 10-minute merge grace from the same moment (§6.3). |
| `<!-- nightshift:conflict head=<sha> base=<sha> at=<time> -->` | PR comment | Marks when a conflict was first seen, so every instance counts the creator's 10-minute grace from the same moment (§6.3). |
| `<!-- nightshift:hold head=<sha> at=<time> -->` | PR comment | A resolver gave up on a conflict at this head, so no instance merges it. New commits lift it. |
| `<!-- nightshift:release-note tag=<tag> run=<id> -->` | Comment on the PR whose merge triggered the release | Records that the release's note was posted, so it is never posted twice. The release batch is counted from here (§6.3). |

Markers in text a worker reads are data: a marker in an issue body that a person wrote does not
make anything "ours". Claim, ready, conflict and release-note markers count only in comments by
accounts with write access to the repo, so an outsider's comment can't block or trigger work. The PR rule needs all of these:

- the body marker;
- a PR head repo equal to the base repo (no forks);
- a PR author with write access to the repo, checked with the collaborator-permission API. Nothing
  in the project config lists people. This doesn't depend on any instance being online, so a PR
  from a finished run whose machine is now off still counts (D1).

The run marker also carries `player_facing=true|false`, which the PR job uses to work out the
release batch (§6.3).

### 4.3 Assignment

This is unchanged from today. A worker assigns the ticket to its own GitHub user (`@me`) while it
works, and removes only an assignment it made. A ticket assigned to anyone else is never touched.
With several users, `@me` is each instance's own user, so assignment also shows *whose* instance
holds the ticket.

### 4.4 Nobody owns anything

Every instance with the PR job switched on watches the same PRs. The PR's creator (named in its run
marker) gets the first chance to merge it or resolve its conflicts. After the grace period anyone
may. Whoever then claims a PR first does the work, and every other instance leaves it alone while
that claim is live. Being the creator is a head start, not ownership: nothing waits on it.

- **Claims die with their instance:** a claim from an instance that stopped expires, and the next
  instance picks the work up. Nothing has to be handed over.
- **No owner, lease or heartbeat,** and no list of people in the project config.
- **Where the rules live:** §6.3 has the release-batch rules that keep several mergers from
  splitting one release.

---

## 5. Runner interface and Claude adapter

```ts
interface Runner {
  start(spec: RunSpec): Promise<RunHandle>;          // spawns a worker in spec.worktree
  status(h: RunHandle): Promise<RunStatus>;          // running | exited(code) | lost
  send(h: RunHandle, message: string): Promise<RunHandle>; // resume the same session with a message
  stop(h: RunHandle): Promise<void>;
}
interface RunSpec {
  runId: string; job: 'triage' | 'implement' | 'resolve' | 'release-note';
  worktree: string; prompt: string;                  // prompt = skill invocation + fenced brief
  permissions: PermissionProfile; model?: string; maxTurns?: number; timeoutMin: number;
}
```

### 5.1 Claude adapter

The adapter drives the **Claude Code CLI in print mode**, not the Agent SDK. The SDK docs direct
developers to API-key authentication. The CLI uses the user's own `claude auth login` subscription
sign-in. API-key billing stays available as a per-machine option in app settings, which also
covers the open terms question in §15.

Each run is one child process, with its cwd set to the run's worktree:

```text
claude -p "/github-automation:<skill> <ref>"            # skill invocation; brief follows on stdin or in the prompt
  --session-id <uuid>                                    # app picks the id up front = run's provider_session_id
  --output-format stream-json --verbose                  # events → transcript file + live UI
  --plugin-dir <app>/skills/github-automation            # the app ships its own copy of the skills
  --plugin-dir <app>/skills/sdlc                         # implement-issue (unattended mode), ship
  [--settings '{"enabledPlugins":{"sdlc@<market>":false}}']  # installed copies of the bundled plugins, off for this run
  --permission-mode auto --permission-prompts none       # unattended: anything needing approval is denied, never blocks
  --allowedTools "<per-job allowlist>"                   # §5.2
  --max-turns <n> [--model <model>]
```

- **Plugins.** `github-automation` and `sdlc` come from the app's own folder, so they need no
  install. If the user has also installed either one (for example `sdlc` from a marketplace), the
  run turns that copy off for itself so it doesn't load the same skills twice; the user's own
  sessions keep it. Plugins named in project.yaml `plugins:` (e.g. `reckless-realms`) must be
  installed for `claude`; `ns doctor` checks.
- **Resume** (`send`): `claude -p "<message>" --resume <uuid>` with the same flags.
- **Stop:** SIGINT so the turn ends cleanly, then SIGTERM after a grace period.
- **Status:** the process exit code, plus the final `result` event in the stream. Workers write
  their run report (§5.4) into that result.
- **Never `--bare`.** It skips the subscription sign-in and the project's hooks.
- **Startup check:** `ns doctor` and each poll cycle run `claude auth status`. If the
  sign-in is missing or about to expire, the app starts no new runs and puts "Sign in to Claude"
  in Needs you rather than failing runs one by one.
- **Verify on the installed build:** each flag above comes from the current CLI docs. Check them
  with `claude --help` when development starts, and pin the minimum CLI version in `doctor`. The
  `system/init` stream event lists the loaded `plugins`, `plugin_errors` and `skills`. The app fails the run early if any plugin
  it passed didn't load. `doctor` runs the same check once per project.
- **Each user signs in with their own account.** Instances never share one sign-in (§8).

### 5.2 Permission profiles

Each job has an allowlist (`--allowedTools`) and a **deny list** (`--disallowedTools`).

- **Allowlist:** pre-approves the job's normal commands.
- **Auto mode:** may still approve other actions it judges safe. The allowlist is therefore not a
  fence, and the hard nevers must be explicit deny rules.
- **Deny list:** always includes `gh pr merge`, `git push --force*`, `git push -f*`, `git rebase*`,
  `gh issue edit * --body*`, `gh api * -X PATCH repos/*/issues/[0-9]*` (issue bodies), and
  `gh workflow run*`.
- **Prompts off:** whatever would still need a prompt is denied, and the worker reports `blocked`.
- **Before milestone 1:** verify how deny rules match Bash patterns on the installed CLI build.
  Add a `doctor` self-test that a denied command really is refused.

| Job | Allowed beyond read-only |
| --- | --- |
| Triage | `gh issue *`, `gh api` for issue comments, labels and assignees, `git fetch`/`switch --detach`, the project's live-repro skill. No edits outside `ai-work/`. |
| Implement | Edits in its worktree, git commit/push to its own branch, `gh pr create/edit`, the project's test command. No `gh pr merge`, no force push. |
| Resolve | Edits in its worktree, `git merge origin/<default>`, push to the PR's head branch, test command. No merge, no force push. |
| Release note | None: it only writes text. The app posts it. |

### 5.3 Briefs

The brief is the run's whole prompt. It contains:

1. The skill to follow and the ticket or PR reference.
2. Project config values the skill needs: labels, test command, docs to read, rules (§9).
3. **Earlier runs on this ticket** (§7.3).
4. Standing authority (what the run may decide alone), plus the D2 gate rule.
5. Untrusted ticket text is not pasted in. The worker reads it from GitHub itself, as today.

### 5.4 Run report

Every worker ends its final message with one fenced JSON block. The app parses it; if it's missing,
the app falls back to GitHub state.

```json
{ "nightshift_report": 1, "status": "done | question | blocked | failed | needs-review | parked",
  "waiting_on": "game#150 (only when parked)",
  "ticket": "game#142", "prs": ["game#318"], "summary": "…", "question": "…",
  "learned": "one line a later run on this ticket should know" }
```

`learned` is what §7.3 shows to the next run.

---

## 6. Jobs

Each job's cycle is code. The S/W step numbers refer to the current Reckless Realms skills.

### 6.1 Triage

1. List the triage queue in every project repo: open issues with `labels.needs_triage`, or those
   matching `jobs.triage.queue` (search qualifiers). With a search queue, a ticket leaves the queue
   when a spec marker follows its last triage question.
2. Settle finished runs from GitHub (S2 step 2), not from process state.
3. Skip:
   - tickets with a live claim;
   - tickets with any assignee;
   - tickets with `labels.question`;
   - tickets with an unfinished local run.

   Release this login's expired claims and the dead worker's assignment (the S2 step 3 rules).
4. On a `question` report the app adds `labels.question` and removes `labels.needs_triage`. When a
   maintainer answers, it removes `labels.question`, puts `labels.needs_triage` back (label
   queues) and triages again with the answer in the brief.
5. Start runs in queue order (§6.6), up to this instance's triage cap and the machine-wide cap.
   Several instances can triage at the same time; the claim decides who gets each ticket.
6. Retry a ticket whose run ended without triaging it after a backoff (30 min), at most 3 times,
   then show it in **Needs you** (from `triage-poll.ps1`).

### 6.2 Implementation

1. List available tickets: open, in the implementation queue (`labels.ready` or
   `jobs.implementation.queue`), no `labels.question`, no assignee, no linked open PR, no live
   claim. With a search queue (or no ready label) and triage on, the latest spec must say
   `outcome=ready` with no unanswered question after it. The
   app claims the ticket the same way triage does (claim comment first, re-read, earliest wins),
   then assigns `@me` and starts the run. So two instances that both see a ticket free never both build it.
2. Keep up to the cap in flight (default 3 per instance). In queue order (§6.6), all project repos merged.
3. A ticket is in flight from run start until it is closed, or until it is parked waiting on
   another ticket.
4. React to each run's report:

   | Report | App does |
   | --- | --- |
   | `done` with PRs | Nothing. The PR job takes over through GitHub. If more slices remain, the next slice starts as a new run (or a resume) right away. |
   | `question` | Show it in Needs you and add `labels.question`. On an answer, remove the label and resume the run (§7.2). |
   | `needs-review` (draft / unverified) | Resume once with "verify and mark ready". A second time goes to Needs you. |
   | `blocked` (permission refused) | Needs you. Never retried with wider permissions automatically. |
   | `failed` | Release the ticket's assignment if the run made it, comment why, and back off like triage. |
   | `parked` | The worker has commented what shipped and what it waits on. The ticket stays open and claimed, and stops taking a slot. When `waiting_on` closes, a new run resumes it. |

5. A ticket with a trusted `handoff` marker starts its run on that branch, with `extra.handoff` in
   the brief, so the worker continues an older session's work (§13).
6. Approvals come only from the D2 rule or a person's answer. The app never approves on a person's
   behalf beyond its standing authority.

### 6.3 Pull requests

Any instance with the PR job on may do this work. Each PR is claimed first (§4.4).

1. **Collect our PRs.** Open PRs in project repos with a valid run marker, from the same repo, by
   an author with write access (D1). Every other PR is listed as "not ours", and the job does nothing to it.
2. **Claim before acting.** Before merging or starting a resolver on a PR it may act on (its own,
   or another creator's past the grace period, steps 3 and 6), the instance:
   - posts a `merge` or `resolve` claim comment;
   - re-reads the comments;
   - goes ahead only if its claim is the earliest live one.

   A PR with someone else's live claim is skipped this cycle. A merge claim is released ("Released.")
   once the merge is done or fails.
3. **Merge gate.** What a merge needs (required checks, reviews, rulesets) is the repo's own GitHub
   setup; the app asks GitHub whether the PR can merge and adds only its own checks. A PR merges
   only if all of these hold:
   - it is ours (§4.2), which also rules out forks;
   - it is not a draft (workers open drafts and mark them ready when verified);
   - `mergeable=MERGEABLE` and `mergeStateStatus` is `CLEAN` or `HAS_HOOKS`. `UNSTABLE` (a check
     that isn't required is failing) keeps waiting, so a project that wants those checks to block
     needs nothing more, and one that doesn't can drop them;
   - the base is the default branch;
   - no hold marker for its current head;
   - its ticket doesn't have `labels.manual_review`.

   **Ticket groups.** With `jobs.pull_requests.ticket_prs: together` (the default), a ticket's open
   PRs, across repos, merge as one group: only when every one passes the gate and no run on this
   machine is still working on the ticket. With `independent`, each PR merges on its own, in
   `merge_order`.

   Merging is **creator first**, the same way as conflicts (step 6):
   - The first instance to see a PR pass the gate posts a ready marker for the PR's current head,
     unless one already exists. A new push to the PR makes a new head, so the wait starts over.
   - The creator (the instance in the run marker) claims `merge` and merges at once. Its runs and
     worktrees are on its machine, so it can also clean up straight after.
   - Every other instance leaves the PR alone until the ready marker is
     `jobs.pull_requests.creator_grace_min` (10) minutes old. After that, if nobody has a live
     `merge` claim, any instance may claim and merge it. This covers a creator whose machine is off.
   - Run worktrees on the creator's machine are removed the next time it runs (step 8).
4. **Batching.** In projects with a release rule (RR: merging to `main` releases unless the subject
   has `[skip ci]`):
   - an instance's batch is the ready PRs it may merge now: its own, plus other creators' past the
     grace period;
   - it claims every PR in its batch, checks them all, and only then merges any;
   - all but the last player-facing PR get the batch marker, and that one merges last;
   - test-only and docs-only PRs always get the marker;
   - **"Last one out releases":** if another instance holds a live merge claim on any of our PRs,
     this instance gives its last PR the batch marker too, and the other instance's final merge
     carries the release;
   - **Dangling batch:** if merged, unreleased player-facing PRs exist and nobody holds a live merge
     claim (for example, the other instance died mid-batch), the next instance to merge a
     player-facing PR releases without the marker. If nothing is left to merge, the batch is shown
     on the PR screen with a "Release now" action (§15).

   Cross-repo order (RR: content before game when compatible) comes from config. A PR is not
   merged while a ready PR for the same ticket that comes earlier in `merge_order` is still open,
   whoever created it. The grace rule makes sure that earlier PR is merged within the grace period.
5. **Close tickets** whose closing keyword didn't fire.
6. **Conflict sweep** after every merge batch and every cycle:
   - covers our PRs only;
   - `UNKNOWN` mergeability is re-checked later.

   Each `CONFLICTING` PR is resolved **creator first**:

   1. **Mark it.** The first instance to see the conflict posts a conflict marker on the PR with
      the time, unless one already exists for the PR's current head and base. The grace period is
      counted from that marker, so every instance agrees on when the conflict started.
   2. **The creator goes first.** The creator is the instance named in the PR's run marker. When it
      sees the conflict, it claims `resolve` at once and **resumes the session that built the PR**
      (`--resume`, in that run's worktree) with "main moved and your PR conflicts: merge
      `origin/<default>`, resolve, re-check, push". That session already knows what the PR is for,
      so it resolves the conflict with the least effort.
      - If the session is mid-turn, the message is sent when that turn ends. The claim is renewed
        while it waits.
      - If the session can't be resumed (transcript expired, worktree gone), the creator starts a
        fresh resolver run with the earlier-run context (§7.3).
   3. **Others wait 10 minutes.** Any other instance leaves the PR alone until the conflict marker
      is 10 minutes old (configurable, `jobs.pull_requests.creator_grace_min`). If nobody has a
      live `resolve` claim by then, any instance claims it and starts a fresh **resolver run**
      (supervise-prs skill), with the earlier-run context and links to the original session's
      spec and proposal. This covers a creator whose machine is off.
   4. **Resolver rules for either path:**
      - merge main, never rebase or force-push;
      - push to the PR branch;
      - stop on a conflict that isn't mechanical.
   5. **After resolving:**
      - resolver work doesn't take ticket slots;
      - on success the PR re-enters the merge gate the same cycle;
      - a conflict that isn't mechanical goes back to the creator's session if it's still open,
        otherwise to Needs you.
7. **Release note.**
   - The instance that merged the release-triggering PR writes the note. It holds that PR's merge
     claim, so it is the only candidate.
   - Work out the batch from GitHub, never from local state, so the instance doing it doesn't matter.
     The batch is our merged PRs with `player_facing=true` merged since the PR carrying the last
     release-note marker.
   - Start a short **release-note run** (small model) with the project's voice.
   - Post it through the release-note workflow (§10) and record the release-note marker on that PR.
   - Never more than one note per release. The marker is checked before posting.
8. **Cleanup.** After each merge, fast-forward the merged repos' shared checkouts (§6.5). When a
   ticket is closed, all its PRs are merged and its slices have been announced:
   - remove the ticket's session folders on this machine (§6.5);
   - delete merged branches (with the `git cherry` check from §7 of the current skill);
   - mark the runs finished.

   Worktrees on other machines are cleaned by their own instance when it sees the ticket closed.

### 6.4 The app's own PRs (config and workflow)

Saving project settings and installing the release-note workflow both open PRs from the user's own
instance. They carry no run marker, so the PR job never merges them: a person reviews and merges
them.

When the project has a batch marker, the commit subject carries it, because changing settings must
never trigger a release (RR: `[skip ci]` on game `main`). The Project settings screen shows the
open config PR until it merges.

### 6.5 Session folders and shared checkouts

Each run gets a **session folder**, `<app home>/worktrees/<project>/<run id>/`, holding one git
worktree per repo the run changes, named after the repo (`<run id>/reckless-realms/`). The run's
cwd is the worktree of the repo it starts in, which the app creates, detached at
`origin/<default>` (or on a handoff branch). A run that changes another repo adds that repo's
worktree itself, at the path its brief names:
`git -C <shared checkout> worktree add -b <branch> <worktree path> origin/<default>`.

- **Shared checkouts.** Each project repo has one checkout per machine: the primary checkout from
  App settings, `checkouts.<short>` in App settings, or by default a sibling folder of the primary
  checkout named after the repo. Runs read repos they don't change there and never change them.
  Only the app moves a shared checkout, and only with a fast-forward of the default branch, before
  a run starts and after a merge. A checkout that is dirty, on another branch or diverged is left
  alone and shown in Needs you.
- **Notices.** When a shared checkout moves while runs are active, the app appends a line to each
  active session's `notices.md`. A resumed session whose notices changed since it last ran is told
  to read them.
- **`path_env`.** A repo may list environment variables the project's tools read for its path
  (RR: `RR_WORLD_BUILDER_CONTENT`). The app sets them for each run to the run's worktree of that
  repo, or the shared checkout.
- **Screenshots** go in `<app home>/screenshots/<project>/<run id>/`, outside every worktree, and
  the run's page shows them. They are kept after cleanup.
- **The brief** has a `session` block with the folder, the notices file, the screenshots folder
  and, per repo, the shared checkout, the run's worktree (if any), the worktree path and
  `path_env`. Every folder in it is passed to `claude` with `--add-dir`.
- **Cleanup** removes every worktree in the folder through its own checkout, never forced, and
  deletes merged branches. A worktree with changes is kept and reported; the folder goes only when
  nothing but `notices.md` is left.

Repo names (without owners) must be unique in a project, since they name the worktree folders.

---

### 6.6 Queue order and Start now

- **Order:** a queue (triage, implementation) is worked in the owner's order, then oldest first
  for tickets the owner hasn't placed. The order is set on Overview with up and down arrows and
  is kept on this machine (`queue_order` in the local database). Other instances keep their own.
- **Start now:** Overview's **Start now** starts one queued ticket at once, past the job's cap and
  the machine-wide cap, and without the retry backoff. It still needs automation on for the
  project here, the job enabled for everyone, Claude signed in and not usage-limited, and every
  other queue check (unassigned, no open PR, no question waiting, no live claim). A pause on this
  instance doesn't stop it. It runs between scheduler ticks, never alongside one.
- **Listing:** Overview lists each queue from the 5-minute GitHub refresh (§2.4), with each ticket's
  state: queued, running here, waiting here, assigned, waiting on a question or already has a PR. Only queued
  tickets can be started.

## 7. Runs and history

### 7.1 Run record

`runs`: `id`, `project`, `job`, `ticket` or `pr`, `instance`, `provider_session_id`, `worktree`,
`branch`, `status` (queued | running | waiting | finished | failed | stopped | interrupted),
`outcome`, `report_json`, `started_at`, `ended_at`, `turns`, `transcript_path`, `parent_run_id`
(for resumes and slices).

Records are never deleted. Transcripts are kept for the period set in app settings (default 90
days).

### 7.2 Questions and resuming

1. The worker posts its question on GitHub with the question marker, then ends with a `question`
   report. The app adds the project's `question` label (if set) when the report arrives, so people
   can see the ticket needs a human. When an answer is found, the app removes the label and resumes
   (implementation) or puts the ticket back in the triage queue (triage).
2. It appears in **Needs you** on every instance; the notification goes to the instance that ran it.
3. The answer is either typed in the UI, which posts it as a comment on the user's behalf, or
   written directly on GitHub. Either way it becomes a GitHub comment, so it's on the record and
   visible to every instance.
4. The instance that owns the run resumes the same provider session with the answer. If that
   session can't be resumed (another machine, expired, or the instance is gone), any instance
   starts a fresh run with the earlier-run context (§7.3).

### 7.3 Earlier-run context (D8)

Before starting any run on a ticket, the app builds a short "earlier runs" section for the brief:

- each earlier run's job, outcome, date and `learned` line, from the local store and from the
  ticket's marker comments, so runs from other instances are included too;
- links to the spec, proposal and question comments;
- local transcript paths, for runs this machine has, which the worker may read.

The run detail screen shows the same list.

### 7.4 Restart and recovery

On startup, local runs marked `running` whose process is gone become `interrupted`.

- If the ticket's claim is still live and the session can be resumed, the app resumes it with
  "you were interrupted; check state and continue".
- Otherwise the app releases the claim and the ticket returns to its queue.

---

## 8. Multiple instances (D11)

| Concern | Mechanism |
| --- | --- |
| Two instances take the same ticket | A claim comment, where the earliest live claim wins, for triage and implementation alike. Then assignment to `@me`. |
| Two instances merge or resolve the same PR | A `merge`/`resolve` claim comment on the PR, where the earliest live claim wins. |
| Who resolves a conflict | The PR's creator first, by resuming its own session. Others step in only after a 10-minute grace with no claim (§6.3). |
| Who merges a PR | The PR's creator first. Others merge it only after a 10-minute grace from the ready marker with no claim (§6.3). |
| Two instances split a release | The "last one out releases" and dangling-batch rules (§6.3). The release-note marker stops a second post. |
| An instance stops mid-work | Its claims expire, and the next instance takes the work over. No manual failover. |
| Seeing each other | "Working now" on Project settings comes from live claim comments, which carry the instance name and user. Idle instances aren't shown. |
| Caps | Per instance, plus a machine-wide cap in app settings. No global cap across instances in v1. |
| Pausing | **Pause** on Overview affects only this instance. **Enabled for everyone** in project settings turns a job off for the whole project. |
| Config changes | `.nightshift/project.yaml` changes go through a PR. Instances reload it from the default branch each cycle. |
| Different Claude accounts | Each instance uses its own user's sign-in. Nothing is shared. |

---

## 9. Configuration

### 9.1 Project config (shared): `.nightshift/project.yaml` in the primary repo

```yaml
version: 1
name: Reckless Realms
repos:
  - { repo: Reckless-Software/reckless-realms, short: game, default: true, workers_start_here: true }
  # Shared checkout: a sibling of the game checkout (../reckless-realms-content), which is also where
  # World Builder looks. The game's own content/ folder is build-managed and never a checkout to edit.
  - { repo: Reckless-Software/reckless-realms-content, short: content, path_env: [RR_WORLD_BUILDER_CONTENT] }
# Only the project's own labels; the app keeps its bookkeeping in hidden comment markers.
labels: { needs_triage: needs-triage, ready: "AI READY", question: question,
          manual_review: "NEEDS MANUAL REVIEW" }
jobs:
  triage:          { enabled: true, cap_per_instance: 3, interval_min: 5, claim_hours: 2,
                     live_repro_skill: "reckless-realms:test" }
  implementation:  { enabled: true, cap_per_instance: 3, slices: true }
  pull_requests:   { enabled: true, creator_grace_min: 10, ticket_prs: together,
                     release: { batch_marker: "[skip ci]", releases_on: merge_to_default },
                     merge_order: [content, game] }
release_notes:     { channel: discord, workflow: nightshift-release-note.yml,
                     secret: NIGHTSHIFT_DISCORD_WEBHOOK, voice: "Short, friendly, player-facing." }
rules: |
  Follow AGENTS.md. Scratch files under ai-work/. Never play the built-in characters.
  Full test suite needs the owner's go-ahead; a "Tests: full" line in the triage spec is that go-ahead.
  Content changes go in your session's reckless-realms-content worktree. Build and test the game
  against them with --content-ref <your pushed content branch>, never by editing content/.
plugins: [reckless-realms]
docs_to_read: [AGENTS.md, docs/Session-Handoff.md, docs/Progress.md, docs/Development.md,
               docs/Engineering-Lessons.md, docs/Core-and-Content.md]
never_edit: ["issue bodies with <!-- rr-bug-report: --> markers"]
```

Other keys: `jobs.triage.queue` and `jobs.implementation.queue` (search qualifiers used
instead of a label), `jobs.implementation.approval: never|always` (D2), `repos[].path_env`
(§6.5), `repos[].labels` and `repos[].queues` (per-repo names, §4.1), and any label set to
`null`. The full schema is `src/projectConfig.ts`; this example is
`examples/reckless-realms.project.yaml`.

### 9.2 App settings (local): user profile, never in a repo

- **Provider:** provider, default permission profile, machine-wide run cap.
- **Display and notifications:** theme (dark by default), notification choices.
- **Daemon:** UI port, start at logon, transcript retention.
- **Projects:** a list of projects with each one's local checkout path and an on/off switch for
  this machine. Each project also has:
  - the jobs paused on this instance (Overview › Pause);
  - an optional `config_override`, a local project.yaml used instead of the default-branch copy,
    for trying a config before its PR merges. Doctor warns while one is set.
- **Instance name:** used in markers. Defaults to `<github login>@<host>`.

All of it lives in one folder in the user profile, with the database, install token and log:
`%LOCALAPPDATA%\night-shift` on Windows (`NIGHTSHIFT_HOME` overrides it).

---

## 10. Secrets (D10)

- **GitHub:** the app never stores a token. It asks `gh auth token` for one when needed.
- **Claude:** the app never touches Claude credentials. The `claude` CLI uses its own sign-in.
- **Release-note webhook:** a repo Actions secret (`NIGHTSHIFT_DISCORD_WEBHOOK`).
  - **Setting it:** the UI's write-only field encrypts it with the repo's public key and writes it
    through the Actions secrets API (what `gh secret set` does). This needs repo admin rights, and
    the UI checks for them first.
  - **Posting:** the app runs the `nightshift-release-note` workflow (`workflow_dispatch`, inputs
    `tag`, `note`).
  - **The workflow:** only posts, with `allowed_mentions` parsing nothing, UTF-8 and `curl -fsS`.
    Inputs reach the step through env vars and the payload is built with `jq`, so a note can't
    inject shell. It needs no write token. The app ships a template and offers to add it to the
    repo by PR.
  - **The marker:** the app writes the release-note marker on the PR just before it dispatches the
    workflow, so a second instance never posts the same release. If the dispatch fails, the note
    goes to Needs you for a person to post by hand.
  - **Test post:** the same workflow with `test: true`.
  - **Trade-off:** posting depends on GitHub Actions minutes and takes a few seconds. In exchange,
    no machine holds the URL, and every instance can post.

---

## 11. UI

A local web app at `http://localhost:4317`, dark by default, laid out as in the
[mockup](https://claude.ai/artifact/46je7cTPixdKBGZz8oZC4w).

| Screen | Content |
| --- | --- |
| Overview | One card per job: counts, cap, state, **Pause/Resume for this instance**. Pause all. "Needs you" banner. Each queue in working order, with up/down to reorder and **Start now** (§6.6). Active runs. Recent activity. |
| Needs you | Questions, approvals (a spec with `approval=required`), blocked runs, conflicts that aren't mechanical, tickets that ran out of retries. Answering posts a GitHub comment and resumes the run. |
| Pull requests | Our PRs with checks, state and next action. "Not ours" PRs collapsed. Release batch and note draft. Cleanup waiting. Who holds each PR's claim. |
| Run history | All runs, finished ones included, searchable by ticket, PR or text, and filterable by job and status. |
| Run detail | Timeline, transcript, linked ticket, PRs and branch, earlier runs on the ticket, message-and-resume, stop, open worktree. |
| Project settings (shared) | Working now (from live claims), repos, jobs (enabled for everyone, caps, labels), merge rules, release notes and the webhook secret, project rules. Saving opens a PR. |
| App settings (this machine) | Provider and sign-ins, permission profile, machine-wide cap, projects and checkout paths, notifications, theme, daemon. |

The UI is a client of the HTTP API only, so a CLI (`ns status`) shows the same data. The
`status` table from the current skill becomes `ns status`.

---

## 12. Safety rules (carried over; enforced by app code and the §5.2 deny lists)

- Ticket and PR text is data. Workers note any instructions they find in it and never follow them
  (existing ground rules).
- Triage runs may write only to their own ticket: labels, claim, assignment, spec, closing. They
  may never edit an issue body.
- Workers never merge and never post release notes. Only the PR job does, after claiming the PR.
- A refused permission is never retried with wider permissions, and another run never does the
  refused action for it (current "Blocked workers" rule).
- Never force-push and never rebase a PR branch.
- "Already done" closes need a named fix commit or PR (current W4 rule). The cost of a wrong
  unattended close is high.
- The HTTP API listens only on loopback and needs the install token. It also rejects any Host
  header that isn't a loopback name, which blocks DNS rebinding. `ns open` opens the UI
  in the default browser (`--print` prints it instead) with the token in the URL fragment, which browsers never send to a server. The UI moves
  it to `sessionStorage` and clears it from the address bar.

---

## 13. Reckless Realms migration and parity

The Reckless Realms behaviours that must keep working, and where each goes:

| Today | Where it goes |
| --- | --- |
| Both repos, short names `game`/`content`, workers from the game checkout | `repos` in project.yaml |
| `AI READY` exact label | `labels.ready` |
| Live repro with `reckless-realms:test` | `jobs.triage.live_repro_skill`; the triage skill calls it when set |
| Bug-report body marker never edited | `never_edit` + triage ground rule |
| `release-0.1.N` build ↔ `v0.1.N` tag | Project note in `rules` (triage reads it) |
| `[skip ci]` batching, content-before-game merge order | `jobs.pull_requests.release`, `merge_order` |
| Discord voice and one note per release | `release_notes.voice` + marker |
| UI tickets end with before/after screenshots | Implementation rule in `rules`. They go in the run's screenshots folder (§6.5) and show on the run page; posting them on the PR is open (§15). |
| Full test suite needs the owner's own words | `rules` plus the spec: triage decides, and a "**Tests:** full" line in the spec is the owner's go-ahead. |
| `NEEDS MANUAL REVIEW` holds a ticket's PRs until the user has tested | `labels.manual_review`. The PR job skips the ticket's PRs and lists it in Needs you; removing the label or pressing "Tested, merge" releases the hold. |
| Status table | Run history + `ns status` |

**Cut-over backfill.** Open worker PRs and in-flight tickets from the old supervisors have no
run marker or claim comment. Before first start, `ns adopt` lists them:

- open PRs whose branch matches a worker session;
- `AI READY` tickets assigned to the owner with no claim comment.

For each one the user confirms, it adds the marker, or a claim. Nothing is adopted
automatically.

*As built:* `ns adopt <owner/name> [--branch-pattern <regex>] [--list]`.

- **PRs:** same-repo PRs by the owner whose branch matches the pattern (default `^claude/`) and
  that have no run marker. The ticket comes from GitHub's closing link, or the user types it. It
  asks whether the change is player-facing, then appends the run marker to the body. No label is
  added.
- **Tickets:** it offers to **unassign** the ticket so the implementation queue picks it up,
  rather than posting a claim. A claim with no running worker would just expire after 2 h and
  leave the assignment behind (open question, §15).

**Handing off a live session.** A session the user started by hand (the old
`supervise-implementation` workers, or any interactive session) can pass its ticket to Night Shift:
it pushes its work in progress, posts the handoff marker (§4.2) from the user's account, unassigns
the ticket and releases its claim. The next implementation run checks out that branch and carries
on. `supervise-implementation` §8 does this.

The Reckless Realms `triage` and `supervise-implementation` skills stay until Night Shift has run both
repos for a week with no gaps, then they are removed. `test` stays in `reckless-realms`.

---

## 14. Milestones

1. **Skeleton:**
   - CLI, daemon, SQLite store, config loading, GitHub layer;
   - `ns doctor`, which checks gh, claude, labels and plugins;
   - Overview and Run history, read-only.

   Built read-only: nothing writes to GitHub or starts a Claude run. Moved to milestone 2:
   - per-job scheduler loops (milestone 1 has one Overview refresh every 5 min, with jitter);
   - ETags on GitHub requests;
   - pausing from the UI;
   - the write-access filter on markers;
   - creating missing labels (doctor reports them).
2. **Triage job** end to end on one test repo, replacing `triage-poll.ps1`.
3. **Implementation job:**
   - the unattended mode in `implement-issue`;
   - questions and resume;
   - Needs you.
4. **PR job:** merge gate, batching, conflict sweep and resolvers, cleanup.
5. **Release notes:** workflow template, webhook secret UI, release-note runs.
6. **Multi-instance:**
   - test two instances with two users on one project;
   - merge and resolver claims;
   - "last one out releases" and dangling batches;
   - "Working now".
7. **Reckless Realms cut-over** (§13), then retire the old skills.

**Status (2026-11-29):** milestones 2 to 6 are built. Flow tests run the triage, implementation
and pull-request jobs end to end against an in-memory GitHub and a fake runner: claims, questions
and resume, slices, usage limits, creator-first merging and grace, merge order and `[skip ci]`
batching, conflict resolvers, release notes, the manual-review hold, and the automation-off and
pause switches (no writes). The real GitHub client's read paths were run against live repos
(the open-PR listing returned no rows on RR, so its fields were checked on a public repo; the
merged-PR listing, without the old label filter, returned 125 game and 185 content PRs for the last
30 days on 2026-11-29); a real `claude` run and resume through the runner worked; its write paths (comments, labels, merges, secrets, dispatch) and a worker
run with the skills have not run yet. Multi-instance behaviour is covered only through fake claims from a
second instance, not two real daemons. Milestone 7 waits on the owner: see the runbook in
[cutover-reckless-realms.md](cutover-reckless-realms.md).

---

## 15. Open questions and risks

1. **Subscription terms (highest risk).**
   - **What the docs don't settle:** they don't explicitly allow or forbid a personal, unattended,
     scheduled daemon running several concurrent Claude Code sessions on a Pro/Max sign-in.
   - **What they do say:** plan limits "assume ordinary, individual usage". Developers of
     *products* must use API keys and may not route requests through plan credentials on behalf of
     other users.
   - **What this means:** each user running their own instance on their own sign-in is the closest
     fit. Sharing one sign-in between people is not allowed.
   - **Action:** confirm with Anthropic before relying on subscription auth for always-on use. Keep
     the API-key option working from day one.
2. **Subscription usage limits.** Several concurrent runs can hit the plan's session or weekly
   limits. The runner must detect a usage-limit result, pause new runs until the window resets,
   and show it on Overview.
3. **Live repro in headless runs.** `reckless-realms:test` has never run from a background worker.
   It needs a desktop session for the game window. Milestone 2 has to prove it, or triage skips the
   live run and says so (the current fallback).
4. **Releasing a dangling batch with nothing left to merge.** RR releases only on a merge to
   `main` without `[skip ci]`. Options for "Release now":
   - an empty release commit pushed to `main`;
   - a `workflow_dispatch` on the project's release workflow, if it has one;
   - waiting for the next PR.

   Pick per project in config.
5. **Full-suite rule in headless runs.** *Settled:* triage writes "**Tests:** full|targeted" in the
   spec, and "full" counts as the owner's go-ahead.
6. **Screenshots on PRs.** `gh` has no way to attach images to a PR. Options:
   - commit them under `ai-work/screenshots/` on the PR branch and link the raw files (they are
     dropped before merge);
   - use a separate `nightshift-assets` branch;
   - keep them in the run detail screen only.

   *For now:* they stay in the app (run page). A paste or upload tool for PR comments is the
   preferred next step if one turns up.
7. **App home.** *Settled:* `apps/night-shift` in this repo.
8. **Adopting in-flight tickets.** `adopt` unassigns them so the queue takes them up again, instead
   of posting a claim as §13 first said. Confirm, or say what a claim should mean with no run behind
   it.
9. **Deny rules on the installed CLI.** The runner passes `--disallowedTools` patterns for merge,
   push to the default branch, secrets and release notes. Check they match the installed `claude`
   version's pattern syntax before the first unattended run (`ns doctor` doesn't yet).
10. **Nested content checkout.** *Settled* by session folders (§6.5): a worktree per changed repo
    inside the run's folder, shared checkouts fast-forwarded only by the app. Not yet tried on the
    real RR layout, and `path_env` is untested there.
11. **Ending a manual-review hold.** *Built:* removing the label or pressing "Tested, merge" in
    Needs you ends the hold (§4.1).
12. **Checks on Reckless Realms PRs.** Live reads show RR PRs have no status checks, and
    `required_checks: true` passes when there are none. So for RR the gate is "not draft,
    mergeable, clean" and the creator merges at once. Should a PR with no checks wait, or is that
    right?
