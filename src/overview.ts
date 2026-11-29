import type { AppSettings } from "./appSettings.js";
import { createGitHub, qLabel } from "./github.js";
import { queueQualifiers, readyQueue, triageQueue } from "./queue.js";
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
    const L = cfg.labels;
    const tq = queueQualifiers(triageQueue(cfg));
    const rq = queueQualifiers(readyQueue(cfg));
    const repoQ = cfg.repos.map((r) => `repo:${r.repo}`).join(" ");
    const count = (q: string) => gh.searchCount(`${repoQ} is:open ${q}`);
    try {
      const [triageWaiting, triaging, readyWaiting, readyAssigned, prsOpen, needsYou] = await Promise.all([
        count(`is:issue ${tq} no:assignee`),
        count(`is:issue ${tq} assignee:*`),
        count(`is:issue ${rq} no:assignee`),
        count(`is:issue ${rq} assignee:*`),
        login ? count(`is:pr author:${login}`) : Promise.resolve(0),
        L.question ? count(`is:issue ${qLabel(L.question)}`) : Promise.resolve(0),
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
