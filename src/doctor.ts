import fs from "node:fs";
import path from "node:path";
import { loadAppSettings } from "./appSettings.js";
import { run, runClaude } from "./exec.js";
import { createGitHub, type GitHub } from "./github.js";
import { loadProject } from "./projects.js";
import { labelsFor } from "./queue.js";
import { bundledPluginDirs, shadowedPlugins } from "./runner.js";
import { sharedCheckout } from "./worktrees.js";

/**
 * `ns doctor`: read-only checks. It reports what is missing and never fixes anything
 * (no labels created, no files written).
 */

function loadAppSettingsSafe() {
  try {
    return loadAppSettings();
  } catch {
    return null;
  }
}

export type Level = "ok" | "warn" | "fail";
export interface Check {
  group: string;
  name: string;
  level: Level;
  detail: string;
}

export async function doctor(): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (group: string, name: string, level: Level, detail: string) =>
    checks.push({ group, name, level, detail });

  const major = Number(process.versions.node.split(".")[0]);
  add("Tools", "Node.js", major >= 22 ? "ok" : "fail", `v${process.versions.node}${major >= 22 ? "" : " (needs 22 or later)"}`);

  const git = await run("git", ["--version"]);
  add("Tools", "git", git.code === 0 ? "ok" : "fail", git.code === 0 ? git.stdout.trim() : "not found on PATH");

  const ghv = await run("gh", ["--version"]);
  add("Tools", "gh", ghv.code === 0 ? "ok" : "fail", ghv.code === 0 ? (ghv.stdout.split("\n")[0] ?? "") : "not found on PATH");

  let gh: GitHub | undefined;
  if (ghv.code === 0) {
    try {
      gh = await createGitHub();
      const login = await gh.viewerLogin();
      add("Sign-ins", "GitHub", "ok", `signed in as ${login}`);
      const rl = await gh.rateLimit();
      add("Sign-ins", "GitHub rate limit", rl.remaining > 500 ? "ok" : "warn", `${rl.remaining}/${rl.limit} left`);
    } catch (e) {
      add("Sign-ins", "GitHub", "fail", (e as Error).message);
      gh = undefined;
    }
  }

  const cv = await runClaude(["--version"]);
  add("Tools", "claude", cv.code === 0 ? "ok" : "fail", cv.code === 0 ? cv.stdout.trim() : "not found on PATH");

  let installedPlugins = new Set<string>();
  let installedList: { id: string; enabled: boolean; scope?: string }[] = [];
  if (cv.code === 0) {
    const auth = await runClaude(["auth", "status", "--json"]);
    try {
      // Read only the fields needed; the output also has the account email, which is never shown.
      const j = JSON.parse(auth.stdout) as { loggedIn?: boolean; authMethod?: string; subscriptionType?: string };
      if (j.loggedIn) {
        const kind = j.authMethod === "claude.ai" ? `subscription (${j.subscriptionType ?? "unknown plan"})` : (j.authMethod ?? "unknown");
        add("Sign-ins", "Claude", "ok", `signed in: ${kind}`);
      } else {
        add("Sign-ins", "Claude", "fail", "not signed in. Run `claude` and sign in.");
      }
    } catch {
      add("Sign-ins", "Claude", "fail", "could not read `claude auth status`");
    }
    if (loadAppSettingsSafe()?.provider.auth === "api_key") {
      // Only whether it is set; the key itself is never read out or shown.
      const set = !!process.env.ANTHROPIC_API_KEY;
      add("Sign-ins", "API key", set ? "ok" : "fail", set ? "ANTHROPIC_API_KEY is set; runs bill to that key" : "API-key sign-in is on but ANTHROPIC_API_KEY is not set in this environment");
    }
    const pl = await runClaude(["plugin", "list", "--json"]);
    try {
      const list = JSON.parse(pl.stdout) as { id: string; enabled: boolean; scope?: string }[];
      installedPlugins = new Set(list.filter((p) => p.enabled).map((p) => p.id.split("@")[0]!));
      installedList = list;
    } catch {
      add("Plugins", "plugin list", "warn", "could not read `claude plugin list`");
    }
    // Runs load the app's own copies of these with --plugin-dir; nothing needs installing.
    const dirs = bundledPluginDirs();
    for (const name of ["github-automation", "sdlc"]) {
      const dir = dirs.find((d) => path.basename(d) === name);
      add("Plugins", name, dir ? "ok" : "fail", dir ? `bundled: ${dir}` : "the app's copy was not found next to it");
    }
    const shadowed = shadowedPlugins(installedList, dirs);
    if (shadowed.length) add("Plugins", "installed copies", "ok", `${shadowed.join(", ")} turned off in runs (bundled copy used instead)`);
  }

  let settings;
  try {
    settings = loadAppSettings();
  } catch (e) {
    add("App", "settings", "fail", (e as Error).message);
    return checks;
  }
  if (settings.projects.length === 0) {
    add("App", "projects", "warn", "no projects yet. Run `ns add-project`.");
  }

  for (const entry of settings.projects) {
    const group = `Project ${entry.repo}`;
    const co = entry.checkout;
    if (!fs.existsSync(path.join(co, ".git"))) {
      add(group, "checkout", "fail", `${co} is not a git checkout`);
    } else {
      const remote = await run("git", ["-C", co, "remote", "get-url", "origin"]);
      const matches = remote.stdout.toLowerCase().includes(entry.repo.toLowerCase());
      add(group, "checkout", matches ? "ok" : "fail", matches ? co : `${co} origin is not ${entry.repo}`);
    }
    if (!gh) continue;
    let project;
    try {
      project = await loadProject(entry, gh);
    } catch (e) {
      add(group, "config", "fail", (e as Error).message);
      continue;
    }
    if (!project.ok) {
      add(group, "config", "fail", `${project.source}: ${project.errors.join("; ")}`);
      continue;
    }
    add(group, "config", entry.config_override ? "warn" : "ok", entry.config_override ? `using local override ${project.source}` : project.source);
    const cfg = project.config;
    for (const r of cfg.repos) {
      const wanted = Object.values(labelsFor(cfg, r.repo)).filter((l): l is string => !!l);
      const shared = sharedCheckout(cfg, entry, r.repo);
      if (path.resolve(shared) !== path.resolve(entry.checkout)) {
        if (!fs.existsSync(path.join(shared, ".git"))) {
          add(group, `${r.short}: checkout`, "warn", `no checkout at ${shared}. Clone ${r.repo} there, or set its path under checkouts in App settings.`);
        } else {
          const remote = await run("git", ["-C", shared, "remote", "get-url", "origin"]);
          const ok = remote.stdout.toLowerCase().includes(r.repo.toLowerCase());
          add(group, `${r.short}: checkout`, ok ? "ok" : "fail", ok ? shared : `${shared} origin is not ${r.repo}`);
        }
      }
      try {
        const info = await gh.repo(r.repo);
        const perm = info.permissions;
        add(group, `${r.short}: access`, perm?.push ? "ok" : "fail", perm?.push ? `write${perm.admin ? " + admin" : ""}` : "no write access");
        const have = new Set((await gh.labelNames(r.repo)).map((l) => l.toLowerCase()));
        const missing = wanted.filter((l) => !have.has(l.toLowerCase()));
        add(group, `${r.short}: labels`, missing.length ? "warn" : "ok", missing.length ? `missing: ${missing.join(", ")} (set it to null in project.yaml if the project doesn't use it)` : "all present");
      } catch (e) {
        add(group, `${r.short}: access`, "fail", (e as Error).message);
      }
    }
    for (const p of cfg.plugins) {
      add(group, `plugin ${p}`, installedPlugins.has(p) ? "ok" : "fail", installedPlugins.has(p) ? "installed" : "not installed");
    }
  }
  return checks;
}

export function formatChecks(checks: Check[]): string {
  const mark: Record<Level, string> = { ok: "ok  ", warn: "warn", fail: "FAIL" };
  const lines: string[] = [];
  let group = "";
  const order = [...new Set(checks.map((c) => c.group))];
  const sorted = [...checks].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  for (const c of sorted) {
    if (c.group !== group) {
      group = c.group;
      lines.push("", group);
    }
    lines.push(`  ${mark[c.level]}  ${c.name.padEnd(22)} ${c.detail}`);
  }
  const fails = checks.filter((c) => c.level === "fail").length;
  const warns = checks.filter((c) => c.level === "warn").length;
  lines.push("", `${fails} failed, ${warns} warnings`);
  return lines.join("\n").trimStart();
}
