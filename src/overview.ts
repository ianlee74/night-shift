import type { AppSettings } from "./appSettings.js";
import { RateLimitedError, type GitHub } from "./github.js";
import { linkedTickets } from "./jobs/implementation.js";
import { labelsFor, listQueue, readyQueue, triageQueue, type Queue } from "./queue.js";
import { loadProject } from "./projects.js";

/**
 * Read-only snapshot for the Overview screen. Counts are worked out from the queue, PR and
 * question listings (no GitHub search), so a refresh costs no model tokens and little rate limit.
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
  /** Set when the last refresh hit GitHub's rate limit; the rest is the last good snapshot. */
  rateLimitedUntil?: string;
  login?: string;
  error?: string;
  projects: ProjectOverview[];
}

export async function buildOverview(settings: AppSettings, gh: GitHub | null, login?: string): Promise<Overview> {
  const refreshedAt = new Date().toISOString();
  if (!gh) return { refreshedAt, error: "GitHub CLI is not signed in. Run `gh auth login`, then restart.", projects: [] };
  const projects: ProjectOverview[] = [];

  for (const entry of settings.projects) {
    const base = { repo: entry.repo, enabledHere: entry.enabled, automationHere: entry.automation, queues: { triage: [], implementation: [] }, repos: [], jobs: [], needsYou: 0 };
    let loaded;
    try {
      loaded = await loadProject(entry, gh);
    } catch (e) {
      if (e instanceof RateLimitedError) throw e;
      projects.push({ ...base, name: entry.repo, configSource: "", error: (e as Error).message });
      continue;
    }
    if (!loaded.ok) {
      projects.push({ ...base, name: entry.repo, configSource: loaded.source, error: loaded.errors.join("; ") });
      continue;
    }
    const cfg = loaded.config;
    try {
      // Everything comes from listings (label queues are plain REST reads, which GitHub answers
      // with a free 304 when nothing changed); counts are worked out from them, not searched.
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
      const triageList = await list((r) => triageQueue(cfg, r));
      const readyList = await list((r) => readyQueue(cfg, r));
      const questions = await Promise.all(
        cfg.repos.map((r) => {
          const q = labelsFor(cfg, r.repo).question;
          return q ? gh.listIssues(r.repo, { label: q }) : Promise.resolve([]);
        }),
      );
      const needsYou = questions.flat().length;
      const unassigned = (l: QueueItem[]) => l.filter((i) => !i.assignees.length).length;
      const triageWaiting = unassigned(triageList);
      const triaging = triageList.length - triageWaiting;
      const readyWaiting = unassigned(readyList);
      const readyAssigned = readyList.length - readyWaiting;
      const me = login?.toLowerCase();
      const prsOpen = me ? prs.filter((x) => x.author.toLowerCase() === me).length : 0;
      const queues = {
        triage: cfg.jobs.triage.enabled ? triageList : [],
        implementation: cfg.jobs.implementation.enabled ? readyList : [],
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
      if (e instanceof RateLimitedError) throw e;
      projects.push({ ...base, name: cfg.name, configSource: loaded.source, error: (e as Error).message });
    }
  }
  return { refreshedAt, login, projects };
}
