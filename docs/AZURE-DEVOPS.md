# Azure DevOps

The `azure-devops` connector is the second **code host**, beside `github` ([GITHUB.md](GITHUB.md)).
Both implement one contract (`src/codehost/tools.ts`): the same tool names, inputs and result
shapes, the same project access levels, and the same trigger search language. Git workspaces,
`git-push`, the Projects page and the examples work with either; a pipeline moves from one to the
other by changing its connection ids (and its repos to the other host's).

Files: `src/connectors/azure-devops.ts` (the connector), `src/azure-devops/client.ts` (REST,
sign-in, rate limits), `src/azure-devops/search.ts` (search → WIQL and PR filters). Tests:
`test/azure-devops/` against an in-memory organization (`fake.ts`). It has not been run against a
live organization in CI; the REST paths and bodies follow Microsoft's api-version 7.1 reference.

## Connection

- **Scope:** one organization (`organization`, the name in `dev.azure.com/<name>`, or that whole
  address) or an Azure DevOps Server collection (`serverUrl`). No repos: they belong to projects,
  as `project/repo` (`codeHost.repoPattern` allows spaces; no `/` or `\`).
- **Sign-in** (`token`), never logged:
  - `secret` (default): a personal access token in the `token` secret, sent as basic auth.
  - `az`: `az account get-access-token --resource 499b84ac-1321-427f-aa17-267ca6975798`; renewed
    five minutes before it expires, and once on a 401.
  - `app`: a service principal: `tenantId`, `clientId` and the `clientSecret` secret, traded with
    Microsoft Entra (client credentials, scope `499b84ac-…/.default`) for an hour-long token.
- **Shared client:** one per organization and sign-in. A 429 pauses calls until `Retry-After`
  (or a minute); writes are spaced 250 ms apart; at most four calls at once. Azure DevOps' 203
  (a sign-in page) is read as a refused sign-in.
- **Settings:** `workItemType` (what `create_issue` makes, default `Issue`; the setup and All settings
  show a dropdown of the organization's types, with **Type another…** and a text box if the lookup
  fails. The host command `azure-devops.work-item-types` reads them: `account_repos` → the distinct
  projects (at most 25, four at a time) → each project's `workitemtypes`, with disabled and hidden
  test/review types dropped, so projects without repos aren't listed) and `mergeMethod`
  (`merge` → `noFastForward`, `squash`, `rebase`).

## Mapping onto the contract

- **Refs:** work items `Project#123` (also `#123`, `123`: ids are unique in the organization);
  pull requests `Project/Repo!45` (also `short!45`, and GitHub's `Project/Repo#45`). A ref with
  `!`, or with a slash before `#`, is a pull request in every tool: `comment`, `add_labels` and the
  others never read `Project/Repo#45` as work item 45, and work item tools (`close_issue`…) refuse
  it. `get_issue` on a pull request returns it with `isPR: true`, as on GitHub.
- **Scope:** in a project boundary, PR and repo tools reach only the project's repos; work items
  only in the Azure DevOps projects those repos are in (checked by reading the work item).
- **Work items:** read with `$expand=links` (one) or `workitemsbatch` (200 at a time); body from
  `System.Description` (or `Microsoft.VSTS.TCM.ReproSteps`), HTML turned into text. Written bodies
  and comments are text escaped into HTML; a body that already is HTML (an undo putting back the
  old one) is sent as it is. Tags are `System.Tags` (`a; b`). One assignee (`System.AssignedTo`).
- **Open and closed:** a state in the Completed or Removed category of any type in the project
  (`workitemtypes`) is closed. `close_issue` sets the type's first Completed state (`not_planned`:
  Removed, if the type has one); `reopen_issue` the first Proposed (else InProgress) state.
- **Types:** `list_issue_types` lists the project's enabled `workitemtypes`. `set_issue_type`
  patches `System.WorkItemType` (Azure DevOps' Change type), returning `previous` and an `undo`;
  `type: null` is refused, since every work item has a type. `create_issue` takes an optional
  `type` instead of the `workItemType` setting.
- **Links:** `link_issues`, `unlink_issues` and `list_issue_links` (`src/codehost/links.ts`) work on a
  work item's `relations` (`$expand=relations`). `LINK_TYPES` maps each relation to a link type:
  `blocked_by` is Predecessor (`Dependency-Reverse`), `parent` is `Hierarchy-Reverse`. Adding patches
  `/relations/-`; removing is by index, with a `test` on `/rev` so a stale index is refused. Other
  link types (custom ones) are listed under their own name; links to another organization aren't.
- **Comments:** work items through `wit/workItems/{id}/comments` (7.1-preview.4). Pull requests
  through threads; a comment's id is `thread × 1000 + comment`, so `delete_comment` finds both.
- **Pull requests:** `status` active/completed/abandoned → `OPEN`/`MERGED`/`CLOSED`;
  `mergeStatus` succeeded/conflicts → `MERGEABLE`/`CONFLICTING`; reviewer votes →
  `reviewDecision` (any negative vote: `CHANGES_REQUESTED`; required reviewers all approved, or
  any approval when none is required: `APPROVED`); policy evaluations → `checks` and a `BLOCKED`
  `mergeState` while a blocking policy hasn't approved. `closingIssues` are the linked work items.
- **Merging:** the same gate as GitHub (open, not a draft, `MERGEABLE`, `CLEAN`, into the default
  branch, `sha` still the head), then completes it with `lastMergeSourceCommit`, deleting the
  source branch and transitioning linked work items, and waits up to five seconds for completion
  (`pending: true` if it hasn't finished).
- **Ready, auto-merge, checks:** `mark_pr_ready` patches `isDraft: false`. `enable_auto_merge`
  sets auto-complete (`autoCompleteSetBy` = the connection's user, with `completionOptions`: the
  merge strategy, deleting the source branch, transitioning work items); `disable_auto_merge` sets
  it back to the zero GUID. `get_pr`'s `autoMerge` is whether auto-complete is set, and
  `mergeCommit` is `lastMergeCommit` once completed. `get_checks` resolves the ref to a commit and
  reads its statuses (`commits/{sha}/statuses`). `update_pr_branch` throws: Azure DevOps has no
  Update branch, so merge the base in with an AI Work step on the branch.
- **Branches:** `delete_branch` reads the ref and updates it to forty zeros; never the default.
- **Labels:** `list_labels` lists the project's tags; PR labels through the PR labels API.
  `create_label` throws: Azure DevOps makes a tag the first time it is put on a work item, and its
  REST API has no "create tag" call. **Setup…** therefore shows a missing tag as **Missing (made on
  first use)**, and work item types (`list_issue_types`) are only reported, never created.
- **No equivalents:** `co_author` is null (no bot e-mail); `list_comments` gives `canWrite: null`;
  `assign` on a pull request is refused.
- **No trust gate:** Azure DevOps has no author association and its public projects are rare, so its
  triggers have no **From people who can't write to the repo** setting and nothing is withheld from
  AI steps (`list_comments` and `pr_reviews` give `withheld: 0`). GitHub's rules are in GITHUB.md,
  "Public repos and trust".

The connector type is `blockable`: **Mark blocked** reads the work item's Predecessor links
(`blocked_by`), and its trigger runs the item again once they're all closed (see the user guide,
"Blocked items").

## Trigger search

`planSearch` reads the search with the designer's model (`parseSearch`), so the same text works
for both hosts, and writes one WIQL query per Azure DevOps project for work items, plus a filter
for pull requests listed per repo. Defaults match GitHub's: open work items unless the search says
`is:pr`, `type:any`, `is:closed`, `is:merged`, `state:any`. Test and code review work item types
are left out unless `wit:` names types. Supported: labels (tags), `no:label`, `author:`,
`assignee:`, `no:assignee`, `wit:`, `area:`, `iteration:` (UNDER), `created:`, `updated:`,
`closed:`, `merged:`, `comments:`, `draft:`, `review:`, `review-requested:`, `reviewed-by:`,
`head:`, `base:`, `in:title|body`, words, and `repo:project/repo`. Anything else (`org:`,
`mentions:`, `AND`/`OR`, …) is an error naming it. The trigger's optional `wiql` adds a raw WIQL
condition. The designer shows only these (`conditionsFor("azure-devops")`).
