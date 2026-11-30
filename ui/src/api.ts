// Client for the daemon's HTTP API. The install token arrives once in the URL fragment
// (`ns open`), is kept in sessionStorage for this tab, and is removed from the address bar.

const KEY = "nightshift-token";

export function captureToken(): void {
  const m = /(?:^#|&)token=([0-9a-f]{64})/.exec(location.hash);
  if (m) {
    try {
      sessionStorage.setItem(KEY, m[1]!);
    } catch {}
    history.replaceState(null, "", location.pathname + "#/");
  }
}

function token(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export class NoTokenError extends Error {}

export async function api<T>(route: string, method = "GET", body?: unknown): Promise<T> {
  const t = token();
  if (!t) throw new NoTokenError("no token");
  const headers: Record<string, string> = { authorization: `Bearer ${t}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.status === 401) throw new NoTokenError("token rejected");
  if (!res.ok) {
    let msg = `daemon answered ${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = j.error;
    } catch {}
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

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

export type QueueJob = "triage" | "implementation";

export interface QueueRow {
  ref: string;
  short: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  created_at: string;
  assignees: string[];
  status: "queued" | "running" | "waiting" | "assigned" | "question" | "has-pr";
  note: string;
}

export interface ProjectOverview {
  repo: string;
  name: string;
  enabledHere: boolean;
  automationHere: boolean;
  queues: Record<QueueJob, QueueRow[]>;
  configSource: string;
  error?: string;
  repos: { repo: string; short: string }[];
  jobs: JobCard[];
  needsYou: number;
}

export interface Run {
  id: string;
  project: string;
  job: string;
  ticket: string | null;
  pr: string | null;
  instance: string;
  status: string;
  outcome: string | null;
  started_at: string;
  ended_at: string | null;
  turns: number;
  branch: string | null;
  worktree: string | null;
  parent_run_id: string | null;
}

export interface EventRow {
  id: number;
  run_id: string | null;
  project: string | null;
  at: string;
  kind: string;
  message: string;
}

export interface OverviewResponse {
  instance: string;
  startedAt: string;
  overview: { refreshedAt: string; rateLimitedUntil?: string; login?: string; error?: string; projects: ProjectOverview[] } | null;
  activeRuns: Run[];
  recentEvents: EventRow[];
}

export interface NeedsYouItem {
  id: number;
  project: string;
  kind: string;
  ref: string;
  run_id: string | null;
  message: string;
  url: string | null;
  created_at: string;
}

export interface PrView {
  ref: string;
  short: string;
  title: string;
  url: string;
  ours: boolean;
  creator: string | null;
  ticket: string | null;
  playerFacing: boolean;
  checks: string | null;
  draft: boolean;
  mergeable: string;
  gate: string[];
  readyAt: string | null;
  conflictAt: string | null;
  claim: { job: string; instance: string; at: string } | null;
  next: string;
}

export interface PrsResponse {
  projects: Record<string, { at: string; prs: PrView[]; unreleased: string[]; notOurs: number }>;
}

export interface StatusResponse {
  instance: string;
  usagePausedUntil: string | null;
  signInProblem: string | null;
  machineCap: number;
  running: number;
  projects: { repo: string; enabled: boolean; automation: boolean; paused: JobKey[]; error: string | null }[];
}
