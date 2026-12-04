# Notes demo (example folder module)

A small, complete Night Shift 2 module: a **connector**, a **triage** worker and a **builder**, in
one `index.mjs` with no dependencies. It shows the two ways a worker uses AI:

- **Triage** calls `ctx.ai.ask` (prompt → JSON checked against a schema): is this note worth
  summarising?
- **The summarizer** calls `ctx.ai.run`, an agent run. It has no file tools; it reads the note and
  saves the summary through the connector's tools, which Night Shift serves to the run over the MCP
  bridge. Its write grant is what lets it call `save_summary`; with a read grant the tool wouldn't
  be offered at all.

Workers never talk to an AI directly; Night Shift picks the provider, records tokens and cost, keeps
a transcript, and resumes the session if the app restarts mid-run.

## Try it (about two minutes, uses a little Claude quota)

Needs Claude Code installed and signed in. Everything goes in `%TEMP%\ns-demo`; nothing touches
your real Night Shift home or GitHub.

1. From the repo root:

   ```powershell
   .\docs\examples\notes-demo\try-it.ps1 prepare
   ```

2. Start the app with that home, in another terminal:

   ```powershell
   $env:NIGHT_SHIFT_HOME = "$env:TEMP\ns-demo\home"; npm run app
   ```

3. Back in the first terminal:

   ```powershell
   .\docs\examples\notes-demo\try-it.ps1 configure
   ```

4. Watch the work (set `NIGHT_SHIFT_HOME` as above in this terminal first):

   ```powershell
   npm run ns -- work list
   ```

   Within a minute, `standup.txt` should reach **done** and `tiny.txt` should be closed by triage.
   The summary is in `%TEMP%\ns-demo\notes\summaries\standup.summary.md`.

5. Look inside a run:

   ```powershell
   npm run ns -- work transcript 1
   npm run ns -- work show 1
   npm run ns -- provider status
   ```

   The transcript shows the agent's words and each tool call
   (`mcp__nightshift__notes__read_note`, then `…__save_summary`). The work's timeline lists the
   connector tools it used.

## Things to try

- **Restart mid-run:** drop a new long note into `inbox\`, and as soon as `work list` shows it
  `building`, close the app and start it again. The run resumes the same session: `work show <id>`
  has "Night Shift restarted while summarizer was working on this", then "resumed an AI run" with
  the same session id, and the transcript stays under that one session.
- **Cancel:** with a run going, `npm run ns -- work cancel <id>`. The Claude Code process stops.
- **Read grant:** change the summarizer's grant to `read` (edit `%TEMP%\ns-demo\cfg\worker-summarizer.json`,
  then `npm run ns -- worker put <file>`). New notes fail to save: the run is never offered
  `save_summary`.
- **Provider check:** `npm run ns -- provider test cc` signs in and asks one tiny question.

## Writing your own

Copy this folder into `<Night Shift home>\modules\<name>\`, then `ns module trust <name>`. A changed
module needs trusting again (it's checked by hash). The default export is a module or a list of
them; see `src/sdk/index.ts` for every type.
