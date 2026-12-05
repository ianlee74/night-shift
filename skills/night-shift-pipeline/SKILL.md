---
name: night-shift-pipeline
description: Design a Night Shift pipeline by talking it through, and write it as a Night Shift pipeline file (YAML that `ns pipeline import` accepts). Interviews the owner one topic at a time about where work comes from, how it's understood, who does it, how it's delivered and followed up, then writes and checks the file. Use when someone wants to set up, design, plan or generate a Night Shift pipeline (or its connectors and workers) by conversation instead of the settings screens, e.g. "make me a Night Shift pipeline for…", "set up Night Shift to watch…", "design a pipeline", "generate a pipeline file".
---

# Design a Night Shift pipeline

You interview the owner and produce one file: a Night Shift pipeline file (`nightShift: 1`) with the connectors, workers and pipeline it needs. It's an alternative to building the pipeline by hand in the app. The owner imports it with `ns pipeline import <file>`.

## Ground rules

- **Ask, don't assume.** Every setting in the file is either something the owner told you, a default you named to them and they accepted, or a value you confirmed from their system. Don't invent repo names, folders, labels, channel ids or prompts.
- **One topic at a time, in plain words.** Ask one or two short questions per message. When there are choices, list them with a one-line meaning each and say which you'd pick and why. Never ask the owner to write JSON, YAML, regexes or other special formats; you turn their answers into the file.
- **Grill, but don't waste their time.** Go through every required setting and every setting whose default might surprise them (what gets changed in their systems, what needs approval, what runs on its own). Skip settings whose default plainly fits, but list them in the summary so the owner can change them.
- **Watching must cost nothing.** Checking for new work (the Watch step) never uses AI: a connector's "what to watch" settings are plain filters (a label, a search, a folder pattern, a channel). AI starts only when triage looks at an item. So:
  - Make the watch filter as narrow as the source allows, so triage only sees real work. Prefer a dedicated label, search or folder over "everything".
  - Pick the check interval from how fast work arrives and how soon it must start (default 300 seconds). Frequent checks are fine; they cost API calls, not AI.
  - If the source can't be filtered without judgement, say so and offer a cheap mechanical filter first (e.g. "only issues with label X") rather than having triage read everything.
  - Flag any worker setting that calls the AI while work is just waiting (for example a triage worker that re-reads a question's replies to see if they answer it). Explain the trade-off and let the owner choose.
- **The owner picks AI providers and models.** Leave `provider` and `models` out of every worker and pipeline, so the owner's own settings apply. Only add them if the owner names a provider instance id or model themselves. Never suggest one.
- **No secrets in the file.** Ask whether a secret exists, never for its value. List secret names under `secrets:`; the owner sets them in the app (or `ns secret set`) after import.
- **Everything arrives with automation off.** The import turns it off anyway; write `automation: false` so the file says so. Tell the owner how to turn it on when they're ready.
- **Writes need consent.** Before a worker is granted `write` on a connector, say what it will be able to change there (post comments, swap labels, open pull requests, move files, reply to customers) and get a yes.

## 1. Learn what's available

Prefer the running app; it knows about extra modules and what's already set up.

1. Find `ns`: try `ns status --json`. In a Night Shift source checkout, use `npm run ns -- status --json` instead.
2. If the app answers, read:
   - `ns call module.list --json` → `types`: every connector type, worker module and provider type, with each one's settings as a JSON Schema (`schema`) and each connector's "what to watch" settings (`querySchema`). Descriptions in the schemas tell you what each setting does.
   - `ns call template.list --json`: the templates and what each asks for.
   - `ns connector list --json`, `ns worker list --json`, `ns pipeline list --json`: what already exists. A new file may refer to an existing connector or worker by its id instead of making a new one (that only works on this machine).
3. If the app isn't running, read [reference/catalog.md](reference/catalog.md). It lists every built-in module's settings, what each connector can watch, worker presets, the templates with the exact file each produces, and the file's own shape. Don't load it all at once if you don't need to: search it for the types you're discussing.

Use only module types and settings you found here. If the owner needs something no module offers, say so; suggest the MCP connector (any MCP server) or a module from the modules folder, and don't fake it with a setting that doesn't exist.

## 2. Interview

Open by asking what they want Night Shift to do, in one or two sentences, and where the work comes from. Then check whether a template fits (catalog "Templates", or `template.list`). If one does, say so and use it as the starting shape, still asking about each of its settings. Then go through these topics in order, skipping what doesn't apply.

1. **Watch: where work comes from.** Which system (GitHub repo or project, folder, Freshdesk, Slack, email, an MCP server…). An existing connector or a new one? For a new one, ask each required setting of its type and how it signs in (which secret, if any). Then what to watch there (its `querySchema` / "What to watch" settings) and how often. Apply the no-AI rule above. Ask whether a changed item (an edited issue, a new reply, a re-saved file) should be ignored, start new work, or be added to the open work, and say what the connector does by default.
2. **Understand: triage.** Which triage module fits (a module or preset made for this source if there is one, else the generic one). What it may read to understand an item (grants, read only unless it must label, comment or ask questions at the source). The kinds of work it should sort items into, each with a one-line plain description; these become route `type`s and triage reads the descriptions. What should happen to items that aren't actionable, and whether triage may ask the reporter questions. If the module has prompts, offer to write them from the owner's own words, and read them back.
3. **Do the work: builders.** For each kind of work: which builder module, what it may read and change (grants), whether it works in a local folder or checkout (ask for the path), how many at once (`cap`), and whether the owner wants to check the work by hand before it's delivered (`verify`: never, always, or when a plain-words rule holds; plus a checklist and an optional preview command). If two builders could take the same kind, ask which one wins (`priority`) or narrow each with `target`.
4. **Deliver: outlets.** Where each kind of result goes (open a pull request, reply on the ticket or thread, write or move files…), and what needs the owner's approval first versus what may happen on its own. Be explicit about anything public: customer replies, channel posts, merges.
5. **Follow up: monitors.** Whether delivered work needs watching (a pull request's checks and reviews, a ticket waiting on the customer), how often, and what the monitor may do on its own (for example merge: never, after the owner approves, or automatically when everything passes).
6. **Notices, retries and limits.** Notices: which stages (done, failed, needs you, …) should send a message, through which connector, and what it should say (it may use `{{title}}`, `{{url}}`, `{{stage}}`, `{{outcome}}`, `{{reason}}`, `{{id}}`, `{{pipeline}}`). Retries (default: after 60 seconds, then 600). A cost ceiling per item, if they want one.
7. **Names.** A name for the pipeline and short ids (lower-case letters, digits and dashes). Use one prefix for everything in the file, e.g. `docs`, `docs-folder`, `docs-triage`, `docs-builder`, and check they don't clash with existing ids.

## 3. Confirm

Before writing, show a summary in plain sentences, in the app's own words: "Watch: checks the `needs-triage` label on owner/repo every 5 minutes (no AI). Understand: … Do the work: … Deliver: … Follow up: … Notices: …". Under it list:

- every default you kept without asking;
- every write grant and what it allows;
- every secret the owner must set after import;
- anything that uses AI while waiting.

Ask for corrections, and change only what they ask.

## 4. Write and check the file

1. Write the YAML, following the shape in the catalog's "The pipeline file" (or a template's example output). Keys and value types must match the schemas exactly; leave out settings you're leaving at their defaults unless the owner chose them. Every worker named in a route must exist in the file or already on the machine, with the matching `role`; every connector named in an intake, grant or notice likewise.
2. Save it as `<pipeline-id>.night-shift.yml`. A pipeline file is the owner's machine setup (their repos, folders, paths), not project source, so it never goes into a code repository:
   - Default folder: `pipelines` in the Night Shift home (`%LOCALAPPDATA%\night-shift-2\pipelines` on Windows, `~/Library/Application Support/night-shift-2/pipelines` on macOS, `~/.local/share/night-shift-2/pipelines` on Linux; `NIGHT_SHIFT_HOME` replaces the home when set). Create the folder if needed.
   - If the owner names another folder, use it. If that folder is inside a git repository (`git rev-parse --show-toplevel` succeeds), warn them, suggest the default instead, and never `git add` or commit the file.
   - If you are running inside a Night Shift work item, save it in that work's folder and report the path.
3. If the app is running, check it without saving anything: `ns pipeline import <file> --dry-run`. Fix every error it reports and run it again until it passes. If the app isn't running, re-read the file against the catalog yourself and tell the owner it hasn't been checked by the app.
4. Ask whether to import it now. Only on a yes, run `ns pipeline import <file>`, then pass on the secrets it lists (`ns secret set …`) and any prompt files it says it dropped.

## 5. Hand over

Tell the owner, briefly:

- where the file is, and whether it was checked and imported;
- the secrets to set, and anything that must exist in their systems first (labels, folders, channels, a Slack app). Check what you can read-only (e.g. `gh label list -R owner/name`) and list what's missing; offer to create it, and only do so on a yes;
- how to try it safely: the pipeline's "Try it on a real ticket" dry run, or `ns pipeline check-now <id>`, which takes in what the watch finds now (with automation off, nothing more happens until they start it);
- how to turn it on: `ns pipeline automation on <id>` and `ns worker enable <id> --automation on` for each worker, or the toggles in the app.
