import type { Engine } from "../core/engine.js";
import type { Stage, WorkRow } from "../core/store.js";
import type { FlowEdge, FlowGraph, FlowHeld, FlowKind, FlowNode } from "../shared/flow.js";

export type { FlowGraph } from "../shared/flow.js";

/**
 * The Flow page's data: every connector and worker as a box, the wiring between them, and live
 * counts per box. Work waiting on you counts on the box that asked.
 */

const DAY = 24 * 3600_000;
const key = (kind: FlowKind, id: string) => `${kind}:${id}`;
const label = (t: { type: string; target?: string }) => (t.target ? `${t.type} · ${t.target}` : t.type);

export function flowGraph(e: Engine, now = Date.now()): FlowGraph {
  const s = e.store;
  const nodes = new Map<string, FlowNode>();
  const zero = () => ({ active: 0, needsYou: 0, waiting: 0, failed: 0, done24h: 0 });
  for (const c of s.listConfig("connector")) nodes.set(key("connector", c.id), { key: key("connector", c.id), id: c.id, kind: "connector", name: c.name, module: c.type, enabled: c.enabled, counts: zero() });
  const workers = s.listConfig("worker");
  for (const w of workers)
    nodes.set(key(w.role, w.id), {
      key: key(w.role, w.id),
      id: w.id,
      kind: w.role,
      name: w.name,
      module: w.module,
      enabled: w.enabled,
      automation: w.automation,
      grants: w.grants,
      accepts: w.accepts.map(label),
      counts: zero(),
    });

  // ── counts ──
  const rows = s.db
    .prepare("SELECT * FROM work WHERE stage NOT IN ('done','failed','cancelled') OR (stage IN ('done','failed') AND updated_at >= ?)")
    .all(now - DAY) as unknown as WorkRow[];
  const totals = { active: 0, needsYou: 0, failed24h: 0, done24h: 0 };
  const owner = (w: WorkRow, stage: Stage | null): FlowNode | undefined => {
    switch (stage) {
      case "intake":
      case "triaging":
      case "ready":
      case "waiting":
        return w.triage_worker ? nodes.get(key("triage", w.triage_worker)) : undefined;
      case "building":
      case "verifying":
        return w.builder ? nodes.get(key("builder", w.builder)) : undefined;
      case "delivering":
        return w.outlet ? nodes.get(key("outlet", w.outlet)) : undefined;
      case "monitoring":
        return w.monitor ? nodes.get(key("monitor", w.monitor)) : undefined;
      default:
        return undefined;
    }
  };
  // The same counts again, per pipeline (the pipeline's own Flow tab shows only its work).
  const byPipeline: FlowGraph["byPipeline"] = {};
  const own = (w: WorkRow, n: FlowNode) => ((byPipeline[w.pipeline] ??= {})[n.key] ??= zero());
  for (const w of rows) {
    if (w.stage === "done") {
      totals.done24h++;
      const last = (w.outlet && nodes.get(key("outlet", w.outlet))) || (w.builder && nodes.get(key("builder", w.builder))) || (w.triage_worker && nodes.get(key("triage", w.triage_worker)));
      if (last) (last.counts.done24h++, own(w, last).done24h++);
      continue;
    }
    if (w.stage === "failed") {
      totals.failed24h++;
      const n = owner(w, w.resume_stage);
      if (n) (n.counts.failed++, own(w, n).failed++);
      continue;
    }
    totals.active++;
    const from = nodes.get(key("connector", w.origin_connector));
    if (from) from.counts.active++;
    const eff = w.stage === "needs_you" ? w.resume_stage : w.stage;
    const n = owner(w, eff);
    if (!n) continue;
    if (w.stage === "needs_you" || w.stage === "verifying") {
      totals.needsYou++;
      n.counts.needsYou++;
      own(w, n).needsYou++;
    } else if (eff === "ready" || eff === "waiting") (n.counts.waiting++, own(w, n).waiting++);
    else (n.counts.active++, own(w, n).active++);
  }

  // ── held work: a running pipeline whose next worker is Manual or off (the same checks dispatch makes) ──
  const configs = new Map(s.listConfig("pipeline").map((p) => [p.id, p]));
  const byId = new Map(workers.map((w) => [w.id, w]));
  const held = new Map<string, FlowHeld>();
  for (const w of rows) {
    const p = configs.get(w.pipeline);
    if (!p?.automation || w.force !== 0 || e.isRunning(w.id)) continue;
    let worker: (typeof workers)[number] | undefined;
    switch (w.stage) {
      case "intake":
      case "triaging":
        worker = byId.get(w.triage_worker ?? "");
        break;
      case "building":
        worker = byId.get(w.builder ?? "");
        break;
      case "delivering":
        worker = byId.get(w.outlet ?? "");
        break;
      case "monitoring":
        worker = byId.get(w.monitor ?? "");
        break;
      case "ready":
      case "waiting": {
        // As routing does: the route's builder, or the builders that accept the kind, best first.
        const r = p.routes.find((x) => x.type === w.type && (!x.target || x.target === w.target));
        if (p.routes.length && !r) break;
        const all = workers.filter((b) => b.role === "builder" && (r?.builder ? b.id === r.builder : b.accepts.some((a) => a.type === w.type && (!a.target || a.target === w.target))));
        const on = all.filter((b) => b.enabled).sort((a, b) => b.priority - a.priority);
        if (!on.length) worker = all[0];
        else if (on.every((b) => !b.automation)) worker = on[0];
        break;
      }
      default:
        break;
    }
    if (!worker || (worker.enabled && worker.automation)) continue;
    const why = worker.enabled ? "manual" : "off";
    const k = `${p.id}|${worker.id}`;
    const h = held.get(k) ?? { pipeline: p.id, worker: worker.id, name: worker.name, role: worker.role, why, items: [] };
    h.items.push(w.id);
    held.set(k, h);
  }

  // ── wiring ──
  const edges: FlowEdge[] = [];
  const edge = (x: FlowEdge) => {
    if (!nodes.has(x.from) || !nodes.has(x.to)) return;
    const old = edges.find((o) => o.from === x.from && o.to === x.to && o.label === x.label);
    // A pipeline naming the connection outranks one implied by what workers accept.
    if (old) old.implied &&= x.implied;
    else edges.push(x);
  };
  const byRole = (r: FlowKind) => workers.filter((w) => w.role === r);
  const accepts = (w: { accepts: { type: string; target?: string }[] }, t: { type: string; target?: string }) =>
    w.accepts.some((a) => a.type === t.type && (!a.target || !t.target || a.target === t.target));

  const pipelines = s.listConfig("pipeline");
  for (const p of pipelines) {
    const tri = key("triage", p.triage);
    for (const ik of p.intake) edge({ from: key("connector", ik.connector), to: tri, kind: "intake", label: p.name });
    const routes = [...p.routes];
    // Same rule as routing: a pipeline with routes uses only those; one without takes every builder's kinds.
    if (!routes.length) for (const b of byRole("builder")) for (const a of b.accepts) if (!routes.some((r) => r.type === a.type && r.target === a.target)) routes.push({ type: a.type, target: a.target });
    for (const r of routes) {
      const builders = r.builder ? byRole("builder").filter((b) => b.id === r.builder) : byRole("builder").filter((b) => accepts(b, r));
      for (const b of builders) {
        edge({ from: tri, to: key("builder", b.id), kind: "route", label: label(r), implied: !p.routes.includes(r as never) });
        const outlets = r.outlet ? byRole("outlet").filter((o) => o.id === r.outlet) : byRole("outlet").filter((o) => b.accepts.some((a) => accepts(o, a)));
        for (const o of outlets) {
          edge({ from: key("builder", b.id), to: key("outlet", o.id), kind: "deliver", implied: !r.outlet });
          const monitors = r.monitor ? byRole("monitor").filter((m) => m.id === r.monitor) : byRole("monitor").filter((m) => o.accepts.some((a) => accepts(m, a)));
          for (const m of monitors) edge({ from: key("outlet", o.id), to: key("monitor", m.id), kind: "follow", implied: !r.monitor });
        }
      }
    }
  }

  return {
    nodes: [...nodes.values()],
    edges,
    pipelines: pipelines.map((p) => ({ id: p.id, name: p.name, automation: p.automation, triage: p.triage })),
    totals,
    byPipeline,
    held: [...held.values()],
  };
}
