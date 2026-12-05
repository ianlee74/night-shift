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
