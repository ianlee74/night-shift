# GitHub

GitHub support is four things: the `github` connector, git workspaces for agent builds, the
built-in `git-push` action, and two example pipelines. They replace the old GitHub workers
(triage, code builder, PR outlet, PR monitor). Nothing in them is specific to one project.
Repos, labels and prompts are all config.

The connector is one of two **code hosts**: Azure DevOps ([AZURE-DEVOPS.md](AZURE-DEVOPS.md)) has
the same core tools, inputs and result shapes (`src/codehost/tools.ts`), so everything below about git
workspaces, `git-push`, following PRs and the examples works with an Azure DevOps connection too.

The connector type is `blockable`: its instance has `blockers(ref)` (the issue's open `blocked_by`
links), so the built-in **Mark blocked** action can end an item and have its trigger run it again once
its blockers are closed (see the user guide, "Blocked items").

## Published releases

In a **Watch a connection** trigger, select GitHub, then choose **Published releases** under
**Watch for**. Enter a repository as `owner/name` or use the project's default.

```yaml
kind: connector
id: published
connector: github
query: { mode: releases, repo: ianlee74/night-shift, includePrereleases: false }
intervalSec: 300
```

The first successful check records existing release IDs. Later checks create one item per
newly published release, oldest first. Changing the repository or prerelease setting starts a
fresh baseline. Edits to release notes do not start new work. Drafts never qualify. Publication
is the signal, so assets added later may be missing. Use `get_release` to refresh the details.

The item has the release title (or tag), notes as its body, and the GitHub release URL.
Use `{{data.tag}}`, `{{data.repo}}`, `{{data.published_at}}` and `{{data.prerelease}}` in later steps.
Each entry in `data.assets` has a name, download URL (`url`) and size in bytes. Release items
cannot receive issue replies or use issue blockers.

Two GitHub-specific read actions use the same repository scope and require Contents read access.

- `list_releases` accepts `repo`, optional `includePrereleases` and optional `limit` (1–2,000).
  It returns published releases newest first. Both listing and polling scan up to 2,000 API entries.
- `get_release` accepts `repo` and an optional exact `tag`. Omit the tag for GitHub's latest stable
  release, which can differ from the most recently published one.

## Reporting from the app (`/report`)

The Assistant's `/report` files an issue in `ianlee74/night-shift` with a `github` connection (via
`create_issue`, applying only the labels `from-app`, `bug` and `enhancement` that exist). Its
screenshot is committed by the connector's `uploadImage` (not a tool, so agents can't call it) to
the `report-screenshots` branch (made from the default branch the first time) at
`screenshots/<date>-<id>.png`, and linked in the issue. That needs write access to the repo's
contents; if it fails the issue is still filed without the image.

## Connector (`github`)

- **Scope:** a connection is one GitHub account (its sign-in, merge method and API address); it
  lists no repos. Repos belong to projects: a project's `workspace.repos` entry is
  `{connector, repo, access, path?, defaultBranch?}`, where `path` is this machine's checkout that
  agent builds make worktrees from. For a pipeline in a project with a boundary the gateway makes
  the connector with those repos (`pipelineSchema` / `forPipeline`): tools reach only them, a
  missing `repo` means the first one, and short names work. Outside one, tools take any
  `owner/name` the account can see, and the tools that need a project access level
  (`delete_branch`, `create_pr`, `close_pr`, `approve_pr`, `merge_pr`) are refused; git
  workspaces need a project repo with a `path`. Settings from older versions (label queues,
  claims, `order`) are dropped when the connector loads.
- **Moving old repo lists** (`src/core/migrate-github.ts`, at engine start): a connection's old
  `repos` fill in `path` and `defaultBranch` on projects that already have those repos; a project
  without a boundary whose pipelines use the connection gets one (the repos, at `merge` where a
  pipeline merges or approves on it, else `pr`, plus the other connections its pipelines use);
  pipelines in no project go into a new project `<connection> repos`. Known checkouts are kept in
  the `github.checkouts` setting, for the Projects page's **+ Repo** and a GitHub connection's
  repo checklist (**Repos in <project>**). Then `repos` is dropped from
  the connection.
- **Sign-in** (`token`), never logged:
  - `gh` (default): the GitHub CLI's sign-in on this PC; work shows as you.
  - `secret`: a personal access token in the connector's `token` secret (fine-grained is best).
  - `app`: a GitHub App, so work shows as its own bot (`<slug>[bot]`) and reaches only the repos
    and permissions it's installed with. Set `appId` and paste the app's private key (.pem) as the
    `appKey` secret. The installation is found from the project's repos (or the app's only
    installation); set `installationId` when it's installed on several accounts. Night Shift signs
    a short JWT with the key, trades it for an installation token (an hour long, renewed five
    minutes before it runs out or when GitHub refuses it) and uses that for every call
    (`src/github/app-auth.ts`). The app needs Issues and Pull requests (read and write), Contents
    (read, or write to push), and Metadata (read); no webhook. Pushing from a git workspace still
    uses this PC's git credentials, so the commits stay yours; `git-push` credits the app's bot
    as co-author on them (see `git-push` below).
  - The setup wizard can make the app: **Walk me through making one** opens GitHub's new-app
    page through its URL parameters (`src/shared/github-app-setup.ts`: name, the permissions
    above, `webhook_active=false`, private; under an organization when one is named; on a GitHub
    Enterprise server when `apiBase` is set), then guides the App ID, the private key (pasted or
    read from the .pem file) and the install.
  - Each sign-in shows only its own settings and secret (`showWhen` on `appId` and
    `installationId`, `secretWhen` for `token` and `appKey`).
- **Shared client:** every GitHub connector that uses the same token shares one client
  (`src/github/client.ts`):
  - rate-limit cooldowns;
  - conditional GETs with ETags;
  - spaced-out writes;
  - the search slot (one search at a time).

  A GitHub App client is keyed by `apiBase + appId + installation + key hash` (`sharedAppClient`).
  Without an `installationId` the installation is found first (`AppTokens.installationId()`, from
  the repos, cached per app and repo set), so projects with different repo lists on one
  installation get the same client and share its rate-limit view.
- **Shared calls:** a connection's instances (one per pipeline that narrows it) get `ctx.shared`
  (`src/core/shared-calls.ts`, see WRITING-MODULES). Repo visibility, default branches, label
  events and last edits (by issue and `updated_at`) and issue priorities are read once for all of
  them. Write permission is shared for 20 seconds only (single-flight), so a removed collaborator
  stops being trusted as fast as before. `guardText`'s edited-since-OK read stays direct.
- **Triggers** (`kind: connector`, `query: {search}`): a GitHub issue search
  (`src/shared/github-search.ts`). Open issues unless it says otherwise: `is:issue` and `is:open`
  are added when it picks no kind (`is:pr`, `type:`) or state (`is:closed`, `state:`,
  `is:merged`…). `@today` and `@today-Nd` / `@today-Nw` become dates each check; `type:any`
  (issues and PRs) and `state:any` (open and closed) drop the defaults. The trigger panel builds
  the search as a sentence (`src/renderer/pages/pipeline/GitHubSearch.tsx`, model in
  `src/shared/github-search.ts`: `parseSearch` / `writeSearch` round-trip every condition and keep
  what they can't show as text). A condition with no value yet stays in the designer
  (`src/renderer/pages/pipeline/search-model.ts`) and is left out of the query. The query's `search` field is marked `widget: "github-search"`.
  `trigger.preview` runs the trigger's poll once without taking anything (Matches now), and
  `connector.read` calls a read tool (the label list comes from `list_labels`). A search naming
  no `repo:`, `org:` or `user:` runs once per project repo; in a project with no repos it must name one. In
  a project, a `repo:` outside it is an error and results from other repos are dropped. Old
  triggers' `{label, repos}` are read as `label:"…"` in those repos. Results are fetched oldest first
  (at most 300 a search). **Merged searches** (`src/github/search-merge.ts`): a search with no
  scope of its own goes through `ctx.shared.batch("search:<query>")`, so triggers of one
  connection that differ only in repos (any project) are answered by one search over the union
  (`repo:a repo:b … q`, chunks of at most `REPOS_PER_SEARCH` = 10 repos and `MAX_QUERY_LEN` = 1000
  characters: GitHub's documented limits are 256 characters outside qualifiers and five
  AND/OR/NOT operators; repeated `repo:` qualifiers are neither). A query with AND, OR, NOT or
  brackets (`isAdvanced`) is sent with `advanced_search=true`, the only mode where GitHub reads them;
  that mode ANDs repeated `repo:` qualifiers, so such a query is searched repo by repo as
  `repo:x (<query>)`. The results are split back per
  request and each issue is stamped with that request's configured repo spelling (GitHub
  returns its canonical casing, or the new name after a rename), so refs never change. A chunk
  that was cut off (`complete: false`), was refused (422 or any error but a rate limit), or
  returned a repo nobody asked for is searched again repo by repo, so `complete` means what it
  did. A search with its own `repo:`, `org:` or `user:` is shared only by exact text
  (`ctx.shared.once`, 20 seconds). Each instance still filters to its own repos. The query's optional `sort` then orders what was fetched, once over all
  repos together: `oldest` (the default: oldest first across all the repos), `newest`,
  `updated` (recently updated first) or `priority` (most urgent first, none last, ties oldest first). A
  priority comes from GitHub's Priority issue field, read with one GraphQL `nodes` query per 100
  issues (cached by issue and last update, read only when sorting by priority; if it can't be read
  it is logged once and treated as none). `priorityLabels` (most to least urgent) ranks issues with
  no GitHub priority. The sort applies to the oldest 300 matches. The engine leaves `sort` and
  `priorityLabels` out of the hash that notices a changed search. A poll says it is `complete` only when no search was cut off (300
  matches, or GitHub's `incomplete_results`); the type has `wholeResults`, so a trigger can run an
  issue again when it leaves its search and comes back (`whenBack`, see SPEC). Items carry `data` with `kind` (`issue` or `pr`), `repo`, `number`,
  `labels`, `assignees`, `author`, `association`, `trusted`, `state` and, for an issue, `type` and `priority` (the module's `itemData` describes them; the trigger
  panel and the rule editor list them). They are a snapshot from when the item was taken in, so a
  rule can sort on `data.labels contains '…'` instead of one trigger per label.
  A trigger still saved with the old `queue` or `prs: "maintenance"` stops with an error saying
  what to use instead; to follow PRs, use a monitor on `get_pr` or a schedule on `list_prs`.
- **Reply to source:** the connector is replyable. `reply-to-source` on an item from GitHub posts a
  comment on its issue or PR; cancelling the item deletes the comment.
- **Answers:** the type is `answerable`. `answers(origin, after)` gives an Ask me with `onSource` the
  comments after its question by people with write, maintain or admin access
  (`/collaborators/{login}/permission`, remembered for 10 minutes), on private repos too. This is
  stricter than `list_comments`, which also passes members and collaborators who can only read.
- **Hiding:** the type is `hideable`. A trigger with `hidePrevious` hides the previous item's
  comments on the issue when it runs again (`hide`: `GET /repos/{repo}/issues/comments/{id}` for
  the `node_id`, then GraphQL `minimizeComment` with `OUTDATED`; a deleted comment is skipped).
  `list_comments` leaves out minimized comments (`listComments` asks GraphQL which are
  `isMinimized`).
- **Tools:**
  - Read: `repos` (the project's), `account_repos` (every repo the account can reach), `repo_info`,
    `list_labels`, `list_issue_types`, `list_issue_links`, `viewer`, `co_author`, `get_issue` (with the issue's `type`), `list_comments`, `list_issues`, `search_issues`,
    `get_pr`, `find_pr`, `list_prs`, `pr_reviews`, `read_file`.
  - Write: `comment`, `add_labels` (returns a `remove_label` undo hint for each label that wasn't
    already there, so cancelling the item takes off only what it added), `remove_label`, `create_label` (`POST /repos/{repo}/labels`;
    a 422 `already_exists` is `{created: false}`, a 403 or 404 says to use the script; default color
    `ededed`; never changes an existing label), `update_issue` (title and/or body; cancelling the
    item puts the old ones back), `set_issue_type`, `link_issues`, `unlink_issues`, `assign` (reads the assignees first; cancelling the item
    unassigns only the logins it added), `unassign`, `close_issue`,
    `reopen_issue`, `create_issue` (optional `type`), `create_pr`, `approve_pr`, `merge_pr`, `close_pr`,
    `delete_comment`, `delete_branch`, `mark_pr_ready` (GraphQL `markPullRequestReadyForReview`),
    `enable_auto_merge` / `disable_auto_merge` (`enablePullRequestAutoMerge` /
    `disablePullRequestAutoMerge`; an error naming a disallowed repo, a clean status or a draft
    becomes `reason: not_allowed | clean | draft`), `update_pr_branch` (REST
    `PUT /pulls/{n}/update-branch` with the head it read; a 422 about a conflict gives
    `conflict: true`; refused for closed and fork PRs).
  - `get_checks` (read) reads the GraphQL `statusCheckRollup` of a commit, branch or PR's head:
    check runs and status contexts, `failed` being every one not SUCCESS, NEUTRAL or SKIPPED.
    `get_pr` gives `autoMerge` (`autoMergeRequest`) and `mergeCommit`.
  - Tools reach only the project's repos (in a project without a boundary, any repo, as above). `merge_pr` merges only when GitHub allows it (checks
    and reviews as the repo requires), the PR isn't a draft and targets the default branch, then
    deletes its branch, but not a fork's or one whose head moved after the merge; GitHub closes the issues
    it fixes. `delete_branch` never deletes the default branch. `merge_pr`, `approve_pr` and
    `delete_branch` take `sha` (7 characters or more, `src/codehost/commit.ts`): merging and approving
    fail when the head is another commit (the review is sent with `commit_id`), deleting keeps the branch.
    `search_issues` refuses `repo:`, `org:` and `user:` and drops results from other repos.
  - Issue types: `list_issue_types` reads `GET /repos/{repo}/issue-types` (enabled types only; a
    404 gives `[]`), which works for a user's repos as well as an organization's. `set_issue_type`
    sends `PATCH /repos/{repo}/issues/{n}` with `{type: "Bug"}` by name, or `{type: null}` to clear
    it, and refuses a pull request; it returns `previous` and an `undo` that puts the old type back.
    GitHub's 422 (no such type) comes back naming the types the repo accepts, or saying it has none.
  - Issue links (`src/codehost/links.ts`, shared with Azure DevOps): `link_issues` and
    `unlink_issues` take `{ref, relation, to}` (`to` is one ref or a list, all or none), where `relation` is what `to` is to `ref`. Blocking
    uses `/repos/{repo}/issues/{n}/dependencies/blocked_by`, parents `/repos/{parent repo}/issues/{n}/sub_issues`
    (`replace` sends `replace_parent`), and `related` GraphQL `addRelatesTo`/`removeRelatesTo`.
    `blocks` and `child` are the same calls from the other side. `list_issue_links` also lists
    `duplicate_of`; it isn't made here, because GitHub closes the issue to do it. A result has
    `changed`, and `undo` only when something changed. A GitHub server without related issues
    lists none.
- **Who can use which tools:** AI steps (Decide, AI Work) get read grants only, so they can
  research issues, PRs and files but never write. Every write is an action step:
  `connector: github`, `tool`, `input`.
- **What actions make, and undo:** `create_issue`, `create_pr` and `comment` say what they make.
  An action step that calls one links the issue, PR or comment on the item, and the pipeline's own
  GitHub trigger skips it. Cancelling the item undoes them: the issue is closed as not planned,
  the PR closed, the comment deleted. `create_pr` returns a PR that's already open for the branch
  instead of making a second one; that one isn't undone.
- **Untrusted text:** issue and PR text is written by outsiders. Prompts get it as item fields
  marked as data, not instructions. On public repos there is more: see the next section.

## Public repos and trust

On a public repo anyone can open, edit or comment on an issue. The connector (`trustGate: true`)
tells the engine who wrote each item; the engine decides (`gate` in `src/core/intake.ts`,
generic: any connection type with `trustGate` that returns `trust` gets it). Azure DevOps sets
neither, so nothing changes there. SECURITY.md has the user-facing threat model; the user guide's
"Public repos and who can write" has the rules in plain words.

- **Facts per item** (`IntakeItem.trust`, `src/connectors/github.ts` `trustOf`): `public` (`GET
  /repos/{repo}` → `private`, cached an hour; a repo that can't be read counts as public),
  `author`, `authorTrusted` (the issues API's `author_association` is `OWNER`, `MEMBER` or
  `COLLABORATOR`; otherwise `permission()` is admin, maintain or write), `self` (the author is the
  connection's own login: `viewer()`, or the App's `<slug>[bot]`), `association`, `textHash`
  (sha256 of title and body, short), `actsAsOwner` (not a GitHub App sign-in).
  For an author who can't write, and a search that needs labels (the `label:` conditions, read with
  `parseSearch`), it also reads `GET /repos/{repo}/issues/{n}/events` for who added each required
  label last (`labelEvents`), cached per issue and `updated_at`, and, when one is by someone who can
  write (or the connection itself), the last edit (`lastEdit`: GraphQL `lastEditedAt` and
  `editor`). If events or the edit can't be read, labels never make an item trusted. Items have no
  `version`: edits are noticed only through `textHash`, and `changedItems` stays inert.
- **The decision** (`gate`): an item is trusted when (1) its author can write and isn't the
  connection itself; (2) it is by the connection itself and Night Shift didn't make it from untrusted
  text (`created_refs` and the `create_issue` calls in `tool_calls`); or (3) every label the search
  requires was last added by someone who can write, or by Night Shift's own sign-in for an item that
  was trusted or OK'd when it did (`add_labels` calls in `tool_calls`, joined to `work.trust` and
  `approved_at`; no call on record is the owner's hand with `gh` or a token, unknown with an App), and
  the issue wasn't edited after the last of those labels. Otherwise the trigger's `untrusted`
  (`skip`, `ask`, `take`; unset: `skip` when `trust.public`, else `take`) applies. `skip` returns
  before `markSeen`, so the item is taken later if labelled. `ask` makes the item held with a needs
  of type `trust` (**Take it** / **Skip**).
- **Stored:** `work.trust` (`trusted`, `labelled`, `approved`, `untrusted`, or NULL: not checked or
  taken before this) and `work.approved_at`. A person's OK (**Take it**, or any Ask me answered for
  the item) sets `approved`. `trigger_state.public` records what the last check saw, for the canvas
  warning (`checkPipeline` warns on an explicit `take`, or a schedule on a code host, that reaches an
  agent with a git workspace or an action without an Ask me).
- **Tool reads** get `CallCtx.origin` (the Gateway fills it from the work id): the snapshot title and
  body, `trust`, `approvedAt`, `takenAt`, and `tainted()` for Night Shift's own comments and issues.
  On a public repo, with an origin that isn't itself `untrusted`: `list_comments` and `pr_reviews`
  drop what people who can't write wrote (`{comments, withheld}`, `{reviews, withheld}`), `get_issue`
  and `get_pr` give no body for another issue by such a person, and give the saved text with
  `editedSinceOk` for the item's own issue edited after the OK, unless everyone who edited it since
  (`editsSince`: body edits and title renames) can write. Without an origin nothing is
  withheld and such text is marked `trusted: false`. Titles in list and search results are not held
  back.
- **Issue templates** (#137): a template must not auto-apply a label that feeds a build pipeline.
  GitHub applies it as the author or its own automation, not as a person who can write.
- **Provenance depends on the logs.** `tool_calls` and `created_refs` aren't pruned. If retention ever
  does, move this to a table written by the gateway on `add_labels`.

## Git workspaces (agent builds)

A build step with `mode: agent` and `workspace: {type: git, connector, repo?, branchPrefix?, branch?}`
works in a git worktree (`src/core/git-workspace.ts`):

- **The repo** is the step's `repo`, else the item's `data.repo` (an item from a GitHub trigger),
  else the project's first repo. It must be one of the project's repos, with its `path` set.
- **The worktree** is made from that local checkout on a branch of its own
  (`<branchPrefix><item id>-<title>`; the prefix is the step's, else its project's, else
  `night-shift/`). The checkout itself is never
  changed.
- **A shared branch** (`branch`, e.g. `sdlc/issue-{{data.number}}`): `branchFromTemplate` fills each
  `{{field}}` only with a number or `[A-Za-z0-9_-]{1,64}`, then `safeBranch`. `addWorktree`
  (`remoteBranch`, `localBranch`) bases the worktree on `origin/<branch>` when the remote has it,
  else on `origin/<default>`, checked out `--no-track` as `<branch>--<item id>` so two items never
  hold one local branch; `GitWorkspace` gets `shared`, `local` and `start` (HEAD at creation, what
  the no-change count is measured from). **Lease:** before making one, the engine waits (`{kind:
  "wait", sec: 60}`) while another item has an open worktree of the same repo and branch
  (`openWorktrees`, items in a live stage only) or is making one (`takingBranches`, held in memory
  from just before the worktree is made until it's saved). A branch that resolves to the repo's
  default branch is refused. `addWorktree` decides whether the branch exists with `ls-remote`,
  fetches it explicitly (`+refs/heads/B:refs/remotes/origin/B`) and drops a stale tracking ref when
  the remote no longer has it. `git-push` pushes the item's worktree that still exists.
  `git-push` merges in a remote that moved, removes the clean worktree to release the lease, and
  records either the branch delete (it created it) or an optional `night-shift:revert-pushed`
  undo of `from..head` (see SPEC.md, "Running").
- **Other repos** (`src/core/multi-repo.ts`): an agent in a git worktree, in a project with other
  repos and a pipeline with an `open-prs` step, may change those at `pr` access or more with a `path`. `repoSet` gives the run an `add_repo`
  tool (through the bridge, beside `ask_advisor`) that makes a worktree next to the first one
  (`addRepo`, one at a time per item) and saves it in the item's `$repos` state (`extra`:
  `GitWorkspace[]`, each with the `step` that added it). Its branch is the item's, or for a shared one
  `<branch>-<home repo>`, so it can't be the other repo's own issue's; the home branch's lease covers it.
  `repoSetAccess` replaces `Edit(./**)`, which follows the agent's `cd`, with the full path of the
  `<item>-<step>` folder, gives that folder as an added folder up front (so a worktree made mid-run
  is in reach), and repeats the step's git rules as `git -C <worktree>`. Other repos' checkouts get
  only `Read`, `git show` and `git log`, and are never added folders: there, after a `cd`, the plain
  `git commit` rule would apply. A later agent step makes the worktrees again when a push removed them,
  and on a shared branch a later item's makes one of each other repo with an open pull request for it.
- **Their pull requests** (`src/core/item-prs.ts`): `open-prs` calls `create_pr` in each of
  `changed_repos`, home last, and only the last says `Closes`. `watch-prs` (a monitor) finds them by branch
  (`workRepos`: home `B`, others `B-<home repo>`, where the project gives `pr` or more), remembers them in the
  step's `prs` state so one that merged still counts, and `nextPr` picks the one to act on: closed, then
  needing something, then waiting, then the next to merge. `close-prs` closes them and deletes the branches,
  each only at the head it read, giving the ones it `kept`.
  All go through the gateway as the step, on each repo's own connection, so access and undo hold.
- **The run** gets read, edit and git status/diff/log/add/commit by default, and is told to
  commit its work and never push. Read grants add connector tools, read only.
- **After the run**, Night Shift commits whatever is left. Merge conflicts still in the worktree,
  or no change at all in any of the item's worktrees, go to Needs you. Otherwise the item gets `branch`,
  `base`, `repo`, `head`, `worktree`, `changed_repos` (`{repo, branch, base, head, worktree}[]`), `result` (the run's summary) and `session`.
- **No change:** the question quotes all the run said; a written answer resumes the run's
  session with it, and **Go on with no change** goes on as it is.
- **Rework:** when the build is reached again (an Ask me's `changes` wired back to it), it resumes
  the same session in the same worktree, with your note as `{{feedback}}`.
- **Read only:** `workspace: {type: repo, connector, repo?}` instead works in the project repo's
  `path` itself, with no worktree, branch or commits, and never asks about making no change. It
  gets a scratch folder outside the repo (`<home>/workspaces/<item>/<step>`, the run request's
  `scratchDir`): Edit and Write reach only that (`scratchAccess` in `src/core/projects.ts`; a
  chat with it from an Ask me too), and Codex works in it, reading the checkout by path. Default
  tools add git status/diff/log/show/blame; the project's shell commands aren't added. The repo
  needs `read` access or more.
- **Making worktrees** takes turns per checkout (`addWorktree`): git locks the checkout's config and refs.
- **Clean-up:** the worktree is removed when the item is done or cancelled. One with uncommitted
  work is kept and noted on the timeline. The item's empty folders are removed too (including the
  emptied `<item>-<step>` folder); folders holding files stay.
- **Projects:** a project with a boundary (`workspace` in `src/core/config.ts`, rules in
  `src/core/projects.ts`) narrows the GitHub connector to its repos (`pipelineSchema` /
  `forPipeline`) and gives each an access level, `read < branch < push < pr < merge`. A worktree
  needs `branch`, `git-push`, `delete_branch` and `update_pr_branch` need `push`, `create_pr`,
  `close_pr` and `mark_pr_ready` need `pr`, `approve_pr`, `merge_pr` and the auto-merge tools need
  `merge`. Its `worktrees` settings choose where the
  worktree goes (`data`: the app's default worktree folder, `<folder>/<project id>`, set in
  Settings → App, else the data folder; `beside` the checkout; or a `folder`), the branch prefix, a setup
  command run once in each new worktree (a repo's own `setup` wins, and is the only one run for a
  repo added with `add_repo`), a cap on items with open worktrees, and how long a failed item's
  worktree is kept.

## `git-push`

An action with `function: git-push` pushes the branch of the latest git build in the item
(or the build step named in its `config.step`). It never forces. A push that made the remote
branch records it, so cancelling the item deletes the branch. It also pushes the item's branch in
every repo added with `add_repo` that has commits, after checking `push` access to all of them; a push
that fails leaves the pushed ones marked, and the next try pushes the rest. Shared branches are let go
only once all are out, and an added repo with no commits loses its worktree. It writes `branch`, `head`,
`repo`, `base` (the home repo's, or the first pushed one's when home has no branch on the remote) and
`changed_repos` for the steps after it, e.g. `open-prs`, or an action that calls `create_pr` with
`head: "{{branch}}"`.

A branch with no commits that `origin/<base>` doesn't have (the build was told **Go on with no
change**) isn't pushed: the timeline says "nothing to push" and that branch of the item ends at
`git-push`, so no `create_pr` runs for it. If `create_pr` is still called for such a branch, it
fails with "There's nothing to open a pull request for", without retries. Failed GitHub calls
include the `errors` GitHub sends with a 422, not only its "Validation Failed".

When the build's GitHub connection signs in as a GitHub App, `git-push` first adds
`Co-authored-by: <app>[bot] <id+<app>[bot]@users.noreply.github.com>` to each commit the remote
doesn't have yet, so GitHub shows the app beside you. Author, committer and dates stay yours;
only the message changes (so the commit ids do). Commits already pushed are never reworded, so no
push is forced. A branch with signed commits is left as it is, with a note in the item's log.

## Following a PR

There's no PR monitor function. A monitor step can poll a PR: `connector: github`,
`tool: get_pr`, `input: {ref: "{{pr}}"}`, `everySec`, and rules on its result that pick an output,
e.g. `result.state == 'MERGED'` → `merged`. While no rule holds, it checks again after
`everySec`. Merging is a `merge_pr` action (behind an Ask me if you want to approve each merge).

A rework only carries your note from an Ask me (`{{feedback}}`), so a review asking for changes
should go through an Ask me before it goes back to the build.

## Sample pipelines

`ns example list` lists the samples and what each needs; `ns example show <id>` lists its
questions and `ns example add <id> --project <p> --set name=value …` adds one. The YAML is in
`ns call example.list --json`, or start from one on the Pipelines page (**Start from a sample**).
They ask which connection, repo and checkout to use, so nothing is edited by hand. Two of them
use GitHub: `issue-to-pr` and `ask-the-bot`; `stuck-prs` works with GitHub or Azure DevOps.

- **`ask-the-bot`:** Slack questions and new GitHub issues (`{label: needs-triage}`). An AI triage with a
  read grant on GitHub checks App A reports against open issues and rates their severity. Severe
  ones are fixed now: an agent build in a git worktree, an Ask me "Check it" with the build's
  session (`changes` goes back to the build), `git-push`, `open-prs`, then a reply to the source.
  The rest go to the backlog with `create_issue`. A duplicate from GitHub gets a comment on the
  original and is closed.
- **`stuck-prs`:** a schedule trigger at 9:00 on weekdays calls `list_prs`, keeps PRs whose
  `mergeable` is `CONFLICTING`, and makes one item per PR (key `{{ref}}`, at most once a day). An
  Ask me offers nudge (a `comment`), close (`close_pr`) or leave.

## Removed with the old workers

These went with the stage engine, and the connector no longer has them: claims shared with other
machines (comment markers, assignee and label claims, `keep_claim`), label queues and `order`,
the `prs: "maintenance"` trigger, hold and run markers, and the Night Shift 1 project file.
