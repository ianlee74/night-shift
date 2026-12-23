# 0342: Steps carry on by themselves after a restart (#342)

**What was built.** After a quit, update or crash, `Engine.recover()` makes each running branch `ready` again. An agent AI Work step resumes its saved session, or starts fresh with its own prompt if the session can't be found. Text AI Work, Decide and monitor steps run again. An action runs again only when a repeat is known to be safe; any other asks **Retry** / **Stop branch**. `engine.running` now lists running branches, so the quit and update dialogs open again, with new text. This replaces the decision in PIPELINE-GRAPHS that interrupted monitors and builds ask. USER-GUIDE, SPEC, PIPELINE-GRAPHS and WRITING-MODULES were updated.

**Decisions taken** (the first four settle the intent's open questions, which nobody had answered; the owner should confirm them):
- Safe to repeat means a tool whose access was `read` when it ran (saved in the step run's input; missing means ask), or one of `open-prs`, `mark-blocked`, `react-to-source`, `project-log` and `cancel-items-for-ref`. This is narrower than the issue's text, to avoid doing something twice.
- Approved writes cut off mid-run are still marked failed and never repeated.
- Always on, with no setting.
- The third crash in a row during a step asks, whatever its kind, so a step that crashes the app can't loop. `shutdown()` notes open step runs as closed on purpose, so quits and updates don't count.
- Messages to a session (rework feedback, a **Retry from…** note, the answer to "made no change") are saved as `pending` in the `ai.run` record until the run is done. Before, a restart or failed run could lose them.
- The record names its step run. A run that finished but whose result was never applied resumes that session instead of redoing the work.
- Build departures: `pending` holds a list of messages, so older and newer ones are both sent. Leftover processes in a step's own folder are stopped in `aiRun()`, because `recover()` is synchronous. An answer to "made no change" is sent again even if that run had finished.

**Alternatives turned down:**
- Rerunning every action: `reply-to-source` would post twice, `close-prs` could comment twice, a repeated `git-push` could end the branch, and a module function may write before `ctx.once` saves.
- Taking a missing tool-call row as proof that nothing was written: calls are logged only once they return.
- Looking up a tool's access in `recover()`: connections may not be reachable yet.

**Notes:** the build could not run `npm run typecheck` or `npm test` (`npm ci` was denied), so neither the code nor its tests had been run when this was written. Nor were the hand checks done: the quit dialog, resuming in the app, and three crashes in a row. Stopping leftover processes has no test.
