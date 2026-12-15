import { expandRows, isHost, requirementsOf, type ConnectorInfo, type RequirementRow } from "../core/requirements.js";
import type { PipelineConfig } from "../core/graph.js";

/**
 * The live half of Setup: reads what a pipeline needs from its code hosts (`pipeline.requirements`)
 * and makes the missing GitHub labels (`pipeline.setup`). The gateway is passed in, so tests give a
 * fake one.
 */

export interface RequirementsDeps {
  connectors: ConnectorInfo[];
  /** Calls a tool as the owner (the gateway's `callAsOwner`). `scope` is the pipeline whose project limits apply. */
  call(connector: string, tool: string, input: unknown, scope?: string): Promise<unknown>;
  /** The pipeline id when it is saved. */
  scope?: string;
}

/** Reads what a pipeline needs on its code hosts. A failed read is `unknown`, never an error. */
export async function checkRequirements(p: PipelineConfig, d: RequirementsDeps): Promise<{ items: RequirementRow[]; canCreate: boolean }> {
  const live = (id: string) => {
    const c = d.connectors.find((x) => x.id === id);
    return !!c && c.enabled !== false && isHost(c.type);
  };
  const used = new Set<string>();
  for (const t of p.triggers) if (t.connector) used.add(t.connector);
  for (const st of p.steps) if (st.connector) used.add(st.connector);
  for (const r of p.requirements ?? []) used.add(r.connector);
  const projectRepos: Record<string, string[]> = {};
  await Promise.all(
    [...used].filter(live).map(async (id) => {
      const repos = (await d.call(id, "repos", {}, d.scope).catch(() => [])) as { repo: string }[];
      projectRepos[id] = Array.isArray(repos) ? repos.map((r) => r.repo) : [];
    }),
  );
  const rows = expandRows(requirementsOf(p, d.connectors, projectRepos), d.connectors);

  // One read per connection, repo and kind, at most 4 at once.
  const toolOf = (r: RequirementRow) => (r.kind === "label" ? "list_labels" : "list_issue_types");
  const keyOf = (r: RequirementRow) => `${r.connector}\u0000${r.repo!.toLowerCase()}\u0000${toolOf(r)}`;
  const reads = new Map<string, { connector: string; repo: string; tool: string }>();
  for (const r of rows) {
    if (r.status !== "unknown" || !r.repo) continue;
    if (!live(r.connector)) {
      r.error = "The connection is off";
      continue;
    }
    reads.set(keyOf(r), { connector: r.connector, repo: r.repo, tool: toolOf(r) });
  }
  const found = new Map<string, { names: Set<string> } | { error: string }>();
  const queue = [...reads.entries()];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [key, rd] = next;
      try {
        const list = (await d.call(rd.connector, rd.tool, { repo: rd.repo }, d.scope)) as { name: string }[];
        found.set(key, { names: new Set(list.map((x) => String(x.name).toLowerCase())) });
      } catch (err) {
        found.set(key, { error: (err as Error).message });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  for (const r of rows) {
    if (r.status !== "unknown" || !r.repo || r.error) continue;
    const f = found.get(keyOf(r));
    if (!f) continue;
    if ("error" in f) r.error = f.error;
    else {
      r.status = f.names.has(r.name.toLowerCase()) ? "present" : "missing";
      if (r.status === "missing" && r.kind === "label" && r.host === "azure-devops") r.madeOnUse = true;
    }
  }
  const canCreate = rows.some((r) => r.kind === "label" && r.host === "github" && r.status === "missing" && !r.unresolved);
  return { items: rows, canCreate };
}

export interface LabelRef {
  connector: string;
  repo: string;
  name: string;
}

export interface SetupResult extends LabelRef {
  result: "created" | "exists" | "failed";
  error?: string;
}

/** Checks again, then makes the labels that are still missing on a GitHub connection (only `only`, when given). */
export async function setupRequirements(p: PipelineConfig, d: RequirementsDeps, only?: LabelRef[]): Promise<{ results: SetupResult[] }> {
  const { items } = await checkRequirements(p, d);
  const wanted = only?.map((l) => `${l.connector}\u0000${l.repo.toLowerCase()}\u0000${l.name.toLowerCase()}`);
  const todo = items.filter((r) => r.kind === "label" && r.host === "github" && r.status === "missing" && r.repo && !r.unresolved && (!wanted || wanted.includes(`${r.connector}\u0000${r.repo.toLowerCase()}\u0000${r.name.toLowerCase()}`)));
  const results: SetupResult[] = [];
  for (const r of todo) {
    const at = { connector: r.connector, repo: r.repo!, name: r.name };
    try {
      const made = (await d.call(r.connector, "create_label", { repo: r.repo, name: r.name, ...(r.color ? { color: r.color } : {}), ...(r.description ? { description: r.description } : {}) })) as { created?: boolean } | undefined;
      results.push({ ...at, result: made?.created === false ? "exists" : "created" });
    } catch (err) {
      results.push({ ...at, result: "failed", error: (err as Error).message });
    }
  }
  return { results };
}
