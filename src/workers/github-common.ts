import type { Ctx, WorkView } from "../sdk/index.js";

/** What the GitHub connector's intake puts in an item's data. */
export interface IssueData {
  kind: "issue";
  repo: string;
  number: number;
  labels: string[];
  author?: string;
  queue: string;
}
export interface PrData {
  kind: "pr";
  repo: string;
  number: number;
  problem: "conflict" | "checks";
  branch: string;
  base: string;
  head: string;
  ticket: string | null;
}

/** The GitHub connector's `repos` tool. */
export interface RepoInfo {
  repo: string;
  short: string;
  default: boolean;
  path: string | null;
  defaultBranch: string;
  labels: { needs_triage: string | null; ready: string | null; question: string | null; manual_review: string | null };
}

/** The `github-pr` result a code builder hands to the PR outlet and monitor. */
export interface GitHubPrResult {
  connector: string;
  repo: string;
  branch: string;
  base: string;
  title: string;
  body: string;
  /** The ticket the PR is for ("owner/name#N"), when there is one. */
  ticket: string | null;
  /** Set when the PR already exists (maintenance, rework). */
  pr: string | null;
  url?: string | null;
  /** The commit pushed last. */
  head: string | null;
  /** The work's own worktree, which the builder removes when the work ends. */
  worktree: string | null;
  checkout: string | null;
  maintenance: boolean;
  summary: string;
  session?: string;
}

export function originData(work: WorkView): IssueData | PrData | null {
  const d = work.origin.data as { kind?: string } | undefined;
  return d && (d.kind === "issue" || d.kind === "pr") ? (d as IssueData | PrData) : null;
}

/** The GitHub connector to use: the worker's configured one, else the one the item came from. */
export function githubOf(ctx: Ctx, configured?: string) {
  return ctx.connectors.get(configured || ctx.work.origin.connector);
}

export async function repoInfo(ctx: Ctx, connector: string, repo: string): Promise<RepoInfo> {
  const all = await ctx.connectors.get(connector).call<RepoInfo[]>("repos");
  const r = all.find((x) => x.repo.toLowerCase() === repo.toLowerCase()) ?? all.find((x) => x.default);
  if (!r) throw new Error(`The GitHub connector "${connector}" has no repo ${repo}`);
  return r;
}

/** A marker-safe run id for this work item. */
export const runIdOf = (work: WorkView) => `ns2-${work.id}`;

/** Owner answers, for prompts. */
export function answersText(ctx: Ctx): string {
  return ctx.answers
    .filter((a) => a.text || a.choice)
    .map((a) => `- Q: ${a.question}\n  A: ${a.text ?? a.choice}`)
    .join("\n");
}

/** Text from outside, fenced so the model sees where it starts and ends. */
export function fenced(tag: string, text: string, max = 30_000): string {
  const t = text.length > max ? `${text.slice(0, max)}\n[... cut at ${max} characters]` : text;
  return `<${tag}>\n${t.replaceAll(`</${tag}>`, `</ ${tag}>`)}\n</${tag}>`;
}

/** Keeps the item's claims fresh; ignored when it can't (a dry run, a read grant, no claim). */
export async function keepClaim(ctx: Ctx, connector: string, ref: string) {
  if (ctx.dryRun) return;
  try {
    await ctx.connectors.get(connector).call("keep_claim", { ref });
  } catch (e) {
    ctx.log(`couldn't renew the claim on ${ref}: ${(e as Error).message}`);
  }
}
