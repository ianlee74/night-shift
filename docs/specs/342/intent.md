# Intent for #342: Auto-resume in-progress work items after a restart

This is the intent comment on the issue, with its open questions settled. Nobody had answered them
when this spec was written, so each one uses the default from the assessment notes. The owner can
change any of them by reviewing the spec PR.

## Summary

When Night Shift is closed, updated, restarted or crashes, items that were in progress carry on by
themselves at the next start: from where they left off if possible, otherwise from the start of
their current step. Today many of them stop in Needs you.

## Type and rationale

Feature. Asking after a restart is deliberate, documented and tested, so this changes a design
decision. The quit and update dialogs already promise "Running steps pick up again", which isn't
true for most step kinds.

## Problem

`Engine.recover()` runs at startup and treats steps that were running in two ways:

- **Decide** steps run again by themselves.
- **Action, monitor and AI Work** steps go to Needs you with **Retry** / **Stop branch**, because
  they may already have written something.

So unattended work stalls after every restart, including updates. Most of the resume mechanism
exists already: an AI Work step saves its session id before it runs, and **Retry** resumes it.

## What must be true afterwards

- After a quit, update or crash, an interrupted AI Work step resumes its saved session in the same
  worktree without a question.
- If the session can't be resumed, the step starts again with its own prompt.
- An interrupted monitor checks again by itself.
- Decide steps still run again.
- Items that were waiting, paused or already in Needs you keep that state.
- The item's history says it carried on after a restart.
- Dialogs and docs match the behaviour.

## Open questions, settled by default

| Question | Default in this spec |
| --- | --- |
| Should interrupted **actions** rerun by themselves? | Only when Night Shift can tell that a repeat is safe: a read-only tool, or a built-in function on a short list. Every other action still asks. |
| Approved writes interrupted mid-run are marked failed and never repeated. Should that stay? | Yes, unchanged. |
| Always on, or a setting? | Always on. No new setting. |
| Should automatic resumes be limited, so a step that crashes the app can't loop? | Yes. After three crashes in a row during the same step, it asks. Quits and updates don't count. |

The first default departs from the issue's literal text ("work items that were in progress"): an
action that may have posted, created or merged something still waits for the owner.
