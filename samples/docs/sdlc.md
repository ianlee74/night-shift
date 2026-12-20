## What you get

You write a GitHub issue. The pipelines work out what it asks for, write a spec, build it, open the pull request and merge it, and ask you only when they are stuck or need a decision. Everything happens on one branch, `sdlc/issue-<n>`, and in one pull request per issue.

It suits a repo whose tests you trust, because passing checks are what let a change merge. To look at more before it merges, add one of the review labels below. To stop after a written intent, add SDLC 1 on its own.

## How an issue moves

1. **SDLC 1 Intent (triage)** reads the issue and the code, changing nothing. It posts what is asked and why as a comment, and sets the issue type to Bug or Feature.
2. **SDLC 2 Spec and plan** decides whether to go on. It closes an issue that needs no change, links the issues that block it and waits, or writes a spec and plan under `docs/specs/<n>/` and opens a draft pull request. If it isn't sure a change is needed, it asks you.
3. **SDLC 3 Build** follows the plan on the same branch, with tests. It writes a short decision record in `docs/decisions/`, removes the spec, marks the pull request ready and turns on auto-merge.
4. **SDLC 4 Keep PRs mergeable** follows the pull request until it merges. It brings the branch up to date, resolves conflicts and fixes failing checks, with three tries at each before it asks you. After the merge it looks at the base branch's checks.

**SDLC Reset** works from any stage. It cancels the work on the issue, closes the pull request, deletes the branch, clears the labels and sends the issue back to SDLC 1.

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

`needs-triage` is the default for **Label that starts it**. SDLC 1 and SDLC Reset must use the same one.

## When it asks you

Each question waits in **Needs you** and is also a comment on the issue. Answer in either place; on the issue, only people who can write to the repo can answer. It asks when:

- a step fails after its retries;
- the spec or the build needs you to choose between options;
- SDLC 2 isn't sure a change is needed (this one adds no label);
- SDLC 3 or 4 finds no open pull request;
- SDLC 4 has used its three tries;
- the base branch's checks fail after a merge. Nothing is reverted.

## Set it up

1. Add the pipelines to one project, with the same GitHub connection and repo. The connection needs Merge access, because SDLC 3 and 4 push and merge.
2. On each pipeline, press **Setup…** to check the labels and create the missing ones.
3. Allow auto-merge in the repo's GitHub settings if you can. Without it, SDLC 4 merges the pull request itself.
4. If the project isn't built with npm, add its commands to **Tools it may use** on the build and fix steps.
5. Open each pipeline and review every step, then start SDLC 1. Try it on one small issue, with `review:spec` and `review:code` on it, before you start the rest.

You can start with SDLC 1 alone. An issue waits at its stage label until the next pipeline is there to take it.
