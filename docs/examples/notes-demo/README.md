# Notes demo (example folder module)

A small, complete Night Shift module: a **connector** for a folder of `.txt` notes, in one
`index.mjs` with no dependencies, plus `pipeline.yaml`, a pipeline that uses it. The tutorial
[Write your first connector](../../tutorials/first-connector.md) walks through the code.

- The connector's **intake** offers each note as an item.
- Its **tools** read notes (`list_notes`, `read_note`) and write a summary (`save_summary`).
- The pipeline: a trigger on the connector → an AI **Summarize** step (read access only) → an
  Ask me **Save the summary?** (`save` or `skip`) → an action that calls `save_summary`. Every
  write has an Ask me before it.

## Try it (about two minutes, uses a little Claude quota)

Needs Claude Code installed and signed in. Everything goes in `%TEMP%\ns-demo`; nothing touches
your real Night Shift home. If PowerShell won't run the script, run
`Set-ExecutionPolicy -Scope Process Bypass` first.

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

4. Watch it (set `NIGHT_SHIFT_HOME` as above in this terminal first):

   ```powershell
   npm run ns -- work list
   npm run ns -- ask list
   npm run ns -- answer <id> --choice save
   ```

   When the summary is ready, `standup.txt` waits on the Ask me. After you answer `save`, the
   summary is in `%TEMP%\ns-demo\notes\summaries\standup.summary.md`.

## Things to try

- **Restart mid-run:** drop a longer note into `inbox\`, and while `work list` shows it running,
  close the app and start it again. The run resumes the same session.
- **Cancel:** `npm run ns -- work cancel <id>`.
- **Make the action fail:** create a file named `summaries` (no extension) in the notes folder,
  then answer `save`. The action fails and the item comes to you to retry.
- **Skip:** answer `skip` and nothing is written.

## Writing your own

Copy this folder into `<Night Shift home>\modules\<name>\`, then `ns module trust <name>`. A changed
module needs trusting again (it's checked by hash). The default export is a module or a list of
them; see [WRITING-MODULES.md](../../WRITING-MODULES.md) for every field.
