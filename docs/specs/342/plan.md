# Plan for #342

Build these steps in order. Run `npm run typecheck` and `npm test` before each commit. Steps 1 to 3
come before step 5 on purpose: automatic resume must not go live while messages can still be lost.

1. **Keep messages to a session.**
   - Files: `src/core/engine.ts`, `test/provider.test.ts`.
   - Give `aiRun()` the plain step prompt alongside the prompt to send. Add `pending` to the
     `ai.run` record. Build the resume prompt and `freshPrompt` as in spec section 2.
   - Move clearing the `retry` marker and saving the `notes` count from `agentBuild()` into the
     transaction that saves the record. Restore all three on `notStarted`.
   - Mark the fields-only follow-up so it isn't saved as pending. Leave `fresh` runs as they are.
   - Check: the new tests for rework, **Retry from…**, the no-change reply, feedback after a failed
     run, a held rework and the fields-only follow-up pass. Until step 5 these use the `retry()`
     helper.

2. **Tie the session record to its step run.**
   - Files: `src/core/engine.ts`.
   - Save the step run id in the `ai.run` record, including where `agentBuild()` reuses the last
     reply without an AI run. Keep it in every place that rewrites the record.
   - Check: existing provider and Codex tests pass. `recover()` uses it in step 5.

3. **Record whether an action's tool only reads.**
   - Files: `src/core/engine.ts`, `test/graph-engine.test.ts`.
   - In `action()`, look up the tool before the call and add its `access` to `noteInput`. A failed
     lookup leaves it out and lets the call report the error as today.
   - Add the constant of built-in functions that are safe to repeat, with the reasons.
   - Check: a test reads `access: "read"` and `"write"` from the step run's input.

4. **Tell a quit from a crash.**
   - Files: `src/core/runs.ts`, `src/core/engine.ts`, `test/graph-engine.test.ts`.
   - Add a method that writes the closing note on open step runs, and call it first in
     `shutdown()`. Make `closeOpenStepRuns` keep a note that is already there.
   - Check: a step run interrupted by `shutdown()` ends as `stopped` with the closing note; one
     without a shutdown gets today's note.

5. **Carry on in `recover()`.**
   - Files: `src/core/engine.ts`, `test/graph-engine.test.ts`, `test/provider.test.ts`,
     `test/codex.test.ts`.
   - Read the running step runs with their branch, kind, input and note before closing them. Apply
     the table in spec section 1, the `done` reset in section 3 and the crash count in section 4.
   - Use the questions and history lines in `design.md`.
   - For a saved run that is `running`, stop leftover processes in the step's own workspace folder
     when it has no worktree (section 5).
   - Update the comments on `recover()` and `aiRun()`.
   - Change the tests that expect a question for monitors and AI Work, drop their `retry()` calls,
     and add the rest of the tests in the spec.
   - Check: all tests in the spec for these files pass, and `test/m7.test.ts` passes unchanged.

6. **Fix the running list and the dialogs.**
   - Files: `src/host/desktop.ts`, `src/host/index.ts`, `src/main/index.ts`,
     `src/core/engine.ts` or `src/core/runs.ts` for the query, `test/desktop-commands.test.ts`.
   - Make `engine.running` list running branches with the item's title and step's name, and correct
     its summary. Pass it what it needs from `src/host/index.ts`, and correct the comment on
     leases there.
   - Change the three dialog texts and the comment on `confirmClose`.
   - Check: the new test passes. By hand: with a step running, close the window and see the step
     listed; choose **Keep running**, then close again and choose **Quit**.

7. **Docs.**
   - `docs/USER-GUIDE.md`: the changes listed in `design.md`.
   - `docs/SPEC.md`: the **Restarts** bullet (about line 278), **Held before it starts** just below
     it, and **Sessions** (about line 762), which says "once you answer Retry".
   - `docs/PIPELINE-GRAPHS.md`: about line 80, and the "Interrupted monitors and builds now ask"
     decision (about line 399), which this replaces.
   - `docs/WRITING-MODULES.md`: "Steps can run more than once" (about line 279). Say that a module
     function on an action step still asks, and fix the doubled "An action action".
   - `docs/examples/notes-demo/README.md` already says the run resumes the same session. That
     becomes true, so it needs no change.
   - Check: `test/user-guide.test.ts` and `test/doc-links.test.ts` pass, and no doc still says an AI
     Work step or monitor asks after a restart.

8. **Try it in the app.**
   - Start an AI Work step in a git worktree. Quit while it runs, reopen, and see it resume the same
     session in the same worktree with no question.
   - Do the same by ending the engine process in Task Manager, three times during one step. The
     third time it asks.
   - Send rework feedback, end the engine process at once, and see the feedback handled.
