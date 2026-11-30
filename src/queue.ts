import type { GitHub, Issue } from "./github.js";
import { qLabel } from "./github.js";
import type { ProjectConfig } from "./projectConfig.js";

export type Labels = ProjectConfig["labels"];

function repoEntry(cfg: ProjectConfig, repo: string) {
  return cfg.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase());
}

/** The label names one repo uses: the project's `labels`, with that repo's own `labels` on top. */
export function labelsFor(cfg: ProjectConfig, repo: string): Labels {
  return { ...cfg.labels, ...repoEntry(cfg, repo)?.labels };
}

/**
 * Work queues (SPEC §6), per repo. A queue is either a label (listed directly, which is always up
 * to date) or a search filter (GitHub search, which can lag by a minute). The repo's own settings
 * win: its queue search, then a label it names itself, then the project's search, then the
 * project's label.
 */
export type Queue = { label: string } | { search: string };

function pick(search: string | undefined, ownLabel: string | null | undefined, projectSearch: string | undefined, label: string | null): Queue {
  if (search) return { search };
  if (ownLabel) return { label: ownLabel };
  if (projectSearch) return { search: projectSearch };
  return { label: label! };
}

export function triageQueue(cfg: ProjectConfig, repo: string): Queue {
  const r = repoEntry(cfg, repo);
  return pick(r?.queues?.triage, r?.labels?.needs_triage, cfg.jobs.triage.queue, labelsFor(cfg, repo).needs_triage);
}

export function readyQueue(cfg: ProjectConfig, repo: string): Queue {
  const r = repoEntry(cfg, repo);
  return pick(r?.queues?.implementation, r?.labels?.ready, cfg.jobs.implementation.queue, labelsFor(cfg, repo).ready);
}

/** Search qualifiers for a queue, for counts. */
export function queueQualifiers(q: Queue): string {
  return "label" in q ? qLabel(q.label) : q.search;
}

/** True when an open issue is in the queue: it carries the label, or the search lists it. */
export async function inQueue(gh: GitHub, issue: Issue, q: Queue): Promise<boolean> {
  if ("label" in q) return issue.labels.includes(q.label);
  return (await listQueue(gh, issue.repo, q)).some((i) => i.number === issue.number);
}

export async function listQueue(gh: GitHub, repo: string, q: Queue): Promise<Issue[]> {
  if ("label" in q) return gh.listIssues(repo, { label: q.label });
  return gh.searchIssues(`repo:${repo} is:issue is:open ${q.search}`, repo);
}

/**
 * Puts a queue in working order: the tickets the owner ordered first, in that order, then the rest
 * oldest first. Refs compare case-insensitively; ordered refs no longer in the queue are ignored.
 */
export function orderQueue<T extends Pick<Issue, "repo" | "number" | "created_at">>(issues: T[], order: string[]): T[] {
  const pos = new Map<string, number>();
  order.forEach((ref, i) => {
    const k = ref.toLowerCase();
    if (!pos.has(k)) pos.set(k, i);
  });
  const key = (i: T) => pos.get(`${i.repo}#${i.number}`.toLowerCase());
  return [...issues].sort((a, b) => {
    const pa = key(a);
    const pb = key(b);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return a.created_at.localeCompare(b.created_at);
  });
}
