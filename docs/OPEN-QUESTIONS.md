# Open questions and decisions

Decisions made while working unattended, for the owner to confirm or change.

## Anthropic API provider

- **No agent runs.** The plan had `run` through the Claude Agent SDK. Claude Code with an API key
  already gives agent runs on the same key, so this provider only answers asks. Add `run` later if
  you want agent runs without Claude Code installed.
- **Not tested live.** Tested only against a fake server; no real key was used.
- **Refusal fallbacks (beta) aren't sent.** The API can retry a refused request on another model
  server-side, but you choose the models, so this is left off and not configurable yet.
- **Rate limits.** The SDK retries 429 and 529 twice (`maxRetries`), then the provider pauses for
  the Retry-After time (a minute if none), so routing moves to the next choice.

## Verify stage

- **Session chat on the verify card isn't built.** The plan has a chat that resumes the build's
  session and streams replies. Request changes covers sending notes (the builder resumes its
  session with them); Open in Claude Code covers working in the session by hand. Say if the chat
  is still wanted.
- **Screenshots on the card aren't built.** Builders don't produce screenshots yet.
- **Open in Claude Code** opens a separate console window running `claude --resume <id>`. Your
  turns there aren't tailed onto the work item live; they're in the session's own transcript.
  Night Shift doesn't resume the session with a "you worked on it" note after the window closes;
  the next step (after approve or request changes) resumes it as usual.
- **`when` rules are judged once**, before the first build, by the decision maker. A label added
  later doesn't change it; the builder's own `verify` request still can.

## Budgets

- **A running call isn't stopped at a budget.** The plan says work already running finishes its
  current turn; Night Shift checks budgets before each AI call and before each step, so one long
  agent run can go past the limit. Say if runs should be stopped mid-turn instead.
- **Spend caps on API-key providers** are a provider-scoped budget (`period: day`), not a separate
  setting.
- **Continue on the per-item question** raises the ceiling by the pipeline's (or app's) ceiling, so
  an item with a $5 ceiling asks again at $10, $15 and so on. A dollar answer sets any ceiling
  above what's spent.
- **Stop** fails the item rather than cancelling it, so nothing it made (an issue, a PR) is undone.
  Cancel it afterwards to clean up.

## Provider failover

- **Sign-in problems don't fail over.** Only a usage limit or a provider budget does; a signed-out
  provider needs you. Say if signed-out should fail over too.
- **Handoff, not transcript copying,** between Claude Code accounts. Copying a session file between
  config folders isn't a documented Claude Code feature, so Night Shift starts a new session with a
  summary instead.
- **The cost guard** counts only spend failed over *from this provider* today (local midnight),
  across all its entries to that target.
- **Switching back** happens at the next resume (a retry, a rework, a verify change), not in the
  middle of a running turn.

## Data retention

- **Failed work's transcripts are kept** until the item is retried to done or cancelled, since a
  retry resumes the session. Say if failed work should expire too.
- **Only transcripts are pruned.** Builders don't save screenshots yet, so there are none to prune.

## Tab completion

- **The installer doesn't edit your PowerShell profile.** `ns completion powershell` prints the
  script; add `ns completion powershell | Out-String | Invoke-Expression` to your profile yourself.
  Say if the installer should offer to do it.
