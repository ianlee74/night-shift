# Plan for #348

Build these steps in order. Run `npm run typecheck` and `npm test` before each commit.

1. **The icon and the button.**
   - Files: `src/renderer/icons.tsx`, new `src/renderer/ReportButton.tsx`, new
     `test/report-button.test.ts`.
   - Add `BugIcon` next to `AssistantIcon`, drawn with the shared `Svg` wrapper.
   - Add `ReportButton({ onReport })` as the spec describes, ignoring clicks whose `detail` is
     greater than 1. Import `./icons.js` with its extension.
   - Check: the new test passes, and so does `npm run typecheck` (both configs).

2. **The title bar.**
   - Files: `src/renderer/TitleBar.tsx`.
   - Render `ReportButton` between `UpdateButton` and the `assistant-toggle` button, with
     `runInAssistant("/report")` from `./lib`.
   - Add the button to the component's doc comment, which lists what the title bar holds.
   - Check: in the app, the button is directly left of the Assistant button and starts a report.

3. **Close History when a line is sent from elsewhere.**
   - Files: `src/renderer/assistant/Assistant.tsx`.
   - Call `setBrowsing(null)` in the `onRunInAssistant` handler.
   - Update the two comments that name only **Research** as the caller of `runInAssistant` (the file's
     header comment and the one above the handler).
   - Check: with no AI provider, open a new conversation, open **History**, and click the report
     button. The no-provider message shows.

4. **The smoke test, and a check by hand.**
   - Files: `e2e/graph-smoke.mjs`.
   - Add the two assertions in the spec after the "Side panel docks it" part. Close the panel
     afterwards with `assistant-close`, so the steps that follow start as they do now.
   - Run `npm run e2e`. If it fails before reaching this part, say so in the build's notes.
   - Check by hand:
     - Panel closed: one click opens it with the report started and the cursor in the box. The card
       says a screenshot was taken.
     - A conversation in progress: a new one starts, and the old one is in **History**.
     - A report in progress: a new one starts.
     - A double-click starts one report, with one card.
     - Assistant full screen: the "No screenshot" note shows, and **Take screenshot** works once docked.
     - Tab to the button and press Enter: it starts a report.
     - The icon is clear at 16 px in the light and dark themes, and at a narrow window width.

5. **Docs.**
   - Files: `docs/USER-GUIDE.md`, `docs/SPEC.md`, `README.md`.
   - Make the guide changes listed in [design.md](design.md).
   - In `docs/SPEC.md`, at **Reporting an issue**: the title bar's `ReportButton` starts it with
     `runInAssistant("/report")`, the same path as **Research**, and ignores the second click of a
     double-click. At **Research**, note that `runInAssistant` also closes the History view.
   - In `README.md`, "Reporting bugs and security issues": mention the bug icon in the title bar as
     well as typing `/report`.
   - Check: `test/user-guide.test.ts` and `test/doc-links.test.ts` pass, and the label in the guide
     matches the app.
