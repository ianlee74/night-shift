# GitHub

GitHub support is three things: the `github` connector, four workers, and the "GitHub issues to
PRs" template. They replace Night Shift 1's triage, implementation and PR jobs. Nothing in them is
specific to one project. Labels, queues, prompts and merge rules are all config.

## Connector (`github`)

- **Scope:** one repo, or a project of several repos. Each entry is
  `{repo, default?, path?, defaultBranch?, labels?, queues?}`. `path` is this machine's checkout,
  which builders make worktrees from.
- **Token:** `gh auth token` (the default), or the connector's `token` secret. It is never logged.
- **Shared client:** every GitHub connector that uses the same token shares one client
  (`src/github/client.ts`):
  - rate-limit cooldowns;
  - conditional GETs with ETags;
  - spaced-out writes;
  - one GraphQL query per project for PR listings.
- **Intake queries:**
  - `{queue: "triage" | "ready"}`: the configured label queues;
  - `{label}` or `{search}`: open issues with that label, or matching those search qualifiers;
  - `{prs: "maintenance"}`: open PRs of ours that conflict with their base or fail checks;
  - `repos` limits any of them to some repos.

  The owner can set the order in which refs are worked (`order`); the rest go oldest first.
- **Tools:**
  - Read: `repos`, `viewer`, `get_issue`, `list_comments`, `list_issues`, `search_issues`,
    `get_pr`, `find_pr`, `list_prs`, `pr_reviews`, `read_file`.
  - Write: `comment`, `add_labels`, `remove_label`, `assign`, `unassign`, `close_issue`,
    `create_issue`, `create_pr`, `approve_pr`, `merge_pr`, `keep_claim`.
  - Tools reach only the configured repos.
- **Claims** (`claim: {method}` on the pipeline):
  - `comment`: hidden comment markers, shared with Night Shift 1 and other machines;
  - `assignee`;
  - `label`.

  Claims expire after 2 hours unless renewed with `keep_claim`. The default holder name is
  `<login>@<host>-ns2`.
- **Untrusted text:** issue and PR text is written by outsiders, and runs are told it is data, not
  instructions.

## Workers

- **`github-triage`:**
  - Researches an issue that's waiting for triage in the repo's checkout, using read-only tools.
  - Then it does one of three things:
    - posts a spec, swaps the triage label for the ready label, and hands the work on as **one**
      code change (it never splits work);
    - closes the issue;
    - asks a question on the issue.
  - The question can be answered in Night Shift or on the issue. Every couple of minutes, replies
    posted since the question are checked (`answersFromIssue`, on by default):
    - only replies from the issue's author or someone with write access count; others are never
      shown to the AI;
    - a quick AI check decides whether a reply answers the question, and each reply is judged once;
    - if it does, the question is answered with it and triage runs again.
  - Items from the ready queue, and PRs that need maintenance, skip the AI call.
- **`code-builder`:**
  - Gives each work item its own git worktree in the item's workspace, made from the local
    checkout. The checkout itself is never changed.
  - An agent run makes the change. The builder commits whatever is left and pushes the branch. It
    never force-pushes, and never pushes in a dry run.
  - On rework it resumes the same session in the same worktree.
  - For a PR that needs maintenance, it checks out the PR's branch, merges the base, and the run
    fixes what's left.
- **`pr-outlet`:** opens the PR (with a run marker and "Closes #N"), or finds one already open.
  With `approval`, it asks the owner first.
- **`pr-monitor`:** watches checks, reviews and whether the PR can merge.
  - Merged or closed: the work is done.
  - A conflict, failing checks, or a review asking for changes: rework, at most `maxReworks` times
    and never twice for the same commit.
  - A manual-review label: waits for the owner.
  - A required review: an approval goes to the owner, unless the PR is the connector's own, which
    GitHub won't let it approve.
  - Merging follows `merge`:
    - `auto`: merge when GitHub allows it;
    - `approve`: the owner approves each merge;
    - `never`: a person merges.

## Importing Night Shift 1

```powershell
ns import nightshift1 --dry-run
ns import nightshift1
```

The command is `import.nightshift1 {dryRun?, home?}`. It reads Night Shift 1's `settings.json` and
each project's `.nightshift/project.yaml` (or its override) **once**. For each project it makes a
GitHub connector, the four workers and a pipeline. **Automation is off** on all of them.

- It makes no GitHub calls.
- Re-importing a project reports "Already exists".
- A project whose PR job was on is imported with merging set to `auto`. Nothing runs until you
  turn automation on.

## Not carried over from Night Shift 1

- Batching PRs together and ordering merges.
- Release-note workflows.
- Adopting PRs.
- Creator grace: `creator_grace_min` is read from project.yaml but ignored.
- Slices and handoffs.
- The Tested button.

The engine now owns the queue, caps, retries and usage limits.
