# Design for #272: Release update notification

Two user-visible changes: a check in Settings and a startup prompt. The title bar's **Update Now**
doesn't change.

## Settings → App → Starting and updates

The card (`data-testid="app-running"`) keeps **Start Night Shift when I sign in to this PC** and
**Update automatically** and its hint. Under the hint, a new row:

```
Version 2.0.9   [ Check for updates ]   Night Shift is up to date.
```

- **Version** line: `Version <AppStatus.version>`, dim text. Hidden while status hasn't loaded.
- Button: **Check for updates** (`data-testid="update-check"`), a normal secondary button.
- Result text (`data-testid="update-check-result"`), dim small text after the button. It's empty
  until the first press and isn't kept when the page is left.

States:

| State | Button | Result text |
| --- | --- | --- |
| Idle, never pressed | **Check for updates** | (none) |
| Checking | **Checking…**, disabled | (the previous text is cleared) |
| Up to date | **Check for updates** | `Night Shift is up to date.` |
| Available | **Check for updates** | `Version 2.1.0 is available. Press Update Now in the title bar to install it.` |
| Error | **Check for updates** | `Couldn't check for updates: <message>` (shown with the error style) |
| No updater (development build, headless, no bridge) | **Check for updates** | `Updates work only in the installed app.` |

When the check finds an update, the title bar's **Update Now** appears at the same time. With
**Update automatically** on, it starts downloading in the background as with any check.

## Startup prompt

A native message box (like the existing **Update Night Shift?** confirm), parented to the main
window and shown once the window is visible and not minimized (after a sign-in start, when the
user restores it).

- Title: **Update Night Shift?**
- Message: `Version 2.1.0 is available.`
- Detail: `Night Shift closed last time before this update was installed. Updating restarts Night Shift.`
  When steps are running, this is added after a blank line: `Running steps stop now and pick up
  again after the restart.`, then the bullet list of steps (at most six, then `…and N more`,
  as in the other confirms).
- Buttons: **Update now** (default) and **Later** (cancel; Esc or closing the box).
  Type `info`, or `warning` when steps are running.

**Update now** → the title bar shows **Updating… n%**, then Night Shift restarts on the new version.
**Later** → no prompt for this version again. **Update Now** stays in the title bar. With **Update
automatically** on, the background download carries on, and the update installs when nothing is
running or when Night Shift quits, as before.

## Title bar

No change. **Update Now** still shows before the Assistant button while an update is available.

## Changes in `docs/USER-GUIDE.md`

**Title bar section (about lines 177–181)**: replace the paragraph with:

> Night Shift checks for a newer version a few seconds after it starts, then every six hours.
> When one is available, **Update Now** appears in the title bar before the Assistant
> button. Pressing it downloads the update if needed (the button shows **Updating… n%**), asks
> first when steps are running, then installs and restarts Night Shift. Running steps pick up
> again after the restart. If the update fails, the button stays and you can press it again;
> its tooltip says what went wrong. Only the installed app updates, never a development build.
>
> If you close Night Shift while an update is waiting and it wasn't installed, the next start
> asks **Update Night Shift?**: **Update now** installs it and restarts; **Later** keeps
> **Update Now** in the title bar and doesn't ask again about that version (a newer one asks
> again). With **Update automatically** on, **Later** doesn't stop the update: it still installs
> when nothing is running or when Night Shift quits. When Night Shift started minimized at sign-in,
> it asks when you open the window.

**Settings → App, Starting and updates (about lines 2796–2800)**: replace the bullet with:

> - **Starting and updates:** **Start Night Shift when I sign in to this PC** (it starts minimized
>   and runs nothing until a pipeline is started) and **Update automatically**. On: it downloads in
>   the background and installs when nothing is running. Off: it checks only, and nothing
>   downloads until you press **Update Now** in the title bar. An update that is downloaded but
>   not yet installed installs the next time Night Shift quits. Below them are the version you're
>   running and **Check for updates**, which checks right away and says whether Night Shift is up
>   to date, a newer version is available (then **Update Now** appears in the title bar), or the
>   check failed and why.
