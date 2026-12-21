import { qualifiers, reposIn, splitList } from "../shared/github-search.js";
import { requirementsScript, type Host, type RequirementKind, type RequirementRow, type RowStatus } from "../shared/requirements-script.js";
import type { PipelineConfig } from "./graph.js";

/**
 * What a pipeline needs to find set up on its code host: labels, and GitHub issue types / Azure
 * DevOps work item types. `requirementsOf` works the list out from the pipeline (no network);
 * the live check (`pipeline.requirements`) turns it into rows with a status; `requirementsScript`
 * writes the commands that create what is missing. See docs/specs/266.
 */

export { requirementsScript };
export type { Host, RequirementKind, RequirementRow, RowStatus };

export interface Needed {
  kind: RequirementKind;
  name: string;
  connector: string;
  /** The repos it is needed on. null: can't tell which. */
  repos: string[] | null;
  color?: string;
  description?: string;
  /** The triggers and steps that use it ("Pipeline file" for a declared one). */
  usedBy: string[];
  declared: boolean;
}

/** The connections the pipeline may use, as the engine lists them. */
export interface ConnectorInfo {
  id: string;
  type: string;
  enabled?: boolean;
}

const HOSTS: string[] = ["github", "azure-devops"];
export const isHost = (type: string | undefined): type is Host => !!type && HOSTS.includes(type);

const FIELD = /\{\{[^}]*\}\}/;
const LABEL_RULE = /\b(?:data\.)?labels\s+contains\s+(?:'([^']*)'|"([^"]*)")/g;

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter((x): x is string => !!x) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * Everything the pipeline needs on its code hosts. `projectRepos` is each connection's project repos
 * (the `repos` tool), for the places that name no repo; without it those say "can't tell which repo".
 */
export function requirementsOf(p: PipelineConfig, connectors: ConnectorInfo[], projectRepos: Record<string, string[]> = {}): Needed[] {
  const typeOf = (id: string | undefined) => connectors.find((c) => c.id === id)?.type;
  /** Not a connection we know to be something else (Slack, a folder…). A removed one still counts. */
  const codeHost = (id: string | undefined) => !!id && (typeOf(id) === undefined || isHost(typeOf(id)));

  // The repos each connection's triggers name, for steps that act on an item whose repo comes from the item.
  const triggerRepos = new Map<string, Set<string>>();
  const triggerConnectors: string[] = [];
  for (const t of p.triggers) {
    if (t.kind !== "connector" || !t.connector || !codeHost(t.connector)) continue;
    const search = str(obj(t.query).search);
    if (search === undefined) continue;
    if (!triggerConnectors.includes(t.connector)) triggerConnectors.push(t.connector);
    for (const r of reposIn(search)) if (!FIELD.test(r)) (triggerRepos.get(t.connector) ?? triggerRepos.set(t.connector, new Set()).get(t.connector)!).add(r);
  }

  const project = (c: string): string[] | null => (projectRepos[c]?.length ? projectRepos[c]! : null);
  const viaTriggers = (c: string): string[] | null => (triggerRepos.get(c)?.size ? [...triggerRepos.get(c)!] : project(c));

  const out = new Map<string, Needed>();
  const add = (kind: RequirementKind, name: string, connector: string, repos: string[] | null, usedBy: string, extra: { color?: string; description?: string; declared?: boolean } = {}) => {
    if (FIELD.test(name)) return; // filled in per item: not something to set up ahead of time
    const key = `${kind}\u0000${connector}\u0000${name.toLowerCase()}`;
    const have = out.get(key);
    if (!have) {
      out.set(key, {
        kind,
        name,
        connector,
        repos: repos ? [...repos] : null,
        ...(extra.color ? { color: extra.color } : {}),
        ...(extra.description ? { description: extra.description } : {}),
        usedBy: [usedBy],
        declared: !!extra.declared,
      });
      return;
    }
    if (!have.usedBy.includes(usedBy)) have.usedBy.push(usedBy);
    if (repos) {
      const known = new Set((have.repos ?? []).map((r) => r.toLowerCase()));
      have.repos = [...(have.repos ?? []), ...repos.filter((r) => !known.has(r.toLowerCase()))];
    }
    if (extra.declared) {
      have.declared = true;
      if (extra.color) have.color = extra.color;
      if (extra.description) have.description = extra.description;
      have.name = name;
    }
  };

  // ── triggers ──
  for (const t of p.triggers) {
    const who = t.name ?? t.id;
    if (t.kind === "connector" && t.connector && codeHost(t.connector)) {
      const search = str(obj(t.query).search);
      if (search !== undefined) {
        const own = reposIn(search).filter((r) => !FIELD.test(r));
        const repos = own.length ? own : project(t.connector);
        for (const q of qualifiers(search)) {
          if (q.name === "label") for (const n of splitList(q.value)) add("label", n, t.connector, repos, who);
          else if (q.name === "type" && !q.neg && !["any", "issue", "pr", "pull-request"].includes(q.value.toLowerCase())) for (const n of splitList(q.value)) add("issue-type", n, t.connector, repos, who);
        }
      }
    }
    if (t.kind === "schedule" && t.connector && codeHost(t.connector) && t.tool === "list_issues") {
      const input = obj(t.input);
      const label = str(input.label);
      const repo = str(input.repo);
      if (label) add("label", label, t.connector, repo && !FIELD.test(repo) ? [repo] : project(t.connector), who);
    }
  }

  // ── steps ──
  for (const s of p.steps) {
    if (s.kind !== "action" && s.kind !== "monitor") continue;
    if (!s.connector || !codeHost(s.connector) || !s.tool) continue;
    const input = obj(s.input);
    const who = s.name;
    const c = s.connector;
    const repo = str(input.repo);
    const own = repo && !FIELD.test(repo) ? [repo] : null;
    switch (s.tool) {
      case "add_labels":
        for (const n of list(input.labels)) add("label", n, c, viaTriggers(c), who);
        break;
      case "remove_label": {
        const n = str(input.label);
        if (n) add("label", n, c, viaTriggers(c), who);
        break;
      }
      case "create_issue":
      case "create_issues": {
        const repos = own ?? viaTriggers(c);
        // create_issues: the labels and type for every one, and each one's own when the list is written out.
        const each = Array.isArray(input.issues) ? input.issues.map(obj) : [];
        for (const x of [input, ...each]) {
          for (const n of list(x.labels)) add("label", n, c, repos, who);
          const type = str(x.type);
          if (type) add("issue-type", type, c, repos, who);
        }
        break;
      }
      case "set_issue_type": {
        const type = str(input.type);
        if (type) add("issue-type", type, c, viaTriggers(c), who);
        break;
      }
    }
  }

  // ── rules: `labels contains 'x'` ──
  const rules: { text: string; who: string }[] = [];
  for (const t of p.triggers) if (t.filter) rules.push({ text: t.filter, who: t.name ?? t.id });
  for (const s of p.steps) for (const r of s.rules) rules.push({ text: r.if, who: s.name });
  for (const r of rules) {
    for (const m of r.text.matchAll(LABEL_RULE)) {
      const name = m[1] ?? m[2] ?? "";
      if (!name.trim()) continue;
      for (const c of triggerConnectors) add("label", name.trim(), c, viaTriggers(c), r.who);
    }
  }

  // ── declared ──
  for (const r of p.requirements ?? []) {
    const repos = r.repo && !FIELD.test(r.repo) ? [r.repo] : project(r.connector);
    const extra = { declared: true, ...(r.color ? { color: r.color } : {}), ...(r.description ? { description: r.description } : {}) };
    if (r.label !== undefined) add("label", r.label, r.connector, repos, "Pipeline file", extra);
    else if (r.issueType !== undefined) add("issue-type", r.issueType, r.connector, repos, "Pipeline file", extra);
  }

  return [...out.values()];
}

/** The rows the check reads: one per repo; a repo that can't be told is "unresolved". */
export function expandRows(needed: Needed[], connectors: ConnectorInfo[]): RequirementRow[] {
  const rows: RequirementRow[] = [];
  for (const n of needed) {
    const type = connectors.find((c) => c.id === n.connector)?.type;
    const host: Host = isHost(type) ? type : "github";
    const base = {
      kind: n.kind,
      name: n.name,
      connector: n.connector,
      host,
      ...(n.color ? { color: n.color } : {}),
      ...(n.description ? { description: n.description } : {}),
      usedBy: n.usedBy,
      declared: n.declared,
    };
    if (!n.repos?.length) rows.push({ ...base, repo: null, status: "unresolved" });
    else for (const repo of n.repos) rows.push({ ...base, repo, status: "unknown" });
  }
  return rows;
}
