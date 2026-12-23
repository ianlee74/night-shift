# 0348: Bug report icon in the title bar (#348)

**What was built.** The title bar has a **Report a bug or request a feature** button, a bug icon directly left of the Assistant button. It calls `runInAssistant("/report")`, the path Work's **Research** button uses: the Assistant opens in a new conversation (or the open one if nothing has been typed in it) and runs `/report`. `ReportButton` and `BugIcon` are new. In `Assistant.tsx`, a line sent from elsewhere in the app now also closes the History view. USER-GUIDE, SPEC and README were updated. Tests: new `report-button`; assertions added to `e2e/graph-smoke.mjs`.

**Decisions taken** (the first three are the intent's assumed answers; the owner hasn't confirmed them):
- The icon is a bug, and the label covers both bugs and feature requests.
- Clicking during a report starts another one, because the issue says "new session". The old one stays in History.
- With the Assistant full screen, the button doesn't dock it, so no screenshot is taken. The existing note explains how to add one.
- The button has no pressed state: it starts something, it isn't a switch.
- The second click of a double-click is ignored. It would start another conversation while the first report is still taking its screenshot, leaving two cards in one conversation and an empty one in History.
- Sending a line closes History, because the no-provider message could otherwise stay hidden behind it. **Research** gets the same fix.
- `ReportButton` has its own file, without hooks, because tests are typechecked with `tsconfig.node.json`, which can't take `TitleBar.tsx` or `lib.ts`.

**Alternatives turned down:**
- A new engine command: `runInAssistant` already did what was needed.
- Changes to `/report` itself, a keyboard shortcut, a menu entry and a setting to hide the button: out of scope.

**Notes:** typecheck, build and the full test suite passed in the build session. A click was **not tried in the running app**: the checks by hand (panel closed, conversation or report in progress, double-click, full screen, keyboard, History open with no AI provider, light theme, narrow window) still need doing. A screenshot showed the icon clear and in place in the dark theme. `npm run e2e` failed at `graph-smoke.mjs:90`, before opening any page, so the new assertions haven't run; it failed at the same place before the change.
