import type { GitHub, Issue } from "./client.js";
import { qLabel } from "./client.js";

/** Label names; null means the repos don't use that label. */
export interface Labels {
  needs_triage: string | null;
  ready: string | null;
  question: string | null;
  manual_review: string | null;
}

/** Search qualifiers per queue, used instead of the queue's label. */
export interface QueueSearches {
  triage?: string;
  ready?: string;
}

/** What the queue helpers need from a config: the GitHub connector's config has this shape. */
export interface QueueConfig {
  labels: Labels;
  queues?: QueueSearches;
  repos: { repo: string; labels?: Partial<Labels>; queues?: QueueSearches }[];
}

function repoEntry(cfg: QueueConfig, repo: string) {
  return cfg.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase());
}

/** The label names one repo uses: the config's `labels`, with that repo's own `labels` on top. */
export function labelsFor(cfg: QueueConfig, repo: string): Labels {
  return { ...cfg.labels, ...repoEntry(cfg, repo)?.labels };
}

/**
 * Work queues, per repo. A queue is either a label (listed directly, which is always up to date)
 * or a search filter (GitHub search, which can lag by a minute). The repo's own settings win: its
 * queue search, then a label it names itself, then the shared search, then the shared label.
 */
export type Queue = { label: string } | { search: string };

function pick(search: string | undefined, ownLabel: string | null | undefined, sharedSearch: string | undefined, label: string | null): Queue | null {
  if (search) return { search };
  if (ownLabel) return { label: ownLabel };
  if (sharedSearch) return { search: sharedSearch };
  return label ? { label } : null;
}

/** The triage queue of a repo, or null when it has none. */
export function triageQueue(cfg: QueueConfig, repo: string): Queue | null {
  const r = repoEntry(cfg, repo);
  return pick(r?.queues?.triage, r?.labels?.needs_triage, cfg.queues?.triage, labelsFor(cfg, repo).needs_triage);
}

/** The ready (implementation) queue of a repo, or null when it has none. */
export function readyQueue(cfg: QueueConfig, repo: string): Queue | null {
  const r = repoEntry(cfg, repo);
  return pick(r?.queues?.ready, r?.labels?.ready, cfg.queues?.ready, labelsFor(cfg, repo).ready);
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
