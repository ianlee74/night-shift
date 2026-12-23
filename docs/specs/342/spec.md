---
issue: 342
type: Feature
risk: medium
files_touched:
  - src/core/engine.ts
  - src/core/runs.ts
  - src/host/desktop.ts
  - src/host/index.ts
  - src/main/index.ts
  - test/graph-engine.test.ts
  - test/provider.test.ts
  - test/codex.test.ts
  - test/desktop-commands.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
  - docs/PIPELINE-GRAPHS.md
  - docs/WRITING-MODULES.md
---

# Spec for #342: Auto-resume in-progress work items after a restart

## Goal

A step that was running when Night Shift stopped carries on by itself at the next start. An AI Work
step resumes its session; other steps start again. The owner is asked only when repeating the step
could do something twice, or when the step keeps coinciding with crashes.

## Scope

1. `Engine.recover()` decides per step whether to carry on or ask.
2. A message sent into an AI session is not lost when the run is interrupted.
3. A run that finished but whose result was never applied resumes its session.
4. A limit on automatic resumes after crashes.
5. The quit and update dialogs list what is running and describe what happens next.
6. The docs match.

## Non-goals

- No new setting, page, step option or database migration.
- Approved writes that were `executing` stay as they are: marked failed, never repeated.
- Items already in Needs you from an earlier restart stay there.
- `git-push`, `close-prs`, `reply-to-source` and module functions in an action are not made safe to
  repeat. They keep asking.
- Ordinary retries, holds and **Retry from…** keep their rules, apart from the message fix below.

## Behaviour

### 1. What happens to each step

| Step that was running | After the restart |
| --- | --- |
| AI Work, agent | Resumes its saved session; starts fresh if there is none |
| AI Work, text | Starts again |
| Decide, any method | Starts again (as today) |
| Monitor: tool, `watch-prs` or module function | Checks again |
| Action with a read-only tool | Runs again |
| Action `open-prs`, `mark-blocked`, `react-to-source`, `project-log`, `cancel-items-for-ref` | Runs again |
| Any other action | Asks **Retry** / **Stop branch** (as today) |

"Carries on" means the branch becomes `ready` with no question. The normal tick starts it, so
stopped pipelines, pauses, budgets, provider holds and step limits all still apply. Its `attempts`
don't change, and a branch already released from "pause before" isn't paused again.

**Read-only tools.** `recover()` is synchronous and connections may not be reachable yet, so the
fact is recorded when the step runs. `action()` looks up the tool before calling it and saves its
`access` in the step run's input (`noteInput`). `recover()` reruns only when that saved value is
`read`. A missing value means ask, which also covers steps started by an older version.

**Built-in functions.** The safe ones are one named constant in `engine.ts`, with the reason for
each:

| Function | Repeat is safe? | Why |
| --- | --- | --- |
| `open-prs` | Yes | `create_pr` returns the branch's open pull request when there is one |
| `mark-blocked` | Yes | `link_issues` skips links that exist; the marker is overwritten |
| `react-to-source` | Yes | Adding a reaction that is there (or removing one that isn't) changes nothing |
| `project-log` | Yes | Local only; at worst one repeated log entry |
| `cancel-items-for-ref` | Yes | Skips items already cancelled and already runs repeatedly while it waits |
| `reply-to-source` | No | Would post the reply twice |
| `close-prs` | No | Comments before it closes, so the comment could be posted twice |
| `git-push` | No | On a shared branch whose push got through, a second run sees nothing to push and ends the branch without going on |
| Module function | No | It may write directly, and `ctx.once` saves only after the call |

A missing tool-call row is never taken as proof that nothing was written: calls are logged only
once they return.

### 2. Messages to a session aren't lost

Today any run that finds an unfinished session replaces its prompt with "You were interrupted…".
If Night Shift stopped before the session received a new message, that message is gone. This
affects rework feedback, the **Retry from…** note and prompt, and the reply to "ended without
changing anything". The same loss happens when feedback follows a failed run.

- The saved `ai.run` record gains `pending`: the message being delivered, and whether it already
  contains the step's full prompt. It is saved only when the message isn't the plain step prompt.
- Saving the record, clearing the `retry` marker and saving the `notes` count happen in one
  transaction, so none can be lost without the others.
- An unfinished session (`running` or `failed`) resumes with the "You were interrupted…" text, then
  the pending message, introduced as: "This was sent to you just before that. If you haven't dealt
  with it yet, do it now:". Without a pending message, the text is as today.
- If a new message arrives while an older one is pending, both are sent, older first; identical
  ones once. A **Retry from…** prompt replaces what was pending, since it carries the item's fields.
- `freshPrompt`, used when the session can't be found or the run moves to another provider, is
  always complete: the step's own prompt plus the message, or the message alone if it already
  contains the step's prompt.
- `pending` is dropped when the run is `done`.
- When a run is held before any provider started (`notStarted`), the record, the `retry` marker and
  the `notes` count all go back to what they were.
- The follow-up that asks only for a step's fields is never saved as pending. After an interruption
  there, the session is asked for its final answer as before, so an `OUTPUT:` line isn't lost.

### 3. A finished run whose result wasn't applied

If Night Shift stops between the end of the AI run and the step's result, the record says `done`,
and today a first visit would start a new session and redo the work.

- The record also stores the step run it belongs to. This includes the path in `agentBuild()` that
  reuses the last reply without a new AI run.
- When `recover()` finds a `done` record for the very step run that was interrupted, it sets it
  back to `running` with nothing pending. The session then resumes and gives its final answer again.
- A `done` record from an earlier step run is left alone.

### 4. Crash limit

- `shutdown()` marks open step runs as closed on purpose before it aborts them, by writing the note
  "Night Shift was closed while this step ran." while they are still `running`. `recover()` keeps
  that note; runs without it get today's "Night Shift stopped while this step ran." and count as
  crashes.
- `recover()` keeps a count per branch in item state, under a reserved name like `$notes`, with the
  step run it last counted. A crash adds one when the branch's previous step run is that one;
  otherwise the count starts at one. A quit or update keeps the count without adding to it.
- After crashes one and two the step carries on. At the third in a row it asks, whatever its kind,
  Decide included. Asking clears the count, so **Retry** starts a new one.

### 5. Clearing up before a resume

The engine restarts about a second after it crashes, so the old AI process may still be alive.
Worktrees are already cleared of leftover processes. When the saved run is `running`, do the same
for a step without a worktree, in its own workspace folder only. Never do it for the owner's
checkout that a read-only step reads.

### 6. The running list

`engine.running` reads the `leases` table, which nothing has written since the graph engine
arrived. The list is therefore always empty: closing never asks, and an automatic update never
waits for running steps, although the guide says both do. It must list branches that are `running`,
with the item's title and the step's name. The field names stay the same.

This makes documented behaviour real again. It is included because "dialogs match the behaviour"
can't be met by a dialog that never opens. It is a separate step in the plan and can be split out.

Dialog text, questions and history lines are in [design.md](design.md).

## Edge cases

- **Item or step gone.** A branch whose step isn't in its graph becomes `ready` and fails with
  today's message.
- **Pipeline stopped.** The branch waits as `ready` with the usual "is stopped" reason.
- **Several branches running.** Each is judged alone. A crash counts against all of them, so an
  innocent step may also ask after three crashes.
- **Power cut, killed process, or Windows ending the app early.** No closing note was written, so
  it counts as a crash.
- **Session on a provider that is now held.** The step waits; its record and pending message stay.
- **Records saved by an older version.** With no `pending` and no step run, they behave as today.
- **Interrupted `open-prs`, `mark-blocked` or `react-to-source`.** If the change got through but
  wasn't recorded, the repeat finds it there and doesn't record it either. Cancelling the item then
  doesn't undo it. **Retry** has the same gap today.
- **Repeated `cancel-items-for-ref`.** It also cancels items taken in for that reference since the
  first try, which is what the step is for.

## Tests

`test/graph-engine.test.ts`

- Keep: an interrupted `create_issue` asks, nothing runs before the answer, **Retry** runs it once.
- Change: an interrupted monitor checks again with no question.
- Add: an action with a read-only tool reruns; the same step run without a saved `access` asks.
- Add: each function on the safe list carries on; `reply-to-source`, `git-push`, `close-prs` and a
  module function ask.
- Add: branches that were waiting, paused or in Needs you are unchanged by `recover()`.
- Add: the third crash in a row asks and the first two don't; a clean `shutdown()` in between
  doesn't add to the count; a finished step in between resets it; **Retry** resets it.
- Add: history has the `restart` event with the wording for each case.
- Add: a stopped pipeline's interrupted step doesn't run until the pipeline starts.
- Add: an approved write that was `executing` is still failed and not repeated.

`test/provider.test.ts`

- Change: both restart tests resume with no question and no `retry()` call.
- Add: interrupted rework, **Retry from…** and no-change reply each reach the resumed session, and
  reach a fresh session together with the step's own prompt.
- Add: feedback given after a failed run reaches the session.
- Add: after a run is `done`, a later resume doesn't send the old message again.
- Add: a stop after the run ended but before its result was applied resumes the same session.
- Add: a rework held before any provider ran still sends its feedback when the hold ends.
- Add: an interruption during the fields-only follow-up doesn't save that follow-up as pending.

`test/codex.test.ts`: both restart tests resume with no question.

`test/desktop-commands.test.ts`: `engine.running` lists a running step and leaves out ready,
paused and waiting ones.

`test/m7.test.ts` calls `recover()` too and must still pass unchanged.

## Risks

- **Doing something twice.** The main risk. Limited by asking for every action that isn't known to
  be safe, and by treating missing information as unsafe.
- **Two agents in one folder** after a crash. Limited by stopping leftover processes first. That
  works by command line, so a process that doesn't name the folder can be missed.
- **Wrong prompt on resume.** The change is in `aiRun()`, which every agent step uses. The provider
  tests above cover each path.
- **Unattended spend.** A resumed run costs tokens without anyone looking. Budgets still apply, and
  the crash limit bounds a loop.
- **Updates wait longer.** With the running list fixed, automatic updates wait until no step runs,
  as documented. On a busy machine that may take a while; **Update Now** and quitting still work.
- **Owner's choices pending.** The four defaults in [intent.md](intent.md) haven't been confirmed.
