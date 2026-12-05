import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { githubPipeline, type TemplateConfigs } from "../core/templates.js";
import { parseProjectConfig, type ProjectConfig } from "../github/project-config.js";
import { sharedCheckout } from "../github/worktrees.js";

/**
 * One-time import of Night Shift 1's settings. Each project in its settings.json becomes a GitHub
 * connector, the four GitHub workers and a pipeline, all with automation off, so nothing runs until
 * the owner turns it on. The project's `.nightshift/project.yaml` is read from the local checkout
 * (or its `config_override`); nothing is read from or written to GitHub.
 */

/** Night Shift 1's home: NIGHTSHIFT_HOME, else its per-user folder (legacy/src/paths.ts). */
export function nightShift1Home(): string {
  const override = process.env.NIGHTSHIFT_HOME;
  if (override) return override;
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "night-shift");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "night-shift");
  return path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "night-shift");
}

const ProjectEntry = z.object({
  repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  checkout: z.string().min(1),
  checkouts: z.record(z.string(), z.string().min(1)).default({}),
  enabled: z.boolean().default(true),
  automation: z.boolean().default(false),
  config_override: z.string().optional(),
  paused: z.array(z.string()).default([]),
});
const Settings = z.object({ projects: z.array(ProjectEntry).default([]) });

export const CONFIG_PATH = ".nightshift/project.yaml";

export interface ImportedProject {
  /** The pipeline id; the connector and workers are named after it. */
  id: string;
  repo: string;
  name: string;
  source: string;
  configs?: TemplateConfigs;
  errors?: string[];
  /** Night Shift 1 settings this import doesn't carry over. */
  notes: string[];
}

export interface ImportPlan {
  home: string;
  settings: string;
  found: boolean;
  projects: ImportedProject[];
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/g, "") || "project"
  );
}

/** Reads Night Shift 1's settings and project configs and plans what to make. Writes nothing. */
export function planNightShift1Import(home = nightShift1Home()): ImportPlan {
  const file = path.join(home, "settings.json");
  if (!fs.existsSync(file)) return { home, settings: file, found: false, projects: [] };
  const parsed = Settings.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
  if (!parsed.success) throw new Error(`${file} isn't a Night Shift 1 settings file: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  const used = new Set<string>();
  return {
    home,
    settings: file,
    found: true,
    projects: parsed.data.projects.map((entry) => {
      const source = entry.config_override ?? path.join(entry.checkout, CONFIG_PATH);
      let base = slug(entry.repo.slice(entry.repo.indexOf("/") + 1));
      const out: ImportedProject = { id: base, repo: entry.repo, name: entry.repo, source, notes: [] };
      if (!fs.existsSync(source)) return { ...out, errors: [`${source} doesn't exist`] };
      const p = parseProjectConfig(fs.readFileSync(source, "utf8"));
      if (!p.ok) return { ...out, errors: p.errors };
      const cfg = p.config;
      if (!cfg.repos.some((r) => r.repo.toLowerCase() === entry.repo.toLowerCase() && r.default)) {
        return { ...out, errors: [`the default repo in ${source} is not ${entry.repo}`] };
      }
      base = slug(cfg.name);
      let id = base;
      for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
      used.add(id);
      return { ...out, id, name: cfg.name, configs: configsFor(id, cfg, entry), notes: notesFor(cfg, entry) };
    }),
  };
}

function configsFor(id: string, cfg: ProjectConfig, entry: z.infer<typeof ProjectEntry>): TemplateConfigs {
  const jobs = cfg.jobs;
  const github = {
    repos: cfg.repos.map((r) => ({
      repo: r.repo,
      short: r.short,
      default: r.default,
      path: sharedCheckout(cfg, entry, r.repo),
      ...(r.labels ? { labels: r.labels } : {}),
      ...(r.queues?.triage || r.queues?.implementation ? { queues: { triage: r.queues.triage, ready: r.queues.implementation } } : {}),
    })),
    labels: cfg.labels,
    queues: { ...(jobs.triage.queue ? { triage: jobs.triage.queue } : {}), ...(jobs.implementation.queue ? { ready: jobs.implementation.queue } : {}) },
  };
  const rules = cfg.rules.trim();
  const made = githubPipeline(id, {
    name: cfg.name,
    github,
    triage: { instructions: rules, docsToRead: cfg.docs_to_read },
    builder: { instructions: rules, docsToRead: cfg.docs_to_read, neverEdit: cfg.never_edit },
    outlet: {},
    // Night Shift 1 merged a PR once GitHub allowed it. Automation starts off, so nothing merges
    // until the owner turns the pipeline on.
    monitor: { merge: jobs.pull_requests.enabled ? "auto" : "never" },
    intake: {
      triage: jobs.triage.enabled && !entry.paused.includes("triage"),
      ready: jobs.implementation.enabled && !entry.paused.includes("implementation"),
      maintenance: jobs.pull_requests.enabled && !entry.paused.includes("pull_requests"),
    },
    intervalSec: Math.round(Math.min(jobs.triage.interval_min, jobs.implementation.interval_min, jobs.pull_requests.interval_min) * 60),
  });
  // Night Shift 1's per-job caps become the workers' caps.
  for (const w of made.workers) {
    if (w.role === "triage") w.cap = jobs.triage.cap_per_instance;
    if (w.role === "builder") w.cap = jobs.implementation.cap_per_instance;
  }
  return made;
}

function notesFor(cfg: ProjectConfig, entry: z.infer<typeof ProjectEntry>): string[] {
  const n: string[] = [];
  const j = cfg.jobs;
  if (!entry.enabled) n.push("The project was disabled in Night Shift 1.");
  if (entry.automation) n.push("Automation was on in Night Shift 1; it starts off here.");
  if (j.implementation.approval === "always") n.push("implementation.approval=always (approve a proposal before building) has no equivalent yet; the PR outlet can ask before opening each PR.");
  if (j.triage.live_repro_skill) n.push(`triage.live_repro_skill (${j.triage.live_repro_skill}) isn't carried over; add it to the triage instructions if wanted.`);
  if (j.pull_requests.release) n.push("Release batches (pull_requests.release) aren't carried over.");
  if (cfg.release_notes) n.push("Release notes aren't carried over.");
  if (j.pull_requests.ticket_prs === "together") n.push("ticket_prs=together: each PR now merges on its own.");
  if (j.pull_requests.merge_order.length) n.push("pull_requests.merge_order isn't carried over.");
  if (cfg.plugins.length) n.push(`Plugins (${cfg.plugins.join(", ")}) aren't carried over.`);
  if (cfg.repos.some((r) => r.path_env.length)) n.push("path_env variables aren't set for runs.");
  return n;
}
