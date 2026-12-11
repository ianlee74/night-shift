# Open questions and decisions

Decisions made while working unattended, for the owner to confirm or change.

## Anthropic API provider

- **Decided: agent runs go through the user's own Claude Code**, not a bundled SDK or binary (the
  Agent SDK was removed, issue #133), and its models are tagged `agent`. Asks and the model list use
  plain HTTP. Which provider gets the work, and what happens when one runs out, stays with your
  routing and failover settings. Without Claude Code installed only agent runs fail, with install
  steps; asks still work.
- **Not tested live here.** Asks were tested against a fake server and runs against a fake Claude
  Code. `test/claude-live.test.ts` (`CLAUDE_LIVE=1`) checks the real program: the model-list
  handshake and that a bad key gives `signed_out` (so the typed `error` field still arrives). Run
  it before releasing. No real key was used.
- **Refusal fallbacks (beta) aren't sent.** The API can retry a refused request on another model
  server-side, but you choose the models, so this is left off and not configurable yet.
- **Rate limits.** Night Shift retries 429, 529 and other busy answers (`maxRetries`), then the provider pauses for
  the Retry-After time (a minute if none), so routing moves to the next choice.

## Verify stage

- **Decided: session chat is built.** It uses the default file tools (Read, Glob, Grep, Edit,
  Write) and no connectors, because the builder's own tool list isn't stored with the session.
- **Decided: screenshots stay unbuilt.**
- **Open in Claude Code** opens a separate console window running `claude --resume <id>`. Your
  turns there aren't tailed onto the work item live; they're in the session's own transcript.
  Night Shift doesn't resume the session with a "you worked on it" note after the window closes;
  the next step (after approve or request changes) resumes it as usual.
- **`when` rules are judged once**, before the first build, by the decision maker. A label added
  later doesn't change it; the builder's own `verify` request still can.

## Budgets

- **Decided: a budget stops running work at once.** Agent runs report usage as they go. When a
  budget or an item's ceiling is reached, the run is stopped, the work waits, and it resumes the
  same session once the budget allows.
- **Spend caps on API-key providers** are a provider-scoped budget (`period: day`), not a separate
  setting.
- **Continue on the per-item question** raises the ceiling by the pipeline's (or app's) ceiling, so
  an item with a $5 ceiling asks again at $10, $15 and so on. A dollar answer sets any ceiling
  above what's spent.
- **Stop** fails the item rather than cancelling it, so nothing it made (an issue, a PR) is undone.
  Cancel it afterwards to clean up.

## Provider failover

- **Decided: sign-in problems don't fail over.** The work waits, you're told, and a Sign in button
  (or `ns provider sign-in <id>`) opens the provider's own login.
- **Night Shift picks a model on its own in one case.** When a module asks for a capability and
  names no provider, Night Shift searches every configured provider's models for that capability,
  and puts the first match ahead of your app-wide list. Say if that search should cover only the
  providers in your routing lists. With no routing list and no default, a single configured
  provider is also used without being chosen.
- **Handoff, not transcript copying,** between Claude Code accounts. Copying a session file between
  config folders isn't a documented Claude Code feature, so Night Shift starts a new session with a
  summary instead.
- **The cost guard** counts only spend failed over *from this provider* today (local midnight),
  across all its entries to that target.
- **Switching back** happens at the next resume (a retry, a rework, a verify change), not in the
  middle of a running turn.

## Data retention

- **Decided: failed work's transcripts expire too**, on the same schedule as finished work.
- **Only transcripts are pruned.** Builders don't save screenshots yet, so there are none to prune.

## Tab completion

- **Decided: on by default.** The installer runs `ns completion install`, which adds a marked
  block to the PowerShell 7 profile (creating it) and to the Windows PowerShell profile if it
  exists. The uninstaller removes it. The installer hooks haven't been run on a real install yet.
