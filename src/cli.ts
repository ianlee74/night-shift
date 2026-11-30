#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline/promises";
import { adoptedBody, DEFAULT_BRANCH_PATTERN, findAdoptable } from "./adopt.js";
import { trustedMarkers } from "./coordinator.js";
import { instanceName, loadAppSettings, saveAppSettings } from "./appSettings.js";
import { createGitHub } from "./github.js";
import { loadProject } from "./projects.js";
import { readDaemonInfo, runDaemon } from "./daemon.js";
import { doctor, formatChecks } from "./doctor.js";
import type { Overview } from "./overview.js";
import { ensureAppHome, paths } from "./paths.js";

const HELP = `Night Shift

Usage: ns <command>

  start                 Start the daemon in the background
  daemon                Run the daemon in this terminal
  stop                  Stop the daemon
  status                Show jobs and active runs
  open [--print]        Open the UI in the default browser (--print: print the address with
                        this machine's install token instead)
  doctor                Check tools, sign-ins, projects, labels and plugins (read-only)
  add-project --repo <owner/name> --checkout <path> [--config <local project.yaml>]
                        Add a project on this machine (read-only until automation is on)
  automation <owner/name> on|off
                        Let the project's jobs run on this machine (writes to GitHub, starts runs)
  adopt <owner/name> [--branch-pattern <regex>] [--list]
                        List in-flight work from before Night Shift and adopt what you confirm
`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function token(): string {
  return fs.readFileSync(paths.token(), "utf8").trim();
}

async function api<T>(route: string, method = "GET"): Promise<T> {
  const info = readDaemonInfo();
  if (!info) throw new Error("The daemon isn't running. Start it with `ns start`.");
  const res = await fetch(`http://127.0.0.1:${info.port}${route}`, {
    method,
    headers: { authorization: `Bearer ${token()}` },
  });
  if (!res.ok) throw new Error(`daemon answered ${res.status}`);
  return (await res.json()) as T;
}

/** Hands the address to the OS's default browser, with an argument array and no shell. */
function openInBrowser(url: string): Promise<void> {
  const [file, argv] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  return new Promise((resolve, reject) => {
    const child = execFile(file, argv, { windowsHide: true }, () => {});
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

async function isUp(): Promise<boolean> {
  try {
    await api("/api/health");
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case "daemon":
      await runDaemon();
      return;

    case "start": {
      if (await isUp()) {
        console.log("Already running.");
        return;
      }
      ensureAppHome();
      const log = fs.openSync(paths.log(), "a");
      const self = fileURLToPath(import.meta.url);
      const child = spawn(process.execPath, [...process.execArgv, self, "daemon"], {
        detached: true,
        stdio: ["ignore", log, log],
        windowsHide: true,
      });
      child.unref();
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 250));
        if (await isUp()) {
          console.log(`Started. Run \`ns open\` to open the UI. Log: ${paths.log()}`);
          return;
        }
      }
      console.error(`The daemon didn't come up. See ${paths.log()}`);
      process.exitCode = 1;
      return;
    }

    case "stop":
      if (!(await isUp())) {
        console.log("Not running.");
        return;
      }
      await api("/api/shutdown", "POST");
      console.log("Stopped.");
      return;

    case "open": {
      const info = readDaemonInfo();
      if (!info) throw new Error("The daemon isn't running. Start it with `ns start`.");
      // The token goes in the fragment, which browsers never send to the server or in a Referer.
      const url = `http://127.0.0.1:${info.port}/#token=${token()}`;
      if (args.includes("--print")) {
        console.log(url);
        return;
      }
      try {
        await openInBrowser(url);
        console.log(`Opened http://127.0.0.1:${info.port}/ in your default browser.`);
      } catch {
        console.log(`Couldn't start a browser. Open this address:
${url}`);
      }
      return;
    }

    case "status": {
      const s = await api<{
        instance: string;
        overview: Overview | null;
        activeRuns: { id: string; job: string; ticket: string | null; pr: string | null; status: string }[];
      }>("/api/overview");
      console.log(`Instance ${s.instance}`);
      const o = s.overview;
      if (!o) console.log("Overview is still loading.");
      else if (o.error) console.log(`GitHub: ${o.error}`);
      for (const p of o?.projects ?? []) {
        console.log(`\n${p.name} (${p.repo})${p.enabledHere ? "" : " [off on this machine]"}`);
        if (p.error) {
          console.log(`  ${p.error}`);
          continue;
        }
        for (const j of p.jobs) {
          const state = !j.enabledForEveryone ? "off for everyone" : j.pausedHere ? "paused here" : "on";
          console.log(
            `  ${j.job.padEnd(15)} ${state.padEnd(17)} ${String(j.waiting).padStart(3)} ${j.waitingLabel}, ${j.inProgress} ${j.inProgressLabel}`,
          );
        }
        console.log(`  needs you       ${p.needsYou}`);
      }
      console.log(`\nActive runs: ${s.activeRuns.length}`);
      for (const r of s.activeRuns) console.log(`  ${r.id}  ${r.job}  ${r.ticket ?? r.pr ?? ""}  ${r.status}`);
      return;
    }

    case "doctor": {
      const checks = await doctor();
      console.log(formatChecks(checks));
      if (checks.some((c) => c.level === "fail")) process.exitCode = 1;
      return;
    }

    case "add-project": {
      const repo = flag(args, "repo");
      const checkout = flag(args, "checkout");
      const config = flag(args, "config");
      if (!repo || !checkout) throw new Error("add-project needs --repo and --checkout");
      const s = loadAppSettings();
      const entry = {
        repo,
        checkout: path.resolve(checkout),
        enabled: true,
        automation: false,
        paused: [],
        checkouts: {},
        ...(config ? { config_override: path.resolve(config) } : {}),
      };
      s.projects = [...s.projects.filter((p) => p.repo.toLowerCase() !== repo.toLowerCase()), entry];
      saveAppSettings(s);
      console.log(`Added ${repo} (read-only). Run \`ns doctor\`, then \`ns automation ${repo} on\` to let it work.`);
      return;
    }

    case "automation": {
      const repo = args[0];
      const on = args[1];
      if (!repo || (on !== "on" && on !== "off")) throw new Error("usage: ns automation <owner/name> on|off");
      const s = loadAppSettings();
      const p = s.projects.find((x) => x.repo.toLowerCase() === repo.toLowerCase());
      if (!p) throw new Error(`${repo} is not a project here`);
      p.automation = on === "on";
      saveAppSettings(s);
      console.log(`Automation ${on} for ${repo} on this machine.`);
      return;
    }

    case "adopt": {
      const repo = args[0];
      if (!repo || repo.startsWith("--")) throw new Error("usage: ns adopt <owner/name> [--branch-pattern <regex>] [--list]");
      const s = loadAppSettings();
      const entry = s.projects.find((x) => x.repo.toLowerCase() === repo.toLowerCase());
      if (!entry) throw new Error(`${repo} is not a project here`);
      const gh = await createGitHub();
      const login = await gh.viewerLogin();
      const lp = await loadProject(entry, gh);
      if (!lp.ok) throw new Error(`The project settings don't load: ${lp.errors.join("; ")}`);
      const cfg = lp.config;
      const bp = flag(args, "branch-pattern");
      const items = await findAdoptable(gh, cfg, login, bp ? new RegExp(bp) : DEFAULT_BRANCH_PATTERN);
      if (!items.length) {
        console.log("Nothing to adopt.");
        return;
      }
      const short = (ref: string) => {
        const [r, n] = ref.split("#");
        return `${cfg.repos.find((x) => x.repo.toLowerCase() === r!.toLowerCase())?.short ?? r}#${n}`;
      };
      if (args.includes("--list")) {
        for (const it of items) {
          if (it.kind === "pr") console.log(`PR     ${short(`${it.pr.repo}#${it.pr.number}`)}  ${it.pr.headRefName}  closes ${it.ticket ? short(it.ticket) : "?"}  ${it.pr.title}`);
          else console.log(`Ticket ${short(`${it.issue.repo}#${it.issue.number}`)}  assigned to you, no claim  ${it.issue.title}`);
        }
        return;
      }
      const instance = instanceName(s, login);
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try {
        let n = 0;
        for (const it of items) {
          if (it.kind === "pr") {
            const ref = short(`${it.pr.repo}#${it.pr.number}`);
            console.log(`
PR ${ref}: ${it.pr.title}
  branch ${it.pr.headRefName}, ${it.pr.url}`);
            let ticket = it.ticket;
            if (!ticket) {
              const t = (await rl.question("  Which ticket does it close? (owner/name#N, blank to skip) ")).trim();
              if (!/^[\w.-]+\/[\w.-]+#\d+$/.test(t)) continue;
              ticket = t;
            }
            const yes = (await rl.question(`  Adopt it for ${short(ticket)}? Adds a run marker to its description. [y/N] `)).trim().toLowerCase();
            if (yes !== "y") continue;
            const pf = (await rl.question("  Player-facing (gets a release note)? [y/N] ")).trim().toLowerCase() === "y";
            const runId = `adopt-${Date.now().toString(36)}`;
            await gh.updatePRBody(it.pr.repo, it.pr.number, adoptedBody(it.pr.body, { runId, ticket, instance, playerFacing: pf }));
            console.log(`  Adopted ${ref}.`);
            n++;
          } else {
            const ref = short(`${it.issue.repo}#${it.issue.number}`);
            console.log(`
Ticket ${ref}: ${it.issue.title}
  assigned to you with no claim and no open PR, ${it.issue.url}`);
            const handoff = (await trustedMarkers(gh, it.issue.repo, it.issue.number)).filter((m) => m.marker.kind === "handoff").at(-1);
            if (handoff) console.log(`  The old session handed off on branch ${handoff.marker.fields.branch}; the implementation job continues that branch.`);
            const yes = (await rl.question("  Unassign it so the implementation job picks it up? Say no if an old session is still on it. [y/N] ")).trim().toLowerCase();
            if (yes !== "y") continue;
            await gh.removeAssignees(it.issue.repo, it.issue.number, [login]);
            console.log(`  ${ref} is back in the queue.`);
            n++;
          }
        }
        console.log(`
Adopted ${n} of ${items.length}.`);
      } finally {
        rl.close();
      }
      return;
    }

    default:
      console.log(HELP);
      if (cmd && cmd !== "help" && cmd !== "--help") process.exitCode = 1;
  }
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
