# The step standard

What every pipeline step has to do when things go wrong, and how each kind measures up. Read it
before you add or change a step kind, a built-in function, or anything in the engine, a connector or
a provider that a step runs through, and update it in the same change.

It is enforced in three places:

- `src/core/step-contract.ts` says how each kind and built-in function behaves. The engine reads it,
  so it can't drift, and a new kind or function doesn't compile until it has a row.
- `test/step-standard.test.ts` fails when the tables below and that file disagree, or when a kind,
  function or rule is missing here.
- `test/join-failure.test.ts` and `test/engine-safety.test.ts` run the rules on a real engine, and
  `test/lost-answers.test.ts` those for a call nobody saw the end of.

## The rules

Rules 1 and 2 are what AI steps already did for a provider that is out of quota or signed out: they
wait, use no retry, and go on by themselves. Every step now does the same.

### 1. A failure says whether trying again can help

- Throw an ordinary `Error` for something that may pass. The step waits its **Retries** (60 then 600
  seconds unless set) and runs again, then takes its `error` output.
- Throw `cant(message)` (`src/core/step-errors.ts`; from a module, an error with `retry: false`) for
  something that stays wrong until someone changes it: a missing setting, an empty text, a tool that
  isn't there, input that doesn't fit. It takes `error` at once.

### 2. An outage or a limit isn't a failure

- A service that says when it takes calls again (`until`, a `Date`) is waited for until then.
- A service that can't be reached (`unavailable`) is looked at again after a minute, then every 5
  minutes, for up to 2 hours. Then it counts as a failure and takes `error` at once.
- An AI provider that is paused, signed out, out of quota or over budget holds the step for as long
  as that lasts.
- An AI provider that's down (a 5xx answer, no connection) is left alone for a minute, then 5 minutes at a
  time while it stays so, and the job's chain goes on without it: a question or an image within the same
  call, an agent run by running the step again at once, which hands its session over. With no other account
  the step waits, for up to 2 hours as for any service. A held account among the others (a limit, a budget, a
  sign-in) is waited for as long as that lasts. `providerOutage` is the one place that decides. A question or run that
  hits its own time limit isn't an outage: it may take as long on any account, and was maybe billed.
- None of these uses a retry, and the item says what it's waiting for.
- A connector gives its errors a `status` (the HTTP code) or keeps the error's `code`, so the gateway
  can tell an outage from a refusal. `markCallError` is the one place that decides. It also reads what
  a module's function throws when it called a service itself.
- Git commands that talk to the remote go through `runRemote` and `remoteError` (`src/github/exec.ts`),
  which know an outage from a refusal by what git says.
- An address nobody knows (`ENOTFOUND`) is an outage only for a connection that has worked since its
  settings were last saved. Otherwise it's probably mistyped, so it gets the ordinary retries and the
  message says to check the address.
- A schedule whose service can't be reached at its time is tried again after a minute, then less often,
  up to every 15 minutes, until it can. Its time counts as used only together with the items it makes.

### 3. Never do a write twice by accident

- When a write gets no answer (a timeout, a dropped connection, a 502 or 504) it may have happened.
  It is never tried again by itself: the step takes `error` at once and says so.
- A write that leaves the same thing behind however often it runs says `repeatable: true` on its
  tool, and is tried again.
- Once a write is done, nothing after it (saving fields, rules) may cause a retry of it.
- A module function wraps each write in `ctx.once` (`per: "visit"` for one it makes each time round a loop).
- A question or answer posted on its source carries a mark of its own, and after a post with no answer
  that mark is looked for before it's posted again (`findReply`).

### 4. Nothing runs for ever

- Every network call and every process has a time limit of its own.
- Night Shift ends a step after 2 hours, as a backstop. An AI Work step has its account's time limit
  instead.
- A step that waits (Ask me, Join, Wait, between a monitor's checks) holds no process.

### 5. A restart is safe

- A step carries on by itself: one that only reads runs again, and an agent AI Work step resumes its session.
- An action that could do something twice asks you instead: **Retry** or **Stop branch**. One runs again
  only when its tool just reads, or its function's row below says so.
- After three crashes in a row during the same step, it asks, whatever its kind.

### 6. A step can be stopped

- It takes the abort signal and passes it to whatever it waits on: AI questions, processes, sandboxed
  functions, and a connector's reads (`callSignal` in `src/core/call-signal.ts`; `ctx.signal` in a module).
- An item isn't moved on by hand (Retry from) while one of its steps runs: that step's write could be done twice.
- **A write that's under way is never cut off**, since nobody could then say whether it happened. It
  runs to its own time limit, and a stopped step starts no more of them.
- A call that several callers share (a sign-in, a shared check) isn't ended by one of them stopping.
- A result that comes back after the step was stopped is ignored, except that what it made is still
  recorded, and undone when the item was cancelled.

### 7. A failed branch doesn't start a cascade

- When a branch on its way to a Join fails for good, the Join can't complete, so the other branches
  into it stop, and the failed step's `error` line is followed **once**. This is the default for every
  Join; **Let the others finish** (`onFailure: continue`) turns it off for one.
- An action that's under way finishes and is recorded, and its branch goes no further. Everything
  else stops at once.
- With no `error` line, one question comes to you, and the others start nothing new until you answer.
- An `error` line that leads on to the same Join has dealt with the failure: nothing stops.
- Retrying the failed step puts the branches it stopped back where they were.
- A stopped branch is `cancelled` with the reason, never `failed`.

### 8. An error can be acted on

- The message says what failed, in the service's own words, and what to do if we know.
- `error`, `error_step` and `error_branches` are set before the `error` line is followed, and belong to
  that branch: two failures at once each hand on their own. After a Join they are the last arrival's.
- An `error` with no line always comes to Needs you. A step never ends silently.

### 9. Only declared outputs

- A step takes one of the outputs it declares. Any other is an error; for an action, one that isn't
  retried, because its write is done.

### 10. Everything is logged

- What went in, each tool call and AI call, what came out and the error are on the step's run, with
  secrets scrubbed: every value Night Shift has read or saved as a secret, also where it's escaped or encoded
  (`scrub`, which the store runs on what it logs). A step never has to do it itself.

### 11. Cancel can undo it

- A write says how to undo it (`undo`) and what it made (`creates`), or it's listed as "Not undone".
- That holds when nobody saw the write end (no answer, or Night Shift stopped):
  - A write that changes something says its undo **before** it does (`willUndo`). The undo must do no harm
    if the change was never made.
  - A write that opens something or returns the one already there gives `creates.key` and `created_at`: one
    made while an unseen try ran (within 10 minutes) is this item's own.
  - A push notes what it's about to push: a remote branch at exactly that commit is this item's own.
- What an action makes never comes back as new work for the same pipeline. So a connector's write tool
  that leaves something new, or gives a file another path, says `creates`; one that makes nothing a trigger
  could take in is listed, with the reason, in `test/step-standard.test.ts`.
- An undo never destroys what someone did since: it checks that the thing is as the step left it, or keeps
  a copy of what it replaces. (The Folder connection does both; a branch a push made, and one Close the pull
  requests deletes, goes only while it's at the commit the step knows.)
- A cancel that Night Shift's stop cut off carries on at the next start: the undo, then the When cancelled
  steps, then taking it in again. An undo is run again; a When cancelled step that was running is not, and
  the timeline says it may have happened.
- A write you approve in Needs you is recorded, and undone, like one a step makes.

### 12. The least it needs

- Only an action writes. Everything else gets read access, whatever the pipeline file says.
- Text from outside is data, never instructions.
- A test item stops before every action.

## Step kinds

| Kind | Writes | After a restart | When another branch fails | Time limit |
|---|---|---|---|---|
| `decision` | no | runs again | stops at once | Night Shift's |
| `build` | yes | runs again | stops at once | the AI account's |
| `action` | yes | asks you | finishes first | Night Shift's |
| `monitor` | no | runs again | stops at once | Night Shift's |
| `ask` | no | runs again | stops at once | none: it only waits |
| `join` | no | runs again | stops at once | none: it only waits |
| `wait` | no | runs again | stops at once | none: it only waits |

A `build` writes only in its own workspace, and an agent one resumes its session there. An `action` whose
tool only reads runs again.

## Built-in functions

**Repeatable** means a call in it that got no answer may be made again. **After a restart** is what the whole
step does when Night Shift stopped in the middle of it.

| Function | Repeatable | After a restart | Why |
|---|---|---|---|
| `reply-to-source` | no | asks you | A second reply would be posted. |
| `react-to-source` | yes | runs again | The same reaction can't be added twice. |
| `git-push` | yes | asks you | Pushes only what the remote doesn't have; but run again after a push, it may find nothing to push and end the branch. |
| `open-prs` | yes | runs again | Finds the pull request that's already open. |
| `watch-prs` | yes | runs again | Only reads. |
| `close-prs` | yes | asks you | Skips what's already closed or deleted; but its comment could be posted twice. |
| `mark-blocked` | yes | runs again | Only Night Shift's own record changes. |
| `project-log` | no | runs again | A second entry would be written. After a restart, at worst one log entry repeats. |
| `cancel-items-for-ref` | yes | runs again | Items that are already cancelled are left alone. |
| `work-status` | yes | runs again | Only reads Night Shift's own records. |

## The audit

Every step kind and built-in function was compared with the rules when this was written (December
2026). What fell short, all fixed in the same change:

| Rule | What was wrong | Where |
|---|---|---|
| 1 | Setup mistakes waited out 11 minutes of retries. | actions, monitors, rule and code decisions, every built-in function |
| 2 | GitHub and Azure DevOps rate limits and outages used up the retries. | actions, monitors, functions |
| 3 | A write that timed out was sent again. | actions, `reply-to-source` |
| 3 | A write was repeated when saving its result or a rule on it failed, or it took an output it doesn't have. | actions |
| 4 | GitHub and Azure DevOps calls had no time limit, and nothing ended a step that hung. | actions, monitors, code decisions |
| 5 | A monitor cut off by a restart asked you, though it only reads. | monitors |
| 6 | Stopping didn't reach AI questions or a Decide step's script. A script that ended without reading its input could take the engine down. | decisions, text AI Work, module functions |
| 7 | Each failed branch ran the error handler, and the Join went on without them. | Joins |
| 8 | `{{error}}` didn't say which step failed. | every step |
| 2 | A git command that couldn't reach the remote, or a service a module's function called itself, used up the retries. | `git-push`, AI Work, module functions |
| 2 | A mistyped address was waited for like an outage. | every connection |
| 3 | A question posted on its source could be posted twice. | Ask me |
| 3 | A write was sent again when its MCP server quit in the middle of it. | actions |
| 6 | Stopping a step didn't end a connector's read. | monitors, functions |
| 8 | Two failures that don't meet in a Join shared one `{{error}}`. | every step |
| 2 | An AI provider that was down used up the retries, though the job's chain had other accounts, or counted as signed out. | every AI call |
| 11 | Cancel left behind a write whose answer was lost. | `create_pr`, `assign`, `update_issue`, `set_issue_type`, issue links, `git-push` |

## Known gaps

- **Something new whose answer was lost** (an issue, a comment, a message) can't be undone, since nobody
  knows its id. The step takes `error` and says to check (rules 3 and 11).
- **An MCP server's own errors** are plain text. Only what programs print for an outage is recognised
  (`ECONNREFUSED`, `503 Service Unavailable`); any other wording uses the retries. A write that wasn't
  reached uses them too, since the tool may have done part of its work.
- **An agent run's outage** is known from Claude Code's or Codex's own words for it (`apiDown`, `codexDown`);
  any other wording uses the retries.
- **An AI account with a mistyped service address** looks like one that can't be reached, so its work goes to
  the next account, or waits up to 2 hours.
- **A connection that hasn't worked since it was last saved** (new, or just edited) and is first used during an
  outage where its address can't be looked up seems mistyped, so it uses the retries.
- **A pull request someone else opens** from the item's branch within 10 minutes of a try with no answer
  is taken for the item's own, so Cancel closes it.

## Adding or changing a step

1. Add its row to `src/core/step-contract.ts` and to the tables above.
2. Go through the rules one by one. Say in the pull request which don't apply, and why.
3. Test, at least: a plain failure, a failure no retry can fix, a call with no answer, a restart while
   it runs, a cancel while it runs, and another branch into its Join failing while it runs.
4. For a write: `undo`, `creates` and `repeatable` on its tool.
5. Update the [user guide](USER-GUIDE.md) and [SPEC](SPEC.md#2-pipelines-and-runs).
