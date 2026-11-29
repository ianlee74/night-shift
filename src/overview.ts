import type { AppSettings } from "./appSettings.js";
import { createGitHub, qLabel } from "./github.js";
import { labelsFor, queueQualifiers, readyQueue, triageQueue } from "./queue.js";
import { loadProject } from "./projects.js";

/**
 * Read-only snapshot for the Overview screen (milestone 1). Counts come from GitHub search, a few
 * queries per project, so a refresh costs no model tokens.
 */

export type JobKey = "triage" | "implementation" | "pull_requests";

export interface JobCard {
  job: JobKey;
  enabledForEveryone: boolean;
  pausedHere: boolean;
  cap: number | null;
  waiting: number;
  inProgress: number;
  waitingLabel: string;
  inProgressLabel: string;
}

export interface ProjectOverview {
  repo: string;
  name: string;
  enabledHere: boolean;
  configSource: string;
  error?: string;
  repos: { repo: string; short: string }[];
  jobs: JobCard[];
  needsYou: number;
}

export interface Overview {
  refreshedAt: string;
  login?: string;
  error?: string;
  projects: ProjectOverview[];
}

export async function buildOverview(settings: AppSettings): Promise<Overview> {
  const refreshedAt = new Date().toISOString();
  let gh;
  try {
    gh = await createGitHub();
  } catch (e) {
    return { refreshedAt, error: (e as Error).message, projects: [] };
  }
  const login = await gh.viewerLogin().catch(() => undefined);
  const projects: ProjectOverview[] = [];

  for (const entry of settings.projects) {
    const base = { repo: entry.repo, enabledHere: entry.enabled, repos: [], jobs: [], needsYou: 0 };
    let loaded;
    try {
      loaded = await loadProject(entry, gh);
    } catch (e) {
      projects.push({ ...base, name: entry.repo, configSource: "", error: (e as Error).message });
      continue;
    }
    if (!loaded.ok) {
      projects.push({ ...base, name: entry.repo, configSource: loaded.source, error: loaded.errors.join("; ") });
      continue;
    }
    const cfg = loaded.config;
    // Repos can name their labels and queues differently, so each count is one search per group
    // of repos that share the same qualifiers, summed.
    const count = async (qualifiers: (repo: string) => string | null) => {
      const groups = new Map<string, string[]>();
      for (const r of cfg.repos) {
        const q = qualifiers(r.repo);
        if (q !== null) groups.set(q, [...(groups.get(q) ?? []), r.repo]);
      }
      const counts = await Promise.all(
        [...groups].map(([q, repos]) => gh.searchCount(`${repos.map((r) => `repo:${r}`).join(" ")} is:open ${q}`)),
      );
      return counts.reduce((a, b) => a + b, 0);
    };
    const tq = (repo: string) => queueQualifiers(triageQueue(cfg, repo));
    const rq = (repo: string) => queueQualifiers(readyQueue(cfg, repo));
    try {
      const [triageWaiting, triaging, readyWaiting, readyAssigned, prsOpen, needsYou] = await Promise.all([
        count((r) => `is:issue ${tq(r)} no:assignee`),
        count((r) => `is:issue ${tq(r)} assignee:*`),
        count((r) => `is:issue ${rq(r)} no:assignee`),
        count((r) => `is:issue ${rq(r)} assignee:*`),
        login ? count(() => `is:pr author:${login}`) : Promise.resolve(0),
        count((r) => {
          const q = labelsFor(cfg, r).question;
          return q ? `is:issue ${qLabel(q)}` : null;
        }),
      ]);
      const paused = new Set(entry.paused);
      projects.push({
        ...base,
        name: cfg.name,
        configSource: loaded.source,
        repos: cfg.repos.map((r) => ({ repo: r.repo, short: r.short })),
        needsYou,
        jobs: [
          {
            job: "triage",
            enabledForEveryone: cfg.jobs.triage.enabled,
            pausedHere: paused.has("triage"),
            cap: cfg.jobs.triage.cap_per_instance,
            waiting: triageWaiting,
            inProgress: triaging,
            waitingLabel: "waiting for triage",
            inProgressLabel: "being triaged",
          },
          {
            job: "implementation",
            enabledForEveryone: cfg.jobs.implementation.enabled,
            pausedHere: paused.has("implementation"),
            cap: cfg.jobs.implementation.cap_per_instance,
            waiting: readyWaiting,
            inProgress: readyAssigned,
            waitingLabel: "ready, unassigned",
            inProgressLabel: "ready, assigned",
          },
          {
            job: "pull_requests",
            enabledForEveryone: cfg.jobs.pull_requests.enabled,
            pausedHere: paused.has("pull_requests"),
            cap: null,
            waiting: prsOpen,
            inProgress: 0,
            waitingLabel: "open PRs by you",
            inProgressLabel: "being merged or resolved",
          },
        ],
      });
    } catch (e) {
      projects.push({ ...base, name: cfg.name, configSource: loaded.source, error: (e as Error).message });
    }
  }
  return { refreshedAt, login, projects };
}
