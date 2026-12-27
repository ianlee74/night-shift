#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { requirementsScript, type RequirementRow } from "../shared/requirements-script.js";
import { cliIsDev, currentPipe, resolveHome } from "../shared/home.js";
import { lineDiff } from "../shared/diff.js";
import { limitsLine, type LimitsEntry } from "../shared/limits.js";
import { EXIT, type AppStatus, type CallResult } from "../shared/protocol.js";
import { groupByRef } from "../shared/reference.js";
import { callPipe, NotRunning, readToken } from "./client.js";
import { complete, POWERSHELL_SCRIPT } from "./complete.js";
import { plain, table } from "./format.js";
import type { KeyInput, RunDeps, SignalSource } from "./run.js";

/**
 * `ns`: talks to the running app over the pipe. Every app command is reachable with `ns call`; the
 * common ones have friendly forms. More arrive with the features they drive.
 */

const HELP = `Night Shift

Usage: ns <command> [--json]

  status                         Health, storage and the global pause
  ping | commands                Checks the app answers | lists every app command
  pause | resume                 Global pause: no new work starts anywhere
  start | open                   Starts Night Shift (or brings its window up)
  stop                           Quits Night Shift
  run [pipeline…] [--only] [--detach] [--until-idle] [--plain] [--json] [--interval s]
                                 Runs pipelines without the window: starts Night Shift headless (or attaches),
                                 starts the pipelines and shows a live dashboard (plain lines without a terminal).
                                 --only holds every other pipeline for this session; --until-idle exits when
                                 the work is done (0 done, 1 failed, 4 waiting on you)

  work list [--pipeline P] [--stage S] [--active] [--ref R] [--group-ref]   (--group-ref: each source reference's items together)
  work show <id>
  work retry|cancel|start-now|undo-again <id>
  work retry-from <id> <step> [--pinned] [--note "text"]   Carries the item on from a step, as the same item, with the pipeline as it is now (--pinned: the version it started with)
  work cancel <id> [--retry|--never|--again] [--revert]   Cancels and undoes it (--retry: its trigger may take it in again; --never: this pipeline never takes it again; --again: runs it again now; --revert: also reverts commits it pushed to a shared branch)
  work run-again <id>            Runs a done, cancelled or failed item again as a new item
  work transcript <id> [--full] [--session S]   The item's AI runs: steps, or every line
  needs list [--all]
  approve <id>...                Runs each approval's actions once
  reject <id> [--note "text"]
  answer <id> "text" | answer <id> --choice C
  ask list                       Ask me questions waiting for you (answer them with \`ns answer\`)
  ask preview|open|session <id> [--stop]   Preview, open the folder, continue the AI work session
  ask chat <id> "message" [--stop]         Ask the AI work session something (or stop its reply)
  guide [topic]                  The user guide (as Help shows it), or its sections about a topic
  limits                         What holds AI work: usage limits, sign-ins, budgets
  budgets                        Budgets and this period's spend
  budgets put <file.json>        Replaces the budgets (a JSON list)

  pipeline|preset|connector|provider|project list
  pipeline|preset|connector|provider|project show <id>
  pipeline|preset|connector|provider|project put <file.json>
  pipeline|preset|connector|provider|project remove <id>
  overview                            One row per pipeline
  pipeline start|stop <id>            (a pipeline with errors, or one that is Not reviewed, doesn't start)
  pipeline mark-reviewed <id>         Marks a pipeline reviewed, so it can start (after going through its steps)
  pipeline pause|resume <id>          Pauses one pipeline's intake (items already in it finish) / lifts it
  pipeline focus <id>… | --clear      Runs only these pipelines this session (every other is held); --clear lifts it; alone: shows it
  pipeline check <id>                 Its errors and warnings
  pipeline requirements <id> [--script bash|powershell]  What it needs set up on its code host (labels, issue types), and whether it is there; --script: the commands that make what is missing
  pipeline setup <id> [--yes]         Makes the labels it needs that its GitHub connections don't have (asks y/N first)
  pipeline check-now <id> [--trigger id]  Checks its triggers (or one) now; its countdown starts again
  pipeline test <id> "title" [--body text] [--trigger id]   A test item; it stops before every action
  pipeline export <id> > p.yml        (no secret values)
  pipeline import <p.yml> --project <id> [--dry-run]  Into a project (or the one the file names); arrives stopped
  pipeline upgrade <id>… [--set name=value]… [--keep <change>|all]… [--take <change>|all]… [--dry-run]  Upgrades pipelines made from a sample to its latest version (--dry-run: the changes, the questions, and what you changed yourself, each to --keep or --take the sample's; they keep id, name, project and running state (a running one is paused until mark-reviewed), and are marked Not reviewed; restore rolls back)
  pipeline dismiss-update <id>        Hides Update available until the sample has a newer version
  pipeline copy <id> --project <id> [--name "…"] [--dry-run]  A copy with a new id, in that project; arrives stopped (--dry-run: only lists its problems there)
  pipeline versions <id>              Its saved versions (major.minor.build), newest first
  pipeline show-version <id> <version>  A version's YAML (a label like 1.1.12, or a build number)
  pipeline raise <id> major|minor [--note "…"]  Raises the major or minor number (makes a new build)
  pipeline describe <id>|--all        Writes the missing step descriptions with AI (empty ones only)
  pipeline restore <id> <version>    Rolls back: saves that version's settings as a new build
  pipeline compare <id> [version…] [--by build|minor|major]  Cost and time across versions
  project create <name> [--id <id>]  Adds a new, empty project (the id is made from the name unless given)
  project export <id> [--pipeline <id>]… [--out <file>] [--yaml]  The project, its pipelines, connections and icon as a zip (default ./<id>.night-shift-project.zip; no secret values). --yaml prints just the YAML
  project icon <id> <image file> | <id> --clear  Set the project's icon (PNG, JPEG, WebP or SVG, up to 256 KB) or remove it
  project import <file.zip|p.yml> [--name "…"] [--only <pipeline id>]… [--use fileConn=myConn]… [--set at=value]… [--allow <what>]… [--dry-run]  A new project from a file; everything arrives stopped
  project worktrees <id>              Its items' open git worktrees
  project log <id> [--level x] [--limit n]  Its log, newest first
  project log-write <id> <text> [--title t] [--level x]  Writes an entry to its log
  project summary <id> [--days n]     What was done: totals and a breakdown by pipeline (all time without --days)
  project backup <id>                 Backs it up to its repo now (commit or pull request)
  project backup-status <id>          The last backup, and whether one is waiting
  project preview <id> [repo]         What an agent step in it starts with (secrets by name only)
  project try-worktree <id> <repo>    Makes a test worktree, runs the setup, removes it (no AI)
  work step <run id>                  One step run in full: input, output, AI and tool calls
  work release <branch id>            Lets a branch paused before a step go on
  example list                        Sample pipelines and what each needs (\`ns call example.list --json\` has the YAML)
  example show <id>                   The questions a sample asks
  example add <id> --project <p> [--from <pipeline>] [--set name=value]… [--dry-run]  Adds a sample, stopped, with its questions answered (--from: prefilled from a pipeline made from it, to start over from the latest version)
  retention [days] [--logs days] How long transcripts (and full step logs) are kept (0 = forever)
  worktree-folder [path|--clear] The app's default worktree folder (a folder per project in it)
  owner                          Who Ask me questions are sent to
  connector test|tools <id>
  connector program <id>         The program a connection starts on this PC, and whether you approved it
  connector approve <id> <hash>  Lets it start, as connector program showed it
  provider status [id]           Sign-in and usage-limit pauses
  provider test <id>             Sign-in, then one tiny question (uses a little quota)
  provider sign-in <id>          Opens the provider's own sign-in (Claude Code's login)
  provider limits [id]           5-hour and weekly usage limits, as last read during an agent run
  provider clear-pause <id>     Lifts a usage-limit pause early
  secret set <scope> <id> <name>  Reads the value from stdin (never from the command line)
  secret list [scope] [id] | secret delete <scope> <id> <name>
  module list | module trust <name> [hash] [--full] | module untrust <name>  (--full: let it run inside the app, for one with a connector or provider)
  plugin list                    Plugin marketplaces, installed plugins and their skills
  plugin marketplace add <source>   A GitHub repo (owner/name), git address (#ref optional) or folder
  plugin marketplace update [name] | plugin marketplace remove <name>
  plugin install <plugin@marketplace> | plugin uninstall <plugin@marketplace>

  programs [--fresh] [--ini FILE]  Whether Claude Code and Codex are installed here, and how to install them
                                   (--fresh re-reads PATH; works with Night Shift closed; the installer uses it)
  completion powershell          Prints the tab completion script
  completion install|uninstall [--documents DIR]   Adds it to (or removes it from) your PowerShell
                                   profiles; the installer does this for you

  mcp-bridge                     Internal: the MCP server an AI run uses (needs a run's token)

  call <command> ['{"json":"args"}']   Any app command

Exit codes: 0 ok, 1 error, 2 not allowed, 3 Night Shift isn't running (or went away), 4 ns run --until-idle ended with items waiting on your answer.`;

// Anything but the installed app (source via tsx, or a plain `out/` build) is a development build,
// which keeps its own home and pipe.
const dev = cliIsDev(import.meta.url);

function statusText(s: AppStatus): string {
  const storage = s.storage.driver === "none" ? `unavailable (${s.storage.error})` : `${s.storage.driver}, SQLite ${s.storage.sqlite}`;
  return [
    `Night Shift ${s.version} is running${s.headless ? " headless (no window)" : ""}${s.paused ? " (paused: no new work starts)" : ""}${s.pausedPipelines?.length ? `, ${s.pausedPipelines.length} pipeline${s.pausedPipelines.length === 1 ? "" : "s"} paused` : ""}`,
    ...(s.focus?.length ? [`  Focus: ${s.focus.join(", ")} (every other pipeline is held; lift it with \`ns pipeline focus --clear\`)`] : []),
    `  home     ${s.home}`,
    `  engine   pid ${s.pid}, up ${s.uptimeSec}s, Node ${s.node}${s.electron ? `, Electron ${s.electron}` : ""}`,
    `  storage  ${storage}`,
  ].join("\n");
}

class Usage extends Error {}

/** Flags that may be given more than once: their values are joined with newlines. */
const REPEATED = new Set(["set", "use", "only", "pipeline", "keep", "take", "allow"]);
/** The values of a repeated flag. */
const many = (v: string | true | undefined) => (typeof v === "string" ? v.split("\n").filter(Boolean) : []);

/** Flags: --name value, or --flag alone (true). Positionals are everything else. */
function parse(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  // `--only` takes a value in `project import`, but is a switch in `ns run`.
  const bools = new Set(["json", "all", "active", "dry-run", "plain", "detach", "until-idle", "clear", "yaml", "no-color", "yes", ...(argv[0] === "run" ? ["only"] : [])]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!bools.has(k) && next !== undefined && !next.startsWith("--")) (flags[k] = REPEATED.has(k) && typeof flags[k] === "string" ? `${flags[k]}\n${next}` : next), i++;
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

const str = (v: string | true | undefined) => (typeof v === "string" ? v : undefined);
const onOff = (v: string | undefined) => {
  if (v === "on") return true;
  if (v === "off") return false;
  throw new Usage("Say on or off.");
};

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) process.stderr.write("Value (input is not shown in history; end with Enter, then Ctrl+Z / Ctrl+D): ");
  let s = "";
  for await (const c of process.stdin) s += c;
  return s.replace(/\r?\n$/, "");
}

const STATUS_TEXT: Record<string, string> = { present: "there", missing: "MISSING", unknown: "couldn't check", unresolved: "can't tell" };

/** The requirements as lines of text. */
function requirementsText(items: RequirementRow[]): string {
  if (!items.length) return "This pipeline needs nothing set up on a code host.";
  return items
    .map((x) => `${(STATUS_TEXT[x.status] ?? x.status).padEnd(14)} ${x.kind === "label" ? (x.host === "azure-devops" ? "tag" : "label") : "type"}  ${x.name}  on ${x.repo ?? "(can't tell which repo)"}${x.madeOnUse ? " (made on first use)" : ""}${x.error ? `  (${x.error})` : ""}`)
    .join("\n");
}

/** Asks y/N on the terminal. Anything but y or yes is no. */
async function askYes(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await new Promise<string>((resolve) => {
      rl.once("close", () => resolve(""));
      rl.question(question, resolve);
    });
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

const CONFIG = ["pipeline", "preset", "connector", "provider", "project"];

/** Maps an ns command line to an app command, its args and a text renderer. */
async function plan(pos: string[], flags: Record<string, string | true>): Promise<{ cmd: string; args?: unknown; text?: (r: any) => string }> {
  const [a, b, c, ...rest] = pos;
  const need = (v: string | undefined, what: string) => {
    if (!v) throw new Usage(`Missing ${what}. Run \`ns help\`.`);
    return v;
  };
  switch (a) {
    case "status":
      return { cmd: "app.status", text: statusText };
    case "ping":
      return { cmd: "app.ping", text: () => "Night Shift answered." };
    case "pause":
      return { cmd: "app.pause", text: () => "Paused: no new work will start. Running turns finish." };
    case "resume":
      return { cmd: "app.resume", text: () => "Resumed." };
    case "stop":
      return { cmd: "app.stop", text: () => "Night Shift is stopping." };
    case "commands":
      return { cmd: "app.commands", text: (r) => table(r, ["name", "access", "summary"]) };
    case "call":
      return { cmd: need(b, "command"), args: c ? JSON.parse(c) : {} };
    case "approve":
      return { cmd: "needs.approve", args: { ids: [need(b, "id"), c, ...rest].filter(Boolean) }, text: (r) => table(r, ["id", "ok", "error"]) };
    case "reject":
      return { cmd: "needs.reject", args: { id: need(b, "id"), note: str(flags.note) }, text: () => "Rejected." };
    case "answer":
      return { cmd: "needs.answer", args: { id: need(b, "id"), text: c, choice: str(flags.choice), ...(flags.answers !== undefined ? { answers: JSON.parse(str(flags.answers) ?? "null") } : {}) }, text: () => "Answered." };
    case "guide":
      return { cmd: "help.guide", args: b ? { section: [b, c, ...rest].filter(Boolean).join(" ") } : {}, text: (r) => (r as { text: string }).text };
    case "limits":
      return { cmd: "limits.list", text: (r) => table(r, ["kind", "name", "state", "detail"]) };
    case "budgets":
    case "budget":
      if (b === "put") return { cmd: "budgets.set", args: { budgets: JSON.parse(fs.readFileSync(need(c, "file.json"), "utf8")) }, text: () => "Budgets saved." };
      return {
        cmd: "budgets.list",
        text: (r) =>
          `${table(r.budgets.map((x: any) => ({ ...x, scope: x.target ? `${x.scope}:${x.target}` : x.scope, spent: `$${x.spent.toFixed(2)} of $${x.limitUsd}` })), ["id", "scope", "period", "spent", "state"])}`,
      };
    case "ask":
      switch (b) {
        case "list":
        case undefined:
          return { cmd: "ask.list", text: (r) => table(r, ["needs", "id", "pipeline", "title", "question"]) };
        case "preview":
          return { cmd: "ask.preview", args: { id: need(c, "id"), stop: !!flags.stop }, text: (r) => (r.stopped !== undefined ? (r.stopped ? "Stopped the preview." : "No preview was running.") : `Started the preview in ${r.cwd}.`) };
        case "open":
          return { cmd: "ask.open-folder", args: { id: need(c, "id") }, text: (r) => `Opened ${r.dir}.` };
        case "session":
          return { cmd: "ask.open-session", args: { id: need(c, "id") }, text: (r) => `Opened session ${r.session} in ${r.cwd}. Close that window when you're done.` };
        case "chat":
          if (flags.stop) return { cmd: "ask.chat-stop", args: { id: need(c, "id") }, text: (r) => (r.stopped ? "Stopped the reply." : "No reply was coming.") };
          return { cmd: "ask.chat", args: { id: need(c, "id"), text: need(rest[0], '"message"') }, text: () => `Sent. The reply goes on its timeline: ns work show ${c}` };
      }
      break;
    case "overview":
      return { cmd: "pipeline.overview", text: (r) => table(r, ["id", "name", "running", "inFlight", "needsYou", "today", "errors"]) };
    case "example":
      if (b === "show") {
        const id = need(c, "sample id");
        return {
          cmd: "example.list",
          text: (r: any[]) => {
            const x = r.find((s) => s.id === id) ?? r.find((s) => s.id.startsWith(id));
            if (!x) throw new Usage(`No sample "${id}". Run \`ns example list\`.`);
            const rows = x.inputs.map((i: any) => ({ id: i.id, kind: i.kind, label: i.label, asked: i.default !== undefined ? `default ${i.default}` : i.optional ? "optional" : "required" }));
            return [`${x.title}: ${x.description}`, `Needs: ${x.needs.join("; ") || "nothing else"}`, "", table(rows, ["id", "kind", "label", "asked"])].join("\n");
          },
        };
      }
      if (b === "add") {
        const answers: Record<string, string> = {};
        for (const kv of typeof flags.set === "string" ? flags.set.split("\n") : []) {
          const at = kv.indexOf("=");
          if (at < 1) throw new Usage(`--set takes name=value, not "${kv}".`);
          answers[kv.slice(0, at)] = kv.slice(at + 1);
        }
        return {
          cmd: "example.add",
          args: { id: need(c, "sample id"), answers, project: need(str(flags.project), "--project <id>"), ...(str(flags.from) ? { from: str(flags.from) } : {}), dryRun: !!flags["dry-run"] },
          text: (r: any) => {
            const missing = Object.entries(r.answerErrors as Record<string, string>);
            if (missing.length) throw new Usage(`Not added. Answer these with --set name=value:\n${missing.map(([k, m]) => `  ${k}: ${m}`).join("\n")}`);
            const lines = [`${flags["dry-run"] ? "Would add" : "Added"} ${r.pipeline.id} (stopped).`];
            if (r.connectors.length) lines.push(`Connections: ${r.connectors.join(", ")}.`);
            if (r.projectChange) lines.push(`Project: ${r.projectChange.boundary === "added" ? "gets a boundary, " : "boundary kept, "}with ${r.projectChange.repos.map((x: any) => x.repo).join(", ") || "no repos"}.`);
            for (const p of r.problems) lines.push(`${p.level}: ${p.at ? `${p.at}: ` : ""}${p.message}`);
            return lines.join("\n");
          },
        };
      }
      return { cmd: "example.list", text: (r) => table(r.map((x: any) => ({ ...x, needs: x.needs.join("; ") })), ["id", "title", "version", "needs"]) };
    case "worktree-folder":
      return b === undefined && !flags.clear
        ? { cmd: "worktrees.get", args: {}, text: (r) => (r.folder ? `Worktrees go in ${r.folder} (a folder per project).` : `Worktrees go in Night Shift's data folder (${r.dataFolder}).`) }
        : { cmd: "worktrees.set", args: { folder: flags.clear ? "" : b }, text: (r) => (r.folder ? `Saved: new worktrees go in ${r.folder}.` : "Saved: new worktrees go in Night Shift's data folder.") };
    case "owner":
      return { cmd: "owner.get", text: (r) => JSON.stringify(r, null, 2) };
    case "retention":
      return b === undefined && flags.logs === undefined
        ? { cmd: "retention.get", args: {}, text: (r) => `Transcripts of finished work are ${r.transcriptDays ? `kept ${r.transcriptDays} days` : "kept forever"}; full step logs ${r.logDays ? `${r.logDays} days` : "forever"}. Transcripts use ${(r.disk.bytes / 1048576).toFixed(1)} MB for ${r.disk.items} item(s).` }
        : { cmd: "retention.set", args: { ...(b !== undefined ? { transcriptDays: Number(b) } : {}), ...(typeof flags.logs === "string" ? { logDays: Number(flags.logs) } : {}) }, text: () => "Saved." };
    case "needs":
      if (b === "list" || !b) return { cmd: "needs.list", args: { all: !!flags.all }, text: (r) => table(r, ["id", "work_id", "status", "kind", "step", "question"]) };
      break;
    case "work":
      switch (b) {
        case "list":
        case undefined:
          return {
            cmd: "work.list",
            args: { pipeline: str(flags.pipeline), stage: str(flags.stage), active: !!flags.active, ref: str(flags.ref) },
            text: (r) =>
              table(
                (flags["group-ref"] ? groupByRef(r) : r).map((x: any) => ({ ...x, ref: x.ref?.label ?? "", at: x.steps.map((st: any) => `${st.step}${st.status === "running" ? "" : ` (${st.status})`}`).join(", ") })),
                ["id", "ref", "pipeline", "stage", "at", "title"],
              ),
          };
        case "show":
          return { cmd: "work.show", args: { id: need(c, "id") }, text: (r) => JSON.stringify(r, null, 2) };
        case "retry":
        case "start-now":
          return { cmd: `work.${b}`, args: { id: need(c, "id") }, text: () => "Done." };
        case "retry-from":
          return {
            cmd: "work.retry-from",
            args: { id: need(c, "id"), step: need(rest[0], "step"), version: flags.pinned ? "pinned" : "current", ...(typeof flags.note === "string" ? { note: flags.note } : {}) },
            text: (r) => `Running again from ${rest[0]} on version ${(r as { version: number }).version}.`,
          };
        case "cancel":
          return { cmd: "work.cancel", args: { id: need(c, "id"), again: !!flags.again, retry: !!flags.retry, never: !!flags.never, revert: !!flags.revert }, text: () => (flags.again ? "Cancelled; it runs again once the undo is through." : flags.retry ? "Cancelled; its trigger can take it in again." : flags.never ? "Cancelled; this pipeline won't take it again." : "Done.") };
        case "run-again":
          return { cmd: "work.run-again", args: { id: need(c, "id") }, text: (r) => `Running again as #${(r as { id: number }).id}.` };
        case "step":
          return { cmd: "work.step", args: { id: need(c, "run id") }, text: (r) => JSON.stringify(r, null, 2) };
        case "release":
          return { cmd: "work.release", args: { branch: need(c, "branch id") }, text: () => "Released." };
        case "undo-again":
          return { cmd: "work.undo-again", args: { id: need(c, "id") }, text: (r) => { const o = r as { undone: number; left: number }; return `Undid ${o.undone}; ${o.left} still to undo.`; } };
        case "transcript":
          return {
            cmd: "work.transcript",
            args: { id: need(c, "id"), full: !!flags.full, session: str(flags.session) },
            text: (r: { session: string; steps?: { type: string; text: string }[]; lines?: unknown[] }[]) =>
              r.length
                ? r.map((x) => [`── session ${x.session}`, ...(x.steps ? x.steps.map((st) => `${st.type === "tool" ? "  ▸ " : st.type === "tool_result" ? "  ✗ " : st.type === "result" ? "= " : ""}${st.text}`) : (x.lines ?? []).map((l) => JSON.stringify(l)))].join("\n")).join("\n\n")
                : "No AI runs yet.",
          };
      }
      break;
    case "secret":
      if (b === "set") {
        const [scope, id, name] = [need(c, "scope"), need(rest[0], "id"), need(rest[1], "name")];
        return { cmd: "secret.set", args: { scope, id, name, value: await readStdin() }, text: (r) => `Saved ${r.saved}.` };
      }
      if (b === "list" || !b) return { cmd: "secret.list", args: { scope: c, id: rest[0] }, text: (r: string[]) => r.join("\n") || "(none)" };
      if (b === "delete") return { cmd: "secret.delete", args: { scope: need(c, "scope"), id: need(rest[0], "id"), name: need(rest[1], "name") }, text: () => "Deleted." };
      break;
    case "module":
      if (b === "list" || !b)
        return {
          cmd: "module.list",
          text: (r) =>
            [table(r.modules, ["kind", "name", "title", "from"]), "", `Folder modules (${r.dir}):`, table(r.folder.map((m: any) => ({ ...m, hash: m.hash.slice(0, 12) })), ["name", "trusted", "loaded", "hash", "error"])].join(
              "\n",
            ),
        };
      if (b === "trust") return { cmd: "module.trust", args: { name: need(c, "name"), hash: rest[0], ...(flags.full ? { full: true } : {}) }, text: (r) => (r?.loaded ? `Trusted and loaded ${r.name}.` : `Trusted ${c}. ${r?.error ?? ""}${r?.needsFull ? `\nTo allow it: ns module trust ${c} --full` : ""}`) };
      if (b === "untrust") return { cmd: "module.untrust", args: { name: need(c, "name") }, text: (r) => `${c} is no longer trusted.${r?.restart ? " Restart Night Shift to stop it completely." : ""}` };
      break;
    case "plugin":
      if (b === "list" || !b)
        return {
          cmd: "plugin.list",
          text: (r) =>
            [
              `Marketplaces (${r.dir}):`,
              table(r.marketplaces.map((m: any) => ({ name: m.name, source: m.source.repo ?? m.source.url ?? m.source.path, plugins: m.plugins.length, commit: (m.commit ?? "").slice(0, 12), error: m.error ?? "" })), ["name", "source", "plugins", "commit", "error"]),
              "",
              "Installed plugins:",
              table(r.installed.map((p: any) => ({ id: p.id, version: p.version ?? "", commit: (p.commit ?? "").slice(0, 12) })), ["id", "version", "commit"]),
              "",
              "Skills:",
              table(r.skills.map((s: any) => ({ name: s.name, id: s.id, description: s.description.length > 80 ? s.description.slice(0, 77) + "..." : s.description })), ["name", "id", "description"]),
              ...r.errors.map((x: any) => `  ${x.plugin}: ${x.error}`),
            ].join("\n"),
        };
      if (b === "marketplace" && c === "add") return { cmd: "plugin.marketplace-add", args: { source: need(rest[0], "source") }, text: (r) => `Added marketplace ${r.name}.` };
      if (b === "marketplace" && c === "update")
        return { cmd: "plugin.marketplace-update", args: { name: rest[0] }, text: (r: any[]) => r.map((x) => `Updated ${x.marketplace}${x.commit ? ` to ${x.commit.slice(0, 12)}` : ""}${x.plugins.length ? `; reinstalled ${x.plugins.join(", ")}` : ""}.`).join("\n") || "No marketplaces." };
      if (b === "marketplace" && c === "remove")
        return { cmd: "plugin.marketplace-remove", args: { name: need(rest[0], "name") }, text: (r) => (r.removed ? `Removed${r.plugins.length ? `, with ${r.plugins.join(", ")}` : ""}.` : "Nothing to remove.") };
      if (b === "install") return { cmd: "plugin.install", args: { id: need(c, "plugin@marketplace") }, text: (r) => `Installed ${r.id}: ${r.skills.length ? r.skills.join(", ") : "no skills"}.` };
      if (b === "uninstall") return { cmd: "plugin.uninstall", args: { id: need(c, "plugin@marketplace") }, text: (r) => (r.removed ? "Uninstalled." : "Nothing to uninstall.") };
      break;
  }
  if (a && CONFIG.includes(a)) {
    switch (b) {
      case "list":
      case undefined:
        return { cmd: `${a}.list`, text: (r) => table(r, ["id", "name", ...(a === "pipeline" ? ["running"] : a === "connector" || a === "provider" ? ["type"] : [])]) };
      case "show":
        return { cmd: `${a}.show`, args: { id: need(c, "id") }, text: (r) => JSON.stringify(r, null, 2) };
      case "put":
        return { cmd: `${a}.put`, args: { config: JSON.parse(fs.readFileSync(need(c, "file"), "utf8")) }, text: (r) => (a === "pipeline" ? [`Saved pipeline ${r.pipeline.id}${r.stopped ? "; it has errors, so it was stopped" : ""}.`, ...r.problems.map((x: any) => `  ${x.level}: ${x.message}`)].join("\n") : `Saved ${a} ${r.id}.`) };
      case "remove":
        return { cmd: `${a}.remove`, args: { id: need(c, "id") }, text: (r) => (r.removed ? "Removed." : "Nothing to remove.") };
    }
    if (a === "pipeline" && b === "mark-reviewed") return { cmd: "pipeline.mark-reviewed", args: { id: need(c, "id") }, text: (r) => (r.resumed ? `${r.id} is marked reviewed and resumed (the upgrade had paused it).` : `${r.id} is marked reviewed: it can be started now.`) };
    if (a === "pipeline" && (b === "start" || b === "stop")) return { cmd: `pipeline.${b}`, args: { id: need(c, "id") }, text: (r) => `${r.id} is ${r.running ? "running" : "stopped"}.${r.resumed ? " (pause lifted)" : ""}` };
    if (a === "pipeline" && b === "focus") {
      const ids = [c, ...rest].filter((x): x is string => !!x);
      if (flags.clear) return { cmd: "pipeline.focus", args: { ids: null }, text: () => "Focus lifted: every pipeline runs." };
      if (!ids.length) return { cmd: "app.status", text: (r: AppStatus) => (r.focus?.length ? `Running only: ${r.focus.join(", ")}. Lift it with \`ns pipeline focus --clear\`.` : "No focus: every running pipeline runs.") };
      return { cmd: "pipeline.focus", args: { ids }, text: (r) => `Running only: ${(r.focus ?? []).join(", ")}. Every other pipeline is held until \`ns pipeline focus --clear\`.` };
    }
    if (a === "pipeline" && (b === "pause" || b === "resume")) return { cmd: `pipeline.${b}`, args: { id: need(c, "id") }, text: (r) => `${r.id} is ${b === "pause" ? "paused" : "resumed"}.` };
    if (a === "project" && b === "worktrees")
      return { cmd: "project.worktrees", args: { id: need(c, "id") }, text: (r: any[]) => (r.length ? table(r.map((x) => ({ item: x.workId, stage: x.stage, branch: x.branch, dir: x.dir })), ["item", "stage", "branch", "dir"]) : "No worktrees open.") };
    if (a === "project" && b === "log")
      return {
        cmd: "project.log",
        args: { id: need(c, "id"), ...(typeof flags.level === "string" ? { level: flags.level } : {}), ...(typeof flags.limit === "string" ? { limit: Number(flags.limit) } : {}) },
        text: (r: any) =>
          r.entries.length
            ? table(
                r.entries.map((x: any) => ({ time: new Date(x.at).toLocaleString(), level: x.level, pipeline: x.pipelineName ?? "", item: x.workId ? `#${x.workId}` : "", entry: [x.title, x.text].filter(Boolean).join(": ").replace(/\s+/g, " ").slice(0, 120) })),
                ["time", "level", "pipeline", "item", "entry"],
              ) + (r.more ? "\n(more: use --limit)" : "")
            : "Nothing logged yet.",
      };
    if (a === "project" && b === "log-write")
      return {
        cmd: "project.log-write",
        args: { id: need(c, "id"), text: need(rest[0], "text"), ...(typeof flags.title === "string" ? { title: flags.title } : {}), ...(typeof flags.level === "string" ? { level: flags.level } : {}) },
        text: (r: any) => `Logged (entry ${r.id}).`,
      };
    if (a === "project" && b === "summary") {
      const days = typeof flags.days === "string" ? Number(flags.days) : 0;
      return {
        cmd: "project.summary",
        args: { id: need(c, "id"), ...(days > 0 ? { from: Date.now() - days * 86_400_000 } : {}) },
        text: (r: any) => {
          const t = r.totals;
          return [
            `Done ${t.done}, failed ${t.failed}, cancelled ${t.cancelled}; active now ${t.active}; waiting on you ${t.needsYou}.`,
            `Success rate ${t.successRate === null ? "—" : `${Math.round(t.successRate * 100)}%`}; median time to done ${t.medianDoneMs === null ? "—" : `${Math.round(t.medianDoneMs / 60_000)} min`}.`,
            `AI cost $${t.costUsd.toFixed(2)} over ${t.aiCalls} call(s); log entries ${t.logCount} (${t.logWarnings} warning/error).`,
            ...(r.byPipeline.length ? ["", table(r.byPipeline.map((x: any) => ({ pipeline: x.name, done: x.done, failed: x.failed, active: x.active, cost: `$${x.costUsd.toFixed(2)}` })), ["pipeline", "done", "failed", "active", "cost"])] : []),
          ].join("\n");
        },
      };
    }
    if (a === "project" && b === "create")
      return { cmd: "project.create", args: { name: need(c, "name"), ...(typeof flags.id === "string" ? { id: flags.id } : {}) }, text: (r) => `Added project ${r.name} (${r.id}).` };
    if (a === "project" && b === "export") {
      const id = need(c, "id");
      return {
        cmd: "project.export",
        args: { id, ...(many(flags.pipeline).length ? { pipelines: many(flags.pipeline) } : {}) },
        text: (r) => {
          if (flags.yaml) return r.yaml;
          const out = path.resolve(str(flags.out) || `${id}.night-shift-project.zip`);
          fs.writeFileSync(out, Buffer.from(r.zip, "base64"));
          const asked = r.secrets.length ? ` Asked for on import: ${r.secrets.map((x: any) => x.name).join(", ")}.` : "";
          return `Wrote ${out}: ${r.pipelines.length} pipeline(s), ${r.connectors.length} connection(s)${r.icon ? ", icon" : ""}.${asked}`;
        },
      };
    }
    if (a === "project" && b === "icon") {
      const id = need(c, "id");
      if (flags.clear) return { cmd: "project.icon-clear", args: { id }, text: (r) => (r.removed ? `Removed the icon of ${id}.` : `${id} had no icon.`) };
      const file = need(rest[0], "file");
      return { cmd: "project.icon-set", args: { id, data: fs.readFileSync(file).toString("base64") }, text: (r) => `Set the icon of ${r.id} (${r.mime}, ${Math.ceil(r.bytes / 1024)} KB).` };
    }
    if (a === "project" && b === "import") {
      const pairs = (name: string, list: string[]) =>
        Object.fromEntries(
          list.map((kv) => {
            const at = kv.indexOf("=");
            if (at < 1) throw new Usage(`--${name} takes a=b, not "${kv}".`);
            return [kv.slice(0, at), kv.slice(at + 1)];
          }),
        );
      const raw = fs.readFileSync(need(c, "file"));
      return {
        cmd: "project.import",
        args: {
          ...(raw.length >= 4 && raw[0] === 0x50 && raw[1] === 0x4b && raw[2] === 3 && raw[3] === 4 ? { zip: raw.toString("base64") } : { yaml: raw.toString("utf8") }),
          dryRun: !!flags["dry-run"],
          ...(str(flags.name) ? { name: str(flags.name) } : {}),
          ...(many(flags.only).length ? { pipelines: many(flags.only) } : {}),
          map: pairs("use", many(flags.use)),
          values: pairs("set", many(flags.set)),
          allow: many(flags.allow),
        },
        text: (r) =>
          [
            `${r.dryRun ? "Would make" : "Made"} project ${r.project.id} (${r.project.name}).`,
            `${r.dryRun ? "Would import" : "Imported"} ${r.pipelines.length} pipeline(s) and ${r.connectors.made.length} connection(s); they arrive stopped.`,
            ...r.connectors.used.map((x: any) => `  using your ${x.id} for ${x.fileId}`),
            ...(r.programs ?? []).map((x: any) => `  ${x.id} starts a program, once you approve it: ${x.line}\n    ns connector approve ${x.id} ${x.hash}`),
            ...(r.refused ?? []).map((x: any) => `  left out (${x.kind}): ${x.text}\n    to keep it, import with --allow ${JSON.stringify(x.key)}`),
            ...r.pipelines.flatMap((p: any) => p.problems.map((x: any) => `  ${p.id} ${x.level}: ${x.message}`)),
            ...r.missing.map((x: any) => `  not set: ${x.at}. Fill it in on the project's or connection's page; the pipeline check flags it until then.`),
            ...r.secrets.map((x: any) => `  set secret: ns secret set ${x.scope} ${x.id} ${x.name}`),
            ...(r.notes ?? []).map((x: string) => `  note: ${x}`),
          ].join("\n"),
      };
    }
    if (a === "project" && b === "backup")
      return {
        cmd: "project.backup",
        args: { id: need(c, "id") },
        text: (r: any) => (!r.ok ? `Backup failed: ${r.error}` : r.noChanges ? "No changes." : r.prUrl ? `Backed up ${r.commit} to ${r.branch}\nPR: ${r.prUrl}` : `Backed up ${r.commit} to ${r.branch}`),
      };
    if (a === "project" && b === "backup-status")
      return {
        cmd: "project.backup-status",
        args: { id: need(c, "id") },
        text: (r: any) =>
          [r.never ? "Not backed up yet." : r.ok ? (r.noChanges ? `No changes at ${new Date(r.at).toLocaleString()}.` : `Backed up ${r.commit} to ${r.branch} at ${new Date(r.at).toLocaleString()}.`) : `Backup failed: ${r.error}`, ...(r.prUrl ? [`PR: ${r.prUrl}`] : []), ...(r.pending ? ["Another backup is waiting."] : [])].join("\n"),
      };
    if (a === "project" && b === "preview")
      return {
        cmd: "project.preview",
        args: { id: need(c, "id"), ...(rest[0] ? { repo: rest[0] } : {}) },
        text: (r) =>
          [["cwd", r.cwd], ["branch", r.branch ?? "-"], ["setup", r.setup ?? "none"], ["write", r.write.join(", ")], ["read", r.read.join(", ") || "-"], ["env", r.env.join("  ") || "-"], ["shell", r.shell.join("  ") || "-"], ["may", r.may.join(", ") || "-"]]
            .map(([k, v]) => `${String(k).padEnd(8)} ${v}`)
            .join("\n"),
      };
    if (a === "project" && b === "try-worktree") return { cmd: "project.try-worktree", args: { id: need(c, "id"), repo: need(rest[0], "repo") }, text: (r) => `${r.ok ? "It worked" : "The setup failed"} (${Math.round(r.ms / 1000)}s).${r.output ? `\n${r.output}` : ""}` };
    if (a === "pipeline" && b === "check") return { cmd: "pipeline.check", args: { id: need(c, "id") }, text: (r) => (r.length ? r.map((x: any) => `${x.level}: ${x.message}`).join("\n") : "No problems.") };
    if (a === "pipeline" && b === "requirements") {
      const shell = str(flags.script) ?? (flags.script === true ? (process.platform === "win32" ? "powershell" : "bash") : undefined);
      if (shell && shell !== "bash" && shell !== "powershell") throw new Usage("--script takes bash or powershell.");
      return {
        cmd: "pipeline.requirements",
        args: { id: need(c, "id") },
        text: (r) => (shell ? requirementsScript(r.items, shell as "bash" | "powershell") : requirementsText(r.items)),
      };
    }
    if (a === "pipeline" && b === "setup")
      return {
        cmd: "pipeline.setup",
        args: { id: need(c, "id") },
        text: (r) => (r.results.length ? r.results.map((x: any) => `${x.result}  ${x.name} on ${x.repo}${x.error ? `: ${x.error}` : ""}`).join("\n") : "Nothing to create."),
      };
    if (a === "pipeline" && b === "check-now")
      return str(flags.trigger)
        ? { cmd: "trigger.check-now", args: { pipeline: need(c, "id"), trigger: str(flags.trigger) }, text: (r) => (r.started ? `Checked: ${r.new} new item(s).` : "It's already checking.") }
        : { cmd: "pipeline.check-now", args: { id: need(c, "id") }, text: (r) => `Checked: ${r.new} new item(s).` };
    if (a === "pipeline" && b === "test")
      return { cmd: "pipeline.test-item", args: { id: need(c, "id"), title: need(rest[0], '"title"'), body: str(flags.body), trigger: str(flags.trigger) }, text: (r) => `Test item #${r.id} started. It stops before every action: ns work show ${r.id}` };
    if (a === "pipeline" && b === "export") return { cmd: "pipeline.export", args: { id: need(c, "id") }, text: (r) => r.yaml };
    if (a === "pipeline" && b === "versions")
      return {
        cmd: "pipeline.versions",
        args: { id: need(c, "id") },
        text: (r) => r.map((v: any) => `${v.label}${v.current ? " (current)" : ""}  ${new Date(v.at).toISOString().slice(0, 16).replace("T", " ")}  ${v.source}  ${v.items} item(s)${v.note ? `  ${v.note}` : ""}`).join("\n"),
      };
    if (a === "pipeline" && b === "show-version") return { cmd: "pipeline.version", args: { id: need(c, "id"), version: need(rest[0], "<version>") }, text: (r) => r.yaml };
    if (a === "pipeline" && b === "raise") {
      const part = need(rest[0], "major|minor");
      return { cmd: "pipeline.version-raise", args: { id: need(c, "id"), part, ...(str(flags.note) ? { note: str(flags.note) } : {}) }, text: (r) => `Now at ${r.label}.` };
    }
    if (a === "pipeline" && b === "describe")
      return {
        cmd: "pipeline.describe",
        args: flags.all ? { all: true } : { id: need(c, "id") },
        text: (r) => r.pipelines.map((p: any) => `${p.id}: ${p.skipped ? p.skipped : `Filled ${p.filled} description(s).`}`).join("\n") || "No pipelines.",
      };
    if (a === "pipeline" && b === "restore")
      return {
        cmd: "pipeline.restore",
        args: { id: need(c, "id"), version: need(rest[0], "<version>") },
        text: (r) => [`Restored as ${r.label}${r.stopped ? "; it's stopped because of its problems" : ""}.`, ...r.problems.map((x: any) => `  ${x.level}: ${x.at ? `${x.at}: ` : ""}${x.message}`)].join("\n"),
      };
    if (a === "pipeline" && b === "compare")
      return {
        cmd: "pipeline.compare",
        args: { id: need(c, "id"), ...(rest.length ? { versions: rest } : {}), ...(str(flags.by) ? { by: str(flags.by) } : {}) },
        text: (r) =>
          r.columns
            .map((col: any) => `${col.label}: ${col.items.finished} finished (${col.items.done} done, ${col.items.failed} failed), avg $${col.items.avgUsd.toFixed(4)}, avg run ${Math.round(col.items.avgRunMs / 1000)}s`)
            .join("\n") || "No finished items to compare.",
      };
    if (a === "pipeline" && b === "upgrade") {
      const ids = [need(c, "id"), ...rest];
      const set: Record<string, string> = {};
      for (const kv of typeof flags.set === "string" ? flags.set.split("\n") : []) {
        const at = kv.indexOf("=");
        if (at < 1) throw new Usage(`--set takes name=value, not "${kv}".`);
        set[kv.slice(0, at)] = kv.slice(at + 1);
      }
      const picks: Record<string, string> = Object.fromEntries([...many(flags.keep).map((k) => [k, "mine"]), ...many(flags.take).map((k) => [k, "sample"])]);
      for (const k of many(flags.keep)) if (many(flags.take).includes(k)) throw new Usage(`${k} is in both --keep and --take.`);
      return {
        cmd: "pipeline.upgrade",
        args: { ids, ...(Object.keys(set).length ? { answers: Object.fromEntries(ids.map((id) => [id, set])) } : {}), ...(Object.keys(picks).length ? { choices: Object.fromEntries(ids.map((id) => [id, picks])) } : {}), dryRun: !!flags["dry-run"] },
        text: (r: any) => {
          if (!r.dryRun) return r.pipelines.flatMap((p: any) => [`Upgraded ${p.id} to ${p.label}; it is marked Not reviewed${p.stopped ? ", and stopped because of its problems" : p.paused ? ", and paused until ns pipeline mark-reviewed resumes it" : ""}. ns pipeline restore ${p.id} <version> rolls it back.`, ...p.problems.map((x: any) => `  ${x.level}: ${x.at ? `${x.at}: ` : ""}${x.message}`)]).join("\n");
          return r.pipelines
            .map((p: any) => {
              const out = [`${p.name} (${p.id}): ${p.title} version ${p.from} → ${p.to}`];
              if (p.choices.length) {
                out.push(p.baseKnown ? "You changed these since it was made from the sample. Keep yours (--keep <change>) or take the sample's (--take <change>) for each; all covers the rest:" : "Night Shift doesn't know how this pipeline looked when it was made from the sample, so every difference is listed. Keep the pipeline's (--keep <change>) or take the sample's (--take <change>) for each; all covers the rest:");
                for (const c of p.choices) out.push(`  ${c.id}  ${c.title}${c.sampleChanged ? " (the new version changes this too)" : ""}${c.pick ? `: ${c.pick === "mine" ? "kept" : "the sample's"}` : ""}`);
              }
              const noted = p.customizations.filter((x: any) => !x.gone);
              if (noted.length) out.push("Your customization notes (they stay):", ...noted.map((x: any) => `  ${x.name} (${x.id}): ${x.note.replace(/\n/g, "\n    ")}`));
              out.push(...p.notes);
              for (const [k, m] of Object.entries(p.answerErrors as Record<string, string>)) out.push(`Needs an answer: --set ${k}=…  (${(p.inputs.find((i: any) => i.id === k) as any)?.label ?? k}: ${m})`);
              if (p.newConnectors.length) out.push(`New connections: ${p.newConnectors.map((c: any) => c.id).join(", ")}`);
              const diff = lineDiff(p.before, p.after).filter((l) => l.op !== " ");
              out.push(diff.length ? diff.map((l) => `${l.op} ${l.line}`).join("\n") : "The pipeline itself doesn't change.");
              for (const x of p.problems) out.push(`${x.level}: ${x.at ? `${x.at}: ` : ""}${x.message}`);
              return out.join("\n");
            })
            .join("\n\n");
        },
      };
    }
    if (a === "pipeline" && b === "dismiss-update")
      return { cmd: "pipeline.dismiss-update", args: { id: need(c, "id") }, text: (r) => `Hidden until a newer version of the sample than ${r.dismissed} comes out.` };
    if (a === "pipeline" && b === "copy")
      return {
        cmd: "pipeline.copy",
        args: { id: need(c, "id"), project: need(str(flags.project), "--project <id>"), ...(str(flags.name) ? { name: str(flags.name) } : {}), ...(flags["dry-run"] ? { dryRun: true } : {}) },
        text: (r) => [`${r.dryRun ? "Would copy" : "Copied"} to ${r.id} (${r.name}) in ${r.project}; it's stopped.`, ...r.problems.map((x: any) => `  ${x.level}: ${x.at ? `${x.at}: ` : ""}${x.message}`)].join("\n"),
      };
    if (a === "pipeline" && b === "import")
      return {
        cmd: "pipeline.import",
        args: { yaml: fs.readFileSync(need(c, "file"), "utf8"), dryRun: !!flags["dry-run"], ...(str(flags.project) ? { project: str(flags.project) } : {}) },
        text: (r) =>
          [
            `${r.dryRun ? "Would import" : "Imported"} ${r.pipelines.length} pipeline(s) and ${r.connectors.length} connector(s); pipelines arrive stopped.`,
            ...(r.programs ?? []).map((x: any) => `  ${x.id} starts a program, once you approve it: ${x.line}\n    ns connector approve ${x.id} ${x.hash}`),
            ...r.pipelines.flatMap((p: any) => p.problems.map((x: any) => `  ${p.id} ${x.level}: ${x.message}`)),
            ...r.secrets.map((x: any) => `  set secret: ns secret set ${x.scope} ${x.id} ${x.name}`),
          ].join("\n"),
      };
    if (a === "connector" && b === "test") return { cmd: "connector.test", args: { id: need(c, "id") }, text: (r) => JSON.stringify(r, null, 2) };
    if (a === "provider" && b === "status")
      return {
        cmd: "provider.status",
        args: { name: c },
        text: (r: Record<string, { ok: boolean; detail?: string; pausedUntil?: string }>) =>
          Object.entries(r).map(([id, st]) => `${id}: ${st.ok ? "ok" : "problem"}${st.detail ? ` (${st.detail})` : ""}${st.pausedUntil ? `, paused until ${new Date(st.pausedUntil).toLocaleString()}` : ""}`).join("\n") || "No providers.",
      };
    if (a === "provider" && b === "limits")
      return { cmd: "provider.limits", args: { name: c }, text: (r: Record<string, LimitsEntry>) => Object.entries(r).map(([id, e]) => limitsLine(id, e)).join("\n") || "No providers." };
    if (a === "provider" && b === "test")
      return { cmd: "provider.test", args: { name: need(c, "id") }, text: (r) => (r.answer ? `OK: ${r.status.detail ?? "signed in"}; it answered ${JSON.stringify(r.answer)}.` : `Not ready: ${r.status?.detail ?? "unknown"}`) };
    if (a === "provider" && b === "sign-in") return { cmd: "provider.sign-in", args: { name: need(c, "id") }, text: (r) => (r.ok ? `Signed in${r.detail ? ` (${r.detail})` : ""}; waiting work goes on.` : `Still not signed in: ${r.detail ?? "unknown"}`) };
    if (a === "provider" && b === "clear-pause") return { cmd: "provider.clear-pause", args: { name: need(c, "id") }, text: () => "Pause lifted." };
    if (a === "connector" && b === "program")
      return { cmd: "connector.program", args: { id: need(c, "id") }, text: (r) => (!r ? "It starts no program." : r.approved ? `Approved: ${r.line}` : `Not approved: ${r.line}\nTo let it start: ns connector approve ${c} ${r.hash}`) };
    if (a === "connector" && b === "approve") return { cmd: "connector.approve-program", args: { id: need(c, "id"), hash: need(rest[0], "hash (from ns connector program)") }, text: (r) => `Approved: ${r.line}` };
    if (a === "connector" && b === "tools") return { cmd: "connector.tools", args: { id: need(c, "id") }, text: (r) => table(r, ["name", "access", "description"]) };
  }
  throw new Usage(`Unknown command: ${pos.join(" ")}. Run \`ns help\`.`);
}

async function main(argv: string[]): Promise<number> {
  if (argv[0] === "__complete") return completeWords(argv.slice(1));
  const { pos, flags } = parse(argv);
  if (pos[0] === "completion") {
    if (pos[1] === "install" || pos[1] === "uninstall") {
      const { installCompletion, uninstallCompletion } = await import("./profile.js");
      const docs = typeof flags.documents === "string" ? flags.documents : path.join(os.homedir(), "Documents");
      const changed = pos[1] === "install" ? installCompletion(docs) : uninstallCompletion(docs);
      console.log(changed.length ? `${pos[1] === "install" ? "Added to" : "Removed from"}: ${changed.join(", ")}` : "Nothing to change.");
      return EXIT.ok;
    }
    if (pos[1] !== "powershell") {
      console.error("Usage: ns completion powershell | install | uninstall");
      return EXIT.error;
    }
    process.stdout.write(POWERSHELL_SCRIPT);
    return EXIT.ok;
  }
  if (pos[0] === "programs") {
    // Runs here, not through the app: the installer calls it while Night Shift isn't running.
    const { checkPrograms } = await import("../providers/programs.js");
    const rows = await checkPrograms({ freshPath: !!flags.fresh });
    if (flags.json) console.log(JSON.stringify(rows, null, 2));
    else
      for (const r of rows) console.log(r.found ? `${r.title}  found  ${r.version ?? ""} (${r.path})` : `${r.title}  not installed: ${r.installSteps.join(" ")} ${r.installUrl}`);
    if (typeof flags.ini === "string") {
      const ini = rows.map((r) => `[${r.id}]\r\nfound=${r.found ? 1 : 0}\r\npath=${r.path ?? ""}\r\nversion=${r.version ?? ""}\r\n`).join("\r\n");
      fs.writeFileSync(flags.ini, ini);
    }
    return EXIT.ok;
  }
  if (pos[0] === "mcp-bridge") {
    // Runs as the MCP server for one AI run; Night Shift passes the pipe and the run's token.
    const { runBridge } = await import("../bridge/index.js");
    await runBridge();
    return EXIT.ok;
  }
  const json = !!flags.json;
  if (!pos.length || pos[0] === "help" || flags.help) {
    console.log(HELP);
    return EXIT.ok;
  }
  if ((pos[0] === "start" || pos[0] === "open") && pos.length === 1) return launchApp();
  if (pos[0] === "run") {
    const { runPipelines } = await import("./run.js");
    return runPipelines(
      {
        names: pos.slice(1),
        only: !!flags.only,
        detach: !!flags.detach,
        untilIdle: !!flags["until-idle"],
        plain: !!flags.plain,
        json,
        noColor: !!flags["no-color"] || !!process.env.NO_COLOR,
        intervalSec: typeof flags.interval === "string" ? Number(flags.interval) : 2,
      },
      realDeps(),
    );
  }
  let p: Awaited<ReturnType<typeof plan>>;
  try {
    p = await plan(pos, flags);
  } catch (e) {
    console.error((e as Error).message);
    return EXIT.error;
  }
  const home = resolveHome(dev);
  const token = readToken(home);
  if (!token) {
    console.error("Night Shift isn't running (no install token yet: start the app once).");
    return EXIT.notRunning;
  }
  if (pos[0] === "pipeline" && pos[1] === "setup" && !flags.yes) {
    try {
      const look = await callPipe(currentPipe(home, dev), token, "pipeline.requirements", p.args, 120_000);
      if (!look.ok) {
        console.error(look.error.message);
        return EXIT.error;
      }
      const todo = (look.result as { items: RequirementRow[] }).items.filter((x) => x.kind === "label" && x.host === "github" && x.status === "missing" && x.repo);
      if (!todo.length) {
        console.log("Nothing to create.");
        return EXIT.ok;
      }
      console.error(`Night Shift will create these labels:\n${todo.map((x) => `  ${plain(x.name)} on ${plain(x.repo)}`).join("\n")}`);
      if (!(await askYes("Create them? [y/N] "))) {
        console.error("Nothing was created.");
        return EXIT.error;
      }
    } catch (e) {
      if (e instanceof NotRunning) {
        console.error(`${e.message} Start it with \`ns start\` or from the Start menu.`);
        return EXIT.notRunning;
      }
      console.error((e as Error).message);
      return EXIT.error;
    }
  }
  let r: CallResult;
  try {
    r = await callPipe(currentPipe(home, dev), token, p.cmd, p.args, 120_000);
  } catch (e) {
    if (e instanceof NotRunning) {
      console.error(`${e.message} Start it with \`ns start\` or from the Start menu.`);
      return EXIT.notRunning;
    }
    console.error((e as Error).message);
    return EXIT.error;
  }
  if (!r.ok) {
    console.error(plain(r.error.message));
    return r.error.code === "unauthorized" || r.error.code === "not_allowed" ? EXIT.notAllowed : EXIT.error;
  }
  try {
    console.log(json || !p.text ? JSON.stringify(r.result, null, 2) : p.text(plain(r.result)));
  } catch (e) {
    if (!(e instanceof Usage)) throw e;
    console.error(e.message);
    return EXIT.error;
  }
  return EXIT.ok;
}

/** Tab completion candidates, one per line. Ids come from the app when it's running (quietly). */
async function completeWords(args: string[]): Promise<number> {
  const cur = (args[0] ?? "").replace(/^cur=/, "");
  const ids = async (kind: string): Promise<string[]> => {
    const home = resolveHome(dev);
    const token = readToken(home);
    if (!token) return [];
    const cmd = kind === "work" ? "work.list" : `${kind}.list`;
    const r = await callPipe(currentPipe(home, dev), token, cmd, kind === "work" ? { active: true, limit: 200 } : {}, 1500);
    return r.ok && Array.isArray(r.result) ? (r.result as { id: string | number }[]).map((x) => String(x.id)) : [];
  };
  for (const w of await complete(HELP, args.slice(1), cur, ids)) console.log(w);
  return EXIT.ok;
}

/**
 * Starts the app. The installed `ns` (ns.cmd) sets NIGHT_SHIFT_EXE to the app's executable; a second
 * launch only brings the running window up (the app holds a single-instance lock).
 */
function launchApp(): number {
  const exe = process.env.NIGHT_SHIFT_EXE;
  if (!exe || !fs.existsSync(exe)) {
    console.error(dev ? "This is a development build: start it with `npm run app`." : "Can't find Night Shift's executable; start it from the Start menu.");
    return EXIT.error;
  }
  spawn(exe, [], { detached: true, stdio: "ignore", env: appEnv() }).unref();
  console.log("Starting Night Shift.");
  return EXIT.ok;
}

/** The environment for a launched app: ours, without the flag that would make Electron run as plain Node. */
function appEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/**
 * What starts the app headless: the installed exe (NIGHT_SHIFT_EXE, set by ns.cmd), or in a
 * development build the electron binary on the built `out/main/index.js`. null with a message: it can't.
 */
async function appCommand(): Promise<{ exe: string; args: string[]; env: NodeJS.ProcessEnv } | { error: string }> {
  if (dev) {
    // Only under tsx or plain Node does importing "electron" give the binary's path.
    const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
    const main = path.join(repo, "out", "main", "index.js");
    if (!fs.existsSync(main)) return { error: "This is a development build: run `npm run build` first." };
    try {
      const mod = (await import("electron")) as unknown as { default?: unknown };
      const exe = typeof mod.default === "string" ? mod.default : undefined;
      if (exe && fs.existsSync(exe)) return { exe, args: [repo, "--headless"], env: appEnv() };
    } catch {
      /* fall through */
    }
    return { error: "This is a development build: can't find the electron binary (run `npm install`)." };
  }
  const exe = process.env.NIGHT_SHIFT_EXE;
  if (!exe || !fs.existsSync(exe)) return { error: "Can't find Night Shift's executable; start it from the Start menu." };
  return { exe, args: ["--headless"], env: appEnv() };
}

/** The real world for `ns run`: the pipe, a spawned app, the clock and the terminal. */
function realDeps(): RunDeps {
  const home = resolveHome(dev);
  return {
    home,
    version: process.env.NIGHT_SHIFT_VERSION ?? "",
    token: () => readToken(home),
    call: async (cmd, args, timeoutMs) => {
      const token = readToken(home);
      if (!token) throw new NotRunning("Night Shift isn't running.");
      return plain(await callPipe(currentPipe(home, dev), token, cmd, args, timeoutMs ?? 15_000));
    },
    spawnApp: async () => {
      const c = await appCommand();
      if ("error" in c) return c.error;
      spawn(c.exe, c.args, { detached: true, stdio: "ignore", env: c.env }).unref();
      return null;
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    out: (s) => void process.stdout.write(s),
    err: (s) => void process.stderr.write(`${s}\n`),
    isTTY: !!process.stdout.isTTY && !!process.stdin.isTTY,
    columns: () => process.stdout.columns || 100,
    rows: () => process.stdout.rows || 30,
    stdin: process.stdin.isTTY ? (process.stdin as unknown as KeyInput) : null,
    signals: process as unknown as SignalSource,
    onResize: (f) => {
      process.stdout.on("resize", f);
      return () => void process.stdout.off("resize", f);
    },
  };
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error((e as Error).message);
    process.exit(EXIT.error);
  },
);
