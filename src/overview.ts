import type { AppSettings } from "./appSettings.js";
import { createGitHub, qLabel } from "./github.js";
import { linkedTickets } from "./jobs/implementation.js";
import { labelsFor, listQueue, queueQualifiers, readyQueue, triageQueue, type Queue } from "./queue.js";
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

/** A ticket in a job's queue, as GitHub last showed it. */
export interface QueueItem {
  ref: string;
  short: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  created_at: string;
  assignees: string[];
  /** Carries the repo's question label. */
  question: boolean;
  /** Implementation only: an open PR already closes or names it. */
  hasPr: boolean;
}

export type QueueJob = "triage" | "implementation";

export interface ProjectOverview {
  repo: string;
  name: string;
  enabledHere: boolean;
  automationHere: boolean;
  /** Each job's queue in GitHub order (oldest first); the API applies the owner's order. */
  queues: Record<QueueJob, QueueItem[]>;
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
    const base = { repo: entry.repo, enabledHere: entry.enabled, automationHere: entry.automation, queues: { triage: [], implementation: [] }, repos: [], jobs: [], needsYou: 0 };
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
      // The queues themselves: one listing per repo and job, plus open PRs to spot linked tickets.
      const prs = (await Promise.all(cfg.repos.map((r) => gh.listOpenPRs(r.repo)))).flat();
      const linked = linkedTickets(prs);
      const list = async (queueOf: (repo: string) => Queue): Promise<QueueItem[]> => {
        const lists = await Promise.all(cfg.repos.map((r) => listQueue(gh, r.repo, queueOf(r.repo))));
        return lists
          .flat()
          .sort((a, b) => a.created_at.localeCompare(b.created_at))
          .map((i) => {
            const ref = `${i.repo}#${i.number}`;
            const q = labelsFor(cfg, i.repo).question;
            const short = cfg.repos.find((r) => r.repo.toLowerCase() === i.repo.toLowerCase())?.short ?? i.repo;
            return {
              ref,
              short: `${short}#${i.number}`,
              repo: i.repo,
              number: i.number,
              title: i.title,
              url: i.url,
              created_at: i.created_at,
              assignees: i.assignees,
              question: !!q && i.labels.includes(q),
              hasPr: linked.has(ref.toLowerCase()),
            };
          });
      };
      const queues = {
        triage: cfg.jobs.triage.enabled ? await list((r) => triageQueue(cfg, r)) : [],
        implementation: cfg.jobs.implementation.enabled ? await list((r) => readyQueue(cfg, r)) : [],
      };
      const paused = new Set(entry.paused);
      projects.push({
        ...base,
        name: cfg.name,
        configSource: loaded.source,
        queues,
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
