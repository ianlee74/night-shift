---
issue: 348
type: Feature
risk: low
files_touched:
  - src/renderer/ReportButton.tsx
  - src/renderer/TitleBar.tsx
  - src/renderer/icons.tsx
  - src/renderer/assistant/Assistant.tsx
  - test/report-button.test.ts
  - e2e/graph-smoke.mjs
  - docs/USER-GUIDE.md
  - docs/SPEC.md
  - README.md
---

# Spec for #348: Bug report icon in top toolbar

## Goal

A bug icon in the title bar, directly left of the Assistant button, starts an issue report in one
click: the Assistant opens in a new conversation with `/report` run.

The intent's open questions are unanswered, so its suggested answers apply; [intent.md](intent.md)
lists them.

## Scope

1. A **Report a bug or request a feature** button in the title bar, with a new bug icon.
2. A small fix in the Assistant: a line sent from elsewhere in the app closes the History view.
3. The user guide, `docs/SPEC.md` and `README.md`.

## Non-goals

- No change to `/report` itself: its questions, screenshot, draft card, filing or fixed repo.
- No automatic docking when the Assistant is full screen.
- No keyboard shortcut, menu entry or setting to hide the button.
- No new engine command. `runInAssistant` in `src/renderer/lib.ts` is reused as it is.

## Behaviour

### The button

- `ReportButton` is a new component in `src/renderer/ReportButton.tsx`, with one prop,
  `onReport: () => void`. It has no hooks and imports only `./icons.js`. It gets its own file because
  tests are typechecked with `tsconfig.node.json`, which can't take `TitleBar.tsx` or `lib.ts` (they
  use DOM types and imports without `.js`).
- It renders one `<button className="tb-btn">` with `aria-label` and `title` both
  "Report a bug or request a feature", and `data-testid="report-issue"`. It starts something rather
  than switching it on, so it has no `aria-pressed` and no `on` class.
- `TitleBar` renders `<ReportButton onReport={() => runInAssistant("/report")} />` between
  `<UpdateButton />` and the `assistant-toggle` button. The order on the right is therefore: AI
  paused notice, **Update Now**, report, Assistant, window buttons.
- `BugIcon` in `icons.tsx` uses the shared `Svg` wrapper, so it is an outline in the text colour and
  hidden from screen readers. It is shown at 16 px.
- The existing `.tb-btn` and `.titlebar button` styles cover size, hover and not dragging the
  window. No CSS change is expected.

### What a click does

`runInAssistant("/report")` already does the rest:

1. The shell opens the Assistant panel if it is closed. If it is open, it stays open.
2. The Assistant starts a new conversation, or uses the open one if nothing has been typed in it.
3. `/report` is submitted, as if typed. The screenshot is taken, the reporting card and the
   **Reporting an issue to ianlee74/night-shift** line show, and the cursor is in the box.

No AI call is made until the user sends a message. Nothing is posted until they click **File issue**.

### Double-clicks

The second click of a double-click is ignored: the handler returns when the event's `detail` is
greater than 1. Without this, the second click would start another conversation while the first
`/report` is still taking its screenshot. The first one's card would then land in the second
conversation, leaving two cards there and an empty "/report" conversation in History. A keyboard
press has `detail` 0 and works.

### History view

The `onRunInAssistant` handler in `Assistant.tsx` also calls `setBrowsing(null)`. Today it closes
History only when it starts a new conversation. With an empty conversation open behind History and no
AI provider, the "no provider" message would stay hidden. Work's **Research** button gets the same
fix.

## Edge cases

| Case | What happens |
| --- | --- |
| A report is already in progress | A new conversation starts. The old report stays in History with its draft. |
| The AI is still answering in the open conversation | A new conversation starts, and the answer lands in the old one. Until it does, a message sent in the report gets the existing "The AI is still answering." note. |
| An empty conversation is designing a pipeline | It is reused. `/report` turns designing off, as it does when typed. |
| Text typed but not sent | It stays in the box, as with **New**, and can be sent as the report. |
| The Assistant is full screen, or was when last closed | It shows full screen with the existing "No screenshot" note. **Take screenshot** works once it is docked. |
| No AI provider | The Assistant opens with the existing no-provider message. No report starts. |
| Every AI account is paused | The report starts. Sending a message shows the existing error. |
| A dialog is open | The title bar sits above dialogs, so the button works, but the panel opens behind the dialog, as with the Assistant button. The screenshot shows the dialog. |
| A page failed to show | The title bar still works, so the button can report the error, with a screenshot of it. |
| The window itself is full screen | There is no title bar, so there is no button, as with the Assistant button. Ctrl+K and `/report` still work. |
| macOS | The button is last but one, before the Assistant button. The window buttons are on the left. |

## Tests

New `test/report-button.test.ts`, in the style of `test/assistant-icon.test.ts`:

- `BugIcon` renders an `<svg>` with `aria-hidden="true"`, and its markup differs from
  `AssistantIcon`'s.
- `ReportButton` renders with the exact `aria-label` and `title`, the test id, and no `aria-pressed`.
- Its `onClick` calls `onReport` once for `detail` 0 (keyboard) and once for `detail` 1, and not for
  `detail` 2 or 3. `ReportButton` has no hooks, so the test calls it as a function and reads the
  element's props.

`e2e/graph-smoke.mjs`, after the "Side panel docks it" part:

- The element right after `report-issue` is `assistant-toggle`.
- With the panel closed, clicking `report-issue` shows `assistant-reporting` and exactly one
  `assistant-report` card. The fake provider is set up by then, and `/report` alone makes no AI call.

CI doesn't run the e2e script, and the last two decision records say it failed before reaching any
page. If it still does, the build says so and relies on the manual checks.

By hand, in the app: the checks in step 4 of [plan.md](plan.md).

`npm run typecheck` and `npm test` pass, including `test/user-guide.test.ts` and
`test/doc-links.test.ts`.

## Risks

- **Low overall.** It is one button on an existing path. No data, engine or connector change.
- **Clicked by mistake.** A click saves a short "/report" conversation in History and a screenshot in
  the reports folder on this machine. Nothing is sent, and screenshots are removed after 30 days.
- **Mistaken for the Assistant button.** The two icons are side by side. The bug shape, the tooltip
  and the label tell them apart.
- **Shared handler.** The History fix also affects **Research**. It only closes a view that would
  hide the result.
- **Unconfirmed answers.** The label, starting a new report each time and not docking are assumptions
  until the owner agrees.
