import type { GitHub, Issue } from "./github.js";
import { qLabel } from "./github.js";
import type { ProjectConfig } from "./projectConfig.js";

/**
 * Work queues (SPEC §6). A queue is either a project label (listed directly, which is always up to
 * date) or a search filter from project.yaml (GitHub search, which can lag by a minute).
 */
export type Queue = { label: string } | { search: string };

export function triageQueue(cfg: ProjectConfig): Queue {
  return cfg.jobs.triage.queue ? { search: cfg.jobs.triage.queue } : { label: cfg.labels.needs_triage! };
}

export function readyQueue(cfg: ProjectConfig): Queue {
  return cfg.jobs.implementation.queue ? { search: cfg.jobs.implementation.queue } : { label: cfg.labels.ready! };
}

/** Search qualifiers for a queue, for counts. */
export function queueQualifiers(q: Queue): string {
  return "label" in q ? qLabel(q.label) : q.search;
}

export async function listQueue(gh: GitHub, repo: string, q: Queue): Promise<Issue[]> {
  if ("label" in q) return gh.listIssues(repo, { label: q.label });
  return gh.searchIssues(`repo:${repo} is:issue is:open ${q.search}`, repo);
}
