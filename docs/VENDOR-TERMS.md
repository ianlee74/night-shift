# Vendor terms and subscription sign-in

**Status: NOT YET REVIEWED. Needs the owner's sign-off before the first release.**

Night Shift never handles a subscription sign-in itself. With a Claude or ChatGPT subscription it
runs the user's own installed, already signed-in program (Claude Code, Codex) on their own
machine, one run at a time, and only starts it when a pipeline step needs the AI. Night Shift ships
no vendor SDK or program, and never downloads or installs one (issue #133).

Running Night Shift unattended (`ns run`, headless) doesn't change that: it is the same program
started by the same pipeline steps, but it may run with no one watching, so check each vendor's terms
for unattended use of a subscription before relying on it. Treat that as **unclear** too.

The review below could not be done when this was written: the author of the change had no web
access, and the conclusions must not be written from memory. Until someone reads the current terms
and fills in the sections, treat every conclusion as **unclear**. If a vendor's terms forbid it, the
subscription modes of the `claude-code` and `codex` providers change; the setup wizard and the
removal of the SDKs do not.

For each vendor, record: the date reviewed, the URLs, the clauses that apply (quoted briefly), the
conclusion (allowed / not allowed / unclear), and what Night Shift does about it.

## Anthropic: Claude subscription through Claude Code

- Date reviewed: _not yet_
- To read: the Consumer Terms of Service, the Commercial Terms of Service, the Usage Policy, and
  Claude Code's legal and compliance page (https://code.claude.com/docs/en/legal-and-compliance),
  especially what it says about third-party products using claude.ai sign-in or subscription limits.
- Clauses that apply: _to fill in_
- Conclusion: **unclear**
- What Night Shift does: the guide's Accounts section tells users to use only accounts they are
  entitled to use under the vendor's terms. Agent runs on the Anthropic API use an API key, not a
  subscription.

## OpenAI: ChatGPT plan through Codex

- Date reviewed: _not yet_
- To read: OpenAI's Terms of Use, and the Codex and ChatGPT plan terms (https://developers.openai.com/codex).
- Clauses that apply: _to fill in_
- Conclusion: **unclear**
- What Night Shift does: same sentence in the guide's Accounts section.
