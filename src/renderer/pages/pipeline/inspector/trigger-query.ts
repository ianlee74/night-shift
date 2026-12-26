import type { JsonSchema } from "../../../components";
import type { Connector, Trigger } from "../types";

/** What a query's schema gives the settings: GitHub's Items / Releases switch, whether it watches releases, and the field with the search designer. */
export function queryParts(conn: Connector | undefined, qs: JsonSchema | null, t: Trigger) {
  // A connector whose query has a search designer (a code host) gets it in place of the plain form.
  const githubMode = conn?.type === "github" && qs?.properties?.mode;
  const releases = githubMode && (t.query as { mode?: string } | undefined)?.mode === "releases";
  const searchKey = Object.entries(qs?.properties ?? {}).find(([, p]) => p.widget === "code-search" || p.widget === "github-search")?.[0] ?? null;
  return { githubMode, releases, searchKey };
}

/**
 * The search in a trigger's query. Older triggers named one `label` and a `repos` list beside it: they
 * fold into the search the first time it's edited.
 */
export function searchOf(query: unknown, searchKey: string | null) {
  const x = (query ?? {}) as Record<string, unknown>;
  let s = typeof x[searchKey ?? "search"] === "string" ? (x[searchKey ?? "search"] as string) : "";
  if (Array.isArray(x.repos) && x.repos.length && !/(^|\s)(repo|org|user):/.test(s)) s = `${x.repos.map((r) => `repo:${r}`).join(" ")} ${s}`;
  if (typeof x.label === "string" && x.label && !s.includes("label:")) s = `${s} label:${/[\s,]/.test(x.label) ? `"${x.label}"` : x.label}`;
  return s.trim();
}

/** The query without those older fields, and without the `queue` and `prs` switches, which are no longer read. */
export function withoutLegacy(query: unknown) {
  const { label: _l, repos: _r, queue: _q, prs: _p, ...rest } = (query ?? {}) as Record<string, unknown>;
  return rest;
}
