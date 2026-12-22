import type { Issue, SearchResult } from "./client.js";
import { RateLimitedError } from "./client.js";
import { isAdvanced } from "../shared/github-search.js";

/**
 * Merging GitHub searches that differ only in the repos they look in. GitHub ORs repeated `repo:`
 * qualifiers, so `repo:a repo:b q` is the matches of `repo:a q` and `repo:b q` together.
 *
 * GitHub's documented search limits: a query may have at most 256 characters not counting
 * operators and qualifiers, and at most five AND / OR / NOT operators. Repeated `repo:` qualifiers
 * are qualifiers, not operators, so ten of them stay well inside the limits; the length cap keeps
 * the URL sane. A query GitHub still rejects (422) falls back to one search per repo.
 *
 * A query with AND, OR, NOT or brackets goes to GitHub's advanced search, which ANDs repeated `repo:`
 * qualifiers: it is searched repo by repo, with the query in brackets so its own OR can't reach
 * past the repo.
 */

/** The most repos one merged search names. */
export const REPOS_PER_SEARCH = 10;
/** The longest merged query sent, in characters. */
export const MAX_QUERY_LEN = 1000;

/** What searches share on: the trigger query with whitespace collapsed (it names no repo in the fan-out case). */
export const mergeKey = (q: string): string => q.replace(/\s+/g, " ").trim();

/** The queries that cover `repos` (each a chunk of at most REPOS_PER_SEARCH repos and MAX_QUERY_LEN characters). */
export function mergedQueries(q: string, repos: string[]): { query: string; repos: string[] }[] {
  const base = mergeKey(q);
  if (isAdvanced(base)) return repos.map((r) => ({ query: `repo:${r} (${base})`, repos: [r] }));
  const out: { query: string; repos: string[] }[] = [];
  let cur: string[] = [];
  let len = base.length;
  const flush = () => {
    if (cur.length) out.push({ query: `${cur.map((r) => `repo:${r}`).join(" ")} ${base}`, repos: cur });
    cur = [];
    len = base.length;
  };
  for (const r of repos) {
    const add = `repo:${r} `.length;
    if (cur.length && (cur.length >= REPOS_PER_SEARCH || len + add > MAX_QUERY_LEN)) flush();
    cur.push(r);
    len += add;
  }
  flush();
  return out;
}

/** Unique repos, compared without regard to case; the first spelling is kept. */
export function uniqueRepos(lists: string[][]): string[] {
  const seen = new Map<string, string>();
  for (const l of lists) for (const r of l) if (!seen.has(r.toLowerCase())) seen.set(r.toLowerCase(), r);
  return [...seen.values()];
}

export interface RepoFound {
  issues: Issue[];
  complete: boolean;
}

/**
 * Runs one search for the union of the repos asked for, and says what each repo found. A chunk that
 * was cut off, was refused, or returned a repo nobody asked for (a rename or transfer) is searched
 * again repo by repo, so `complete` and what's found mean what they do for a search of one repo.
 * A rate limit is not retried: it goes to the caller.
 */
export async function searchUnion(search: (query: string, repo?: string) => Promise<SearchResult>, q: string, repos: string[]): Promise<Map<string, RepoFound>> {
  const out = new Map<string, RepoFound>();
  const perRepo = async (repo: string) => {
    const base = mergeKey(q);
    const found = await search(isAdvanced(base) ? `repo:${repo} (${base})` : `repo:${repo} ${base}`, repo);
    out.set(repo.toLowerCase(), { issues: [...found], complete: found.complete });
  };
  for (const chunk of mergedQueries(q, repos)) {
    if (chunk.repos.length === 1) {
      await perRepo(chunk.repos[0]!);
      continue;
    }
    let found: SearchResult | null = null;
    try {
      found = await search(chunk.query);
    } catch (e) {
      if (e instanceof RateLimitedError) throw e;
    }
    const asked = new Set(chunk.repos.map((r) => r.toLowerCase()));
    if (found && found.complete && found.every((i) => asked.has(i.repo.toLowerCase()))) {
      for (const r of chunk.repos) out.set(r.toLowerCase(), { issues: [], complete: true });
      for (const i of found) out.get(i.repo.toLowerCase())!.issues.push(i);
    } else {
      for (const r of chunk.repos) await perRepo(r);
    }
  }
  return out;
}

/**
 * What one request (the repos one trigger asked for, spelled as its project does) gets from a
 * union search: the issues in those repos, each stamped with the request's own spelling so refs
 * stay what they are for a search of that repo alone, and whether none of them was cut off.
 */
export function splitFor(found: Map<string, RepoFound>, repos: string[]): RepoFound {
  const issues: Issue[] = [];
  let complete = true;
  const done = new Set<string>();
  for (const r of repos) {
    const k = r.toLowerCase();
    if (done.has(k)) continue;
    done.add(k);
    const f = found.get(k);
    if (!f) {
      complete = false;
      continue;
    }
    if (!f.complete) complete = false;
    for (const i of f.issues) issues.push({ ...i, repo: r });
  }
  return { issues, complete };
}
