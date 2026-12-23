# Intent for #348: Bug report icon in top toolbar

## Summary

Add an icon button to the title bar, immediately left of the Assistant button, for reporting a bug
or requesting a feature. Clicking it opens the Assistant in a new conversation and runs `/report`.

## Type

Feature. `/report` already works (#148). This adds a visible way to start it.

## Goal

Today a user has to know to open the Assistant and type `/report`. A permanent icon makes reporting
easy to find and one click away from any page.

## What must be true when it's done

- The icon is directly left of the Assistant icon on every page, including while **AI paused** or
  **Update Now** is showing.
- Its tooltip and accessible label cover both bugs and feature requests, and it looks different from
  the Assistant icon.
- Clicking it with the Assistant closed opens the panel with `/report` started, ready to type.
- Clicking it with a conversation in progress starts a new one. The old one stays in History.
- With the Assistant docked, the report includes a screenshot of the current page, as typing
  `/report` does.
- Clicking it posts nothing. Filing still needs **File issue**.
- Without an AI provider, the existing `/report` behaviour applies.
- The user guide describes the button with its exact label.

## Open questions, and what this spec assumes

The intent comment asked these questions and nobody has answered them. The spec uses the answers the
comment suggested. The spec's reviewer can change any of them.

| Question | Assumed |
| --- | --- |
| With the Assistant full screen, `/report` takes no screenshot. Should the icon dock the panel first? | No. The existing note explains how to add one. |
| If a report is already in progress, does another click start a new one? | Yes, because the issue says "new session". |
| Which icon and label? | A bug icon, labelled **Report a bug or request a feature**. |

## Related

- #148 added `/report`.
- #183 changed the Assistant's own header icon.
