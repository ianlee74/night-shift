## What you get

You write a GitHub issue. The pipelines work out what it asks for, write a spec, build it, open the pull request and merge it, and ask you only when they are stuck or need a decision. Everything happens on one branch, `sdlc/issue-<n>`, and in one pull request per issue. If the change also belongs in other repos of the project, each of those gets a branch and a pull request too.

It suits a repo whose tests you trust, because passing checks are what let a change merge. A pull request that has had no checks at all for 10 minutes merges too. To look at more before it merges, add one of the review labels below. To stop after a written intent, add SDLC 1 on its own.

## How an issue moves

1. **SDLC 1 Intent (triage)** reads the issue and the code, changing nothing. It posts what is asked and why as a comment, and sets the issue type to Bug or Feature. An issue that holds several independent changes is split instead (see below).
2. **SDLC 2 Spec and plan** first reads the issue's blocked-by links: with an open blocker it stops there and takes the issue again once every blocker is closed. Otherwise it assigns the issue to you (see below), then decides whether to go on. It closes an issue that needs no change, links the issues that block it and waits for them in the same way (if they have all closed meanwhile, it goes on to the spec), splits one that holds several independent changes, or writes a spec and plan under `docs/specs/<n>/` and opens a draft pull request. If it isn't sure a change is needed, it asks you.
3. **SDLC 3 Build** follows the plan on the same branch, with tests. It writes a short decision record in `docs/decisions/`, removes the spec, marks the pull request ready and turns on auto-merge. If it changed other repos, it opens a pull request in each and leaves auto-merge off.
4. **SDLC 4 Keep PRs mergeable** follows the pull request until it merges. It brings the branch up to date, resolves conflicts and fixes failing checks, with three tries at each before it asks you. Checks that look flaky are run again instead, three times at most per issue; after that they get a fix like any other. After the merge it looks at the base branch's checks.

### Who it's assigned to

SDLC 2 assigns the issue to the login in **Assign to** when it takes it. The default, `@me`, is the GitHub connection's own account, which is you if the connection signs in as you; with a GitHub App connection, put your own login in **Assign to** on SDLC 2, SDLC 3 and SDLC Reset. It stays assigned while the spec is written, reviewed and built. SDLC 3 unassigns it once the build is done, whether the pull request then auto-merges or waits for a review. SDLC 2 leaves an issue alone if someone else is assigned to it.

It is unassigned earlier when the issue doesn't go on to a build: SDLC 2 closes it, links blockers (it is assigned again when it is taken back up), or splits it (each part is assigned when it reaches SDLC 2). Choosing **leave it** after a failure in SDLC 2 or 3, or after SDLC 3 finds no pull request, unassigns it too, and so does **SDLC Reset**. Cancelling an SDLC 2 or SDLC 3 item unassigns it too: both pipelines have a **When cancelled** path that, after the undo, removes `sdlc:running` and `sdlc:needs-you` and unassigns the person in Assign to. If you answer **Yes, it can be picked up again** in the Cancel dialog, the same pipeline takes the issue in again at its next check (its labels still say where it is); **No, never run it again here** leaves it alone, so use that when you mean to handle the issue yourself.

### When an issue holds several changes

Some issues are really a list: unrelated follow-ups in a checklist, or items the author asks to have split out. SDLC 1 splits such an issue without asking you. Each part becomes a new issue with its own intent at the end of its body, already at `stage:intent-ready`, so SDLC 2 takes each one on its own. The new issues are sub-issues of the original, which gets a comment saying why it was split and the `sdlc:split` label, and leaves the pipelines. SDLC 2 can split an issue too, if one gets that far; its parts start over at SDLC 1 with the starting label.

The original stays open, so the people following it still see the parts and their progress. **SDLC Close split issues** checks it every hour and closes it, with a comment, once every part is closed, however each was closed. If the original ends up with no sub-issues (you unlinked them), it asks you whether to close it.

Opening the parts is all or none: if one can't be opened, those already opened are closed again and the step fails. Cancelling the item that split an issue closes its parts, and cancels the open items the other pipelines took from them, each with its own undo. Items that are already done are kept, so a part whose pull request has merged stays merged. The cancel dialog lists both.

### When a change needs several repos

An issue is filed in one repo, but its fix may belong in another, or in both. SDLC 3 changes whichever of the project's repos it has to, without asking: the project's list of repos is your approval. In the other repos the branch is named after the issue's repo too, such as `sdlc/issue-12-my-game`.

SDLC 4 then follows all the pull requests together. It merges none until every one of them can merge, then merges the other repos' first and the issue's own last, which closes the issue. If one is closed, or a later one can't merge after another has, it stops and asks you, and says which have merged. Nothing is reverted. Only the issue's own repo has its base branch checked after the merge.

### When a release is published

**SDLC 5 Release announcements** isn't handed issues. It checks the repo every five minutes for newly published stable releases (not pre-releases), takes one at a time, and has AI write a short, playful announcement from the release's title, version, link and notes. It groups similar changes, never invents any, skips notes it can't make sense of, and says so only when the notes are empty or hold no change it understands. Then it posts the announcement through your Discord connection: as its bot, to the channel you choose, or to the channel its webhook belongs to when you choose none.

It doesn't ask you first: publishing the release is the go-ahead. The post isn't retried, so a hiccup never posts it twice; a failure comes to **Needs you**. Its first check only records the releases already there, so adding it never announces old ones.

**SDLC Reset** works from any stage. It cancels the work on the issue, closes the pull requests, deletes their branches, clears the labels, unassigns you and sends the issue back to SDLC 1.

## Labels

Labels are how the pipelines hand work to each other, so anyone can see on GitHub where an issue is.

| Label | Added | Removed |
| --- | --- | --- |
| `needs-triage` | By you, on a new issue. SDLC Reset adds it back. | By SDLC 1, once the intent is posted. |
| `stage:intent-ready` | By SDLC 1, once the intent is posted. Put it back yourself to have the spec rewritten from the pull request's comments. | By SDLC 2, once the draft pull request is open. It stays on a blocked issue, and on one closed as needing no change. |
| `stage:spec-ready` | By SDLC 2, once the draft pull request is open. | By SDLC 3, right after it adds `stage:built`. |
| `stage:built` | By SDLC 3, once the pull request is marked ready. | By SDLC 4, when the pull request merges. It stays if the pull request is closed without merging. |
| `sdlc:running` | By SDLC 1, 2 and 3, as their first step. It keeps the other pipelines off the issue. SDLC 4 doesn't use it. | By the same pipeline when it finishes. After a failure it stays until you answer. |
| `sdlc:needs-you` | By any pipeline that stops for you. | By the pipeline, when you answer. **leave it** keeps it on until you remove it. |
| `sdlc` | By SDLC 2, on the pull request. | Never. |
| `review:intent` | By you, to hold the issue before SDLC 2. | By you, to let it go on. |
| `review:spec` | By you, to hold the issue before SDLC 3. | By you, to let it go on. |
| `review:design` | By you. It holds the issue at the same place as `review:spec`. | By you, to let it go on. |
| `review:code` | By you. SDLC 3 leaves auto-merge off, and SDLC 4 waits, looking again every five minutes. | By you, to let it merge. |
| `sdlc:reset` | By you, at any stage. | By SDLC Reset, just before it adds `needs-triage`. |
| `sdlc:split` | By SDLC 1 or 2, on an issue they split into sub-issues. | Never: SDLC Close split issues closes the issue once every part is closed. |

`needs-triage` is the default for **Label that starts it**. SDLC 1, SDLC 2 and SDLC Reset must use the same one.

## When it asks you

Each question waits in **Needs you** and is also a comment on the issue. Answer in either place; on the issue, only people who can write to the repo can answer. It asks when:

- a step fails after its retries (when steps run side by side, as in SDLC 1 and SDLC Reset, the first failure stops the others, so you're asked once, and told which had finished);
- the spec or the build needs you to choose between options;
- the build can't finish without a command it isn't allowed to run (see below);
- SDLC 2 isn't sure a change is needed (this one adds no label);
- SDLC 3 or 4 finds no open pull request;
- SDLC 4 has used its three tries;
- one of several pull requests is closed without merging while the others wait or have merged;
- the base branch's checks fail after a merge. Nothing is reverted.

### When a command isn't allowed

The build and fix steps may run git, `npm ci`, `npm install`, `npm view`, `npm test` and `npm run`. `npm install` lets them add a package the change needs, and a package's install scripts can run on your computer. Remove it from the steps' tools if you don't want that.

When SDLC 3 can't finish without another command, its question names the entry to add. Answering can't allow it:

1. Add the entry to **Tools it may use** on **Build it**, and save.
2. On the item, use **Retry from…** with **Build it** and **As it is now**. The item otherwise keeps the version it started on.
3. Remove `sdlc:needs-you` from the issue.

## Set it up

1. Add the pipelines to one project, with the same GitHub connection and repo. The connection needs Merge access, because SDLC 3 and 4 push and merge. Add any other repos a change may need to the project too, each with its **Local checkout** and Merge access; with Open PR access, SDLC 4 asks you when it's time to merge there.
2. On each pipeline, press **More ▾ → Setup…** to check the labels and create the missing ones.
3. Allow auto-merge in the repo's GitHub settings if you can. Without it, SDLC 4 merges the pull request itself.
4. If the project isn't built with npm, add its commands to **Tools it may use** on the build and fix steps.
5. Open each pipeline, review every step and press **Mark reviewed** (a pipeline can't start until then), then start SDLC 1. Try it on one small issue, with `review:spec` and `review:code` on it, before you start the rest.

If you upgrade pipelines you already have, upgrade **SDLC 3 Build**, **SDLC 4 Keep PRs mergeable** and **SDLC Reset** together: an older SDLC 4 follows only the issue's own pull request, and would merge it without the others. Upgrade **SDLC 1** and **SDLC 2** together, and add **SDLC Close split issues**, or split issues stay open. Upgrade **SDLC 2**, **SDLC 3** and **SDLC Reset** together too, so the account SDLC 2 assigns is unassigned again. Upgrading SDLC 2 and SDLC 3 also adds their **When cancelled** paths, which apply to items already running.

**SDLC 5 Release announcements** also needs a Discord connection, and **Name in announcements**: what the posts call your project. With a bot on the connection, choose the **Channel to announce in**; the bot must be allowed to view it and send messages there. Without one, leave that empty and use a connection whose webhook belongs to the channel you want. To change it later, set **Channel** on **Post to Discord**. To see an announcement before it goes out, add an Ask me between **Write announcement** and **Post to Discord**.

You can start with SDLC 1 alone. An issue waits at its stage label until the next pipeline is there to take it.
