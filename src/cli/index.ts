#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cliIsDev, pipeName, resolveHome } from "../shared/home.js";
import { EXIT, type AppStatus, type CallResult } from "../shared/protocol.js";
import { callPipe, NotRunning, readToken } from "./client.js";
import { complete, POWERSHELL_SCRIPT } from "./complete.js";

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

  work list [--pipeline P] [--stage S] [--active]
  work show <id>
  work retry|cancel|start-now|undo-again <id>
  work transcript <id> [--full] [--session S]   The item's AI runs: steps, or every line
  needs list [--all]
  approve <id>...                Runs each approval's actions once
  reject <id> [--note "text"]
  answer <id> "text" | answer <id> --choice C
  verify list                    Work waiting for you to check it by hand
  verify approve <id> ["note"]   Checked and good: on to delivery
  verify changes <id> "notes"    Checked; the builder makes these changes
  verify preview|open|session <id> [--stop]   Preview, open the folder, continue the session
  verify chat <id> "message" [--stop]         Ask the build's session something (or stop its reply)
  guide [topic]                  The user guide (as Help shows it), or its sections about a topic
  limits                         What holds AI work: usage limits, sign-ins, budgets
  budgets                        Budgets and this period's spend
  budgets put <file.json>        Replaces the budgets (a JSON list)
  budgets item <dollars|off>     The cost ceiling for one work item

  pipeline|worker|connector|provider list
  pipeline|worker|connector|provider show <id>
  pipeline|worker|connector|provider put <file.json>
  pipeline|worker|connector|provider remove <id>
  pipeline automation on|off <id>
  pipeline check-now <id>
  pipeline times <id>                 (time and cost per stage)
  pipeline export <id> > p.yml        (no secret values)
  pipeline import <p.yml> [--dry-run] (automation off)
  worker enable|disable <id> [--automation on|off]
  retention [days]               How long transcripts of finished work are kept (0 = forever)
  worker prompt <id> [--history]      (its prompts: in the app or from a file, and saved versions)
  worker prompt-revert <id> <key> <version>
  connector test|tools <id>
  provider status [id]           Sign-in and usage-limit pauses
  provider test <id>             Sign-in, then one tiny question (uses a little quota)
  provider sign-in <id>          Opens the provider's own sign-in (Claude Code's login)
  provider clear-pause <id>      Lifts a usage-limit pause early
  notify list | notify channels  App-wide notices, and the connectors that can send them
  notify test <connector> [--tool send]
  notify set <file.json>         Replaces the app-wide notices (see \`ns notify list --json\`)
  secret set <scope> <id> <name>  Reads the value from stdin (never from the command line)
  secret list [scope] [id] | secret delete <scope> <id> <name>
  module list | module trust <name> [hash]
  import nightshift1 [--dry-run] [--home DIR]   One-time import of Night Shift 1's projects (automation off)

  completion powershell          Prints the tab completion script
  completion install|uninstall [--documents DIR]   Adds it to (or removes it from) your PowerShell
                                   profiles; the installer does this for you

  mcp-bridge                     Internal: the MCP server an AI run uses (needs a run's token)

  call <command> ['{"json":"args"}']   Any app command

Exit codes: 0 ok, 1 error, 2 not allowed, 3 Night Shift isn't running.`;

// Anything but the installed app (source via tsx, or a plain `out/` build) is a development build,
// which keeps its own home and pipe.
const dev = cliIsDev(import.meta.url);

function statusText(s: AppStatus): string {
  const storage = s.storage.driver === "none" ? `unavailable (${s.storage.error})` : `${s.storage.driver}, SQLite ${s.storage.sqlite}`;
  return [
    `Night Shift ${s.version} is running${s.paused ? " (paused: no new work starts)" : ""}`,
    `  home     ${s.home}`,
    `  engine   pid ${s.pid}, up ${s.uptimeSec}s, Node ${s.node}${s.electron ? `, Electron ${s.electron}` : ""}`,
    `  storage  ${storage}`,
  ].join("\n");
}

/** 90 → "1m 30s", 7200 → "2h". */
function dur(sec: number): string {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = Math.round(sec % 60);
  return [h && `${h}h`, m && `${m}m`, (!h && x) || (!h && !m) ? `${x}s` : ""].filter(Boolean).join(" ");
}
function table(rows: Record<string, unknown>[], cols: string[]): string {
  if (!rows.length) return "(none)";
  const cell = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)).replace(/\s+/g, " ").slice(0, 70);
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)));
  const line = (vals: string[]) => vals.map((v, i) => v.padEnd(w[i]!)).join("  ").trimEnd();
  return [line(cols), ...rows.map((r) => line(cols.map((c) => cell(r[c]))))].join("\n");
}

class Usage extends Error {}

/** Flags: --name value, or --flag alone (true). Positionals are everything else. */
function parse(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (k !== "json" && k !== "all" && k !== "active" && next !== undefined && !next.startsWith("--")) (flags[k] = next), i++;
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

const CONFIG = ["pipeline", "worker", "connector", "provider"];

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
      return { cmd: "needs.answer", args: { id: need(b, "id"), text: c, choice: str(flags.choice) }, text: () => "Answered." };
    case "guide":
      return { cmd: "help.guide", args: b ? { section: [b, c, ...rest].filter(Boolean).join(" ") } : {}, text: (r) => (r as { text: string }).text };
    case "limits":
      return { cmd: "limits.list", text: (r) => table(r, ["kind", "name", "state", "detail"]) };
    case "budgets":
    case "budget":
      if (b === "put") return { cmd: "budgets.set", args: { budgets: JSON.parse(fs.readFileSync(need(c, "file.json"), "utf8")) }, text: () => "Budgets saved." };
      if (b === "item") {
        const v = need(c, "dollars or off");
        return { cmd: "budgets.set", args: { itemUsd: v === "off" ? null : Number(v.replace(/^\$/, "")) }, text: () => (v === "off" ? "No per-item ceiling." : `Each item stops and asks you at $${v.replace(/^\$/, "")}.`) };
      }
      return {
        cmd: "budgets.list",
        text: (r) =>
          `${table(r.budgets.map((x: any) => ({ ...x, scope: x.target ? `${x.scope}:${x.target}` : x.scope, spent: `$${x.spent.toFixed(2)} of $${x.limitUsd}` })), ["id", "scope", "period", "spent", "state"])}\nPer item: ${r.item.usd ? `$${r.item.usd}` : "no ceiling"}`,
      };
    case "verify":
      switch (b) {
        case "list":
        case undefined:
          return { cmd: "verify.list", text: (r) => table(r, ["id", "pipeline", "title", "reason"]) };
        case "approve":
          return { cmd: "verify.approve", args: { id: need(c, "id"), note: rest[0] }, text: () => "Approved; it goes on to delivery." };
        case "changes":
          return { cmd: "verify.changes", args: { id: need(c, "id"), notes: need(rest[0], '"notes"') }, text: () => "Sent back to the builder with your notes." };
        case "preview":
          return { cmd: "verify.preview", args: { id: need(c, "id"), stop: !!flags.stop }, text: (r) => (r.stopped !== undefined ? (r.stopped ? "Stopped the preview." : "No preview was running.") : `Started the preview in ${r.cwd}.`) };
        case "open":
          return { cmd: "verify.open-folder", args: { id: need(c, "id") }, text: (r) => `Opened ${r.dir}.` };
        case "session":
          return { cmd: "verify.open-session", args: { id: need(c, "id") }, text: (r) => `Opened session ${r.session} in ${r.cwd}. Close that window when you're done.` };
        case "chat":
          if (flags.stop) return { cmd: "verify.chat-stop", args: { id: need(c, "id") }, text: (r) => (r.stopped ? "Stopped the reply." : "No reply was coming.") };
          return { cmd: "verify.chat", args: { id: need(c, "id"), text: need(rest[0], '"message"') }, text: () => `Sent. The reply goes on its timeline: ns work show ${c}` };
      }
      break;
    case "needs":
      if (b === "list" || !b) return { cmd: "needs.list", args: { all: !!flags.all }, text: (r) => table(r, ["id", "work_id", "status", "worker", "question"]) };
      break;
    case "work":
      switch (b) {
        case "list":
        case undefined:
          return {
            cmd: "work.list",
            args: { pipeline: str(flags.pipeline), stage: str(flags.stage), active: !!flags.active },
            text: (r) => table(r, ["id", "pipeline", "stage", "title", "reason"]),
          };
        case "show":
          return { cmd: "work.show", args: { id: need(c, "id") }, text: (r) => JSON.stringify(r, null, 2) };
        case "retry":
        case "cancel":
        case "start-now":
          return { cmd: `work.${b}`, args: { id: need(c, "id") }, text: () => "Done." };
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
      if (b === "trust") return { cmd: "module.trust", args: { name: need(c, "name"), hash: rest[0] }, text: (r) => (r?.loaded ? `Trusted and loaded ${r.name}.` : `Trusted ${c}. ${r?.error ?? ""}`) };
      break;
    case "notify":
      if (b === "list" || !b)
        return {
          cmd: "notifications.list",
          text: (r) => (r.length ? table(r.map((x: any) => ({ ...x, on: x.on.join(","), pipelines: x.pipelines.join(",") || "all" })), ["id", "on", "connector", "tool", "pipelines", "enabled"]) : "No app-wide notices. Add them in Settings → Notifications, or with `ns notify set <file.json>`."),
        };
      if (b === "channels") return { cmd: "notifications.channels", text: (r) => (r.length ? table(r, ["id", "name", "type"]) : "No connector can carry notices yet. Add a Discord, Email, Slack or Webhook connector.") };
      if (b === "test") return { cmd: "notifications.test", args: { connector: need(c, "connector"), tool: typeof flags.tool === "string" ? flags.tool : undefined }, text: () => "Sent a test notice." };
      if (b === "set") return { cmd: "notifications.set", args: { rules: JSON.parse(fs.readFileSync(need(c, "file"), "utf8")) }, text: (r) => `Saved ${r.length} notice${r.length === 1 ? "" : "s"}.` };
      break;
    case "import":
      if (b === "nightshift1")
        return {
          cmd: "import.nightshift1",
          args: { dryRun: !!flags["dry-run"], home: str(flags.home) },
          text: (r: { dryRun: boolean; settings: string; projects: { id: string; repo: string; status: string; errors?: string[]; notes: string[] }[] }) =>
            [
              `${r.dryRun ? "Dry run: nothing was saved. " : ""}From ${r.settings}:`,
              ...r.projects.map((p) =>
                [`  ${p.repo} -> pipeline ${p.id}: ${p.status}`, ...(p.errors ?? []).map((e) => `    error: ${e}`), ...p.notes.map((n) => `    note: ${n}`)].join("\n"),
              ),
              r.projects.length ? "Everything imported starts with automation off." : "  (no projects)",
            ].join("\n"),
        };
      break;
  }
  if (a && CONFIG.includes(a)) {
    switch (b) {
      case "list":
      case undefined:
        return { cmd: `${a}.list`, text: (r) => table(r, ["id", "name", ...(a === "worker" ? ["role", "module", "enabled", "automation"] : a === "pipeline" ? ["automation", "triage"] : ["type"])]) };
      case "show":
        return { cmd: `${a}.show`, args: { id: need(c, "id") }, text: (r) => JSON.stringify(r, null, 2) };
      case "put":
        return { cmd: `${a}.put`, args: { config: JSON.parse(fs.readFileSync(need(c, "file"), "utf8")) }, text: (r) => `Saved ${a} ${r.id}.` };
      case "remove":
        return { cmd: `${a}.remove`, args: { id: need(c, "id") }, text: (r) => (r.removed ? "Removed." : "Nothing to remove.") };
    }
    if (a === "pipeline" && b === "automation") return { cmd: "pipeline.automation", args: { on: onOff(c), id: need(rest[0], "id") }, text: (r) => `Automation ${r.automation ? "on" : "off"} for ${r.id}.` };
    if (a === "pipeline" && b === "export") return { cmd: "pipeline.export", args: { id: need(c, "id") }, text: (r) => r.yaml };
    if (a === "pipeline" && b === "import")
      return {
        cmd: "pipeline.import",
        args: { yaml: fs.readFileSync(need(c, "file"), "utf8"), dryRun: !!flags["dry-run"] },
        text: (r) =>
          [
            `${r.dryRun ? "Would import" : "Imported"} ${r.pipelines.length} pipeline(s), ${r.workers.length} worker(s), ${r.connectors.length} connector(s), automation off.`,
            ...r.secrets.map((x: any) => `  set secret: ns secret set ${x.scope} ${x.id} ${x.name}`),
            ...(r.droppedPromptFiles ?? []).map((x: any) => `  ${x.worker}'s ${x.key} prompt was read from ${x.path} there; it uses its in-app prompt here. Point it at a file again if you want one.`),
          ].join("\n"),
      };
    if (a === "pipeline" && b === "times")
      return {
        cmd: "pipeline.times",
        args: { id: need(c, "id") },
        text: (r: { stage: string; setting: number | "auto" | null; expectedSec: number; n: number; medianSec?: number; p90Sec?: number; medianUsd?: number; p90Usd?: number }[]) =>
          table(
            r.map((x) => ({
              stage: x.stage,
              expected: `${x.expectedSec ? dur(x.expectedSec) : "none"}${x.setting === "auto" ? " (auto)" : x.setting === null ? " (default)" : ""}`,
              runs: x.n,
              median: x.n ? dur(x.medianSec!) : "",
              p90: x.n ? dur(x.p90Sec!) : "",
              cost: x.medianUsd !== undefined ? `$${x.medianUsd.toFixed(2)} / $${x.p90Usd!.toFixed(2)}` : "",
            })),
            ["stage", "expected", "runs", "median", "p90", "cost"],
          ),
      };
    if (a === "pipeline" && b === "check-now") return { cmd: "pipeline.check-now", args: { id: need(c, "id") }, text: (r) => `${r.new} new item(s).` };
    if (a === "worker" && (b === "enable" || b === "disable"))
      return {
        cmd: `worker.${b}`,
        args: { id: need(c, "id"), automation: flags.automation === undefined ? undefined : onOff(str(flags.automation)) },
        text: (r) => `${r.id}: ${r.enabled ? "on" : "off"}${r.automation !== undefined ? `, automation ${r.automation ? "on" : "off"}` : ""}.`,
      };
    if (a === "retention")
      return b === undefined
        ? { cmd: "retention.get", args: {}, text: (r) => `Transcripts of finished work are ${r.transcriptDays ? `kept ${r.transcriptDays} days` : "kept forever"}; they use ${(r.disk.bytes / 1048576).toFixed(1)} MB for ${r.disk.items} item(s).` }
        : { cmd: "retention.set", args: { transcriptDays: Number(b) }, text: (r) => `Saved.${r.pruned.removed ? ` Removed ${r.pruned.removed} item(s)' transcripts.` : ""}` };
    if (a === "worker" && b === "prompt")
      return {
        cmd: "worker.prompts",
        args: { id: need(c, "id") },
        text: (r: { key: string; file: string | null; text: string | null; current: number | null; versions: { version: number; hash: string; source: string; at: number }[] }[]) =>
          r.length
            ? r
                .map((p) =>
                  [
                    `${p.key}: ${p.file ? `from ${p.file}` : "in the app"}${p.current ? ` (v${p.current})` : ""}`,
                    ...(flags.history
                      ? p.versions.map((v) => `  v${v.version}  ${new Date(v.at).toLocaleString()}  ${v.hash}  ${v.source === "app" ? "app" : v.source.slice(5)}`)
                      : p.text && !p.file
                        ? p.text.split("\n").map((l) => `  ${l}`)
                        : []),
                  ].join("\n"),
                )
                .join("\n\n")
            : "This worker has no prompts.",
      };
    if (a === "worker" && b === "prompt-revert")
      return {
        cmd: "worker.prompt-revert",
        args: { id: need(c, "id"), key: need(rest[0], "key"), version: Number(need(rest[1], "version")) },
        text: (r) => `${r.id}: ${r.key} is back in the app as v${r.version}.`,
      };
    if (a === "connector" && b === "test") return { cmd: "connector.test", args: { id: need(c, "id") }, text: (r) => JSON.stringify(r, null, 2) };
    if (a === "provider" && b === "status")
      return {
        cmd: "provider.status",
        args: { name: c },
        text: (r: Record<string, { ok: boolean; detail?: string; pausedUntil?: string }>) =>
          Object.entries(r).map(([id, st]) => `${id}: ${st.ok ? "ok" : "problem"}${st.detail ? ` (${st.detail})` : ""}${st.pausedUntil ? `, paused until ${new Date(st.pausedUntil).toLocaleString()}` : ""}`).join("\n") || "No providers.",
      };
    if (a === "provider" && b === "test")
      return { cmd: "provider.test", args: { name: need(c, "id") }, text: (r) => (r.answer ? `OK: ${r.status.detail ?? "signed in"}; it answered ${JSON.stringify(r.answer)}.` : `Not ready: ${r.status?.detail ?? "unknown"}`) };
    if (a === "provider" && b === "sign-in") return { cmd: "provider.sign-in", args: { name: need(c, "id") }, text: (r) => (r.ok ? `Signed in${r.detail ? ` (${r.detail})` : ""}; waiting work goes on.` : `Still not signed in: ${r.detail ?? "unknown"}`) };
    if (a === "provider" && b === "clear-pause") return { cmd: "provider.clear-pause", args: { name: need(c, "id") }, text: () => "Pause lifted." };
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
  let r: CallResult;
  try {
    r = await callPipe(pipeName(home, dev), token, p.cmd, p.args, 120_000);
  } catch (e) {
    if (e instanceof NotRunning) {
      console.error(`${e.message} Start it with \`ns start\` or from the Start menu.`);
      return EXIT.notRunning;
    }
    console.error((e as Error).message);
    return EXIT.error;
  }
  if (!r.ok) {
    console.error(r.error.message);
    return r.error.code === "unauthorized" || r.error.code === "not_allowed" ? EXIT.notAllowed : EXIT.error;
  }
  console.log(json || !p.text ? JSON.stringify(r.result, null, 2) : p.text(r.result));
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
    const r = await callPipe(pipeName(home, dev), token, cmd, kind === "work" ? { active: true, limit: 200 } : {}, 1500);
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
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  spawn(exe, [], { detached: true, stdio: "ignore", env }).unref();
  console.log("Starting Night Shift.");
  return EXIT.ok;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error((e as Error).message);
    process.exit(EXIT.error);
  },
);
