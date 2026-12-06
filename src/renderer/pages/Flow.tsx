import { useEffect, useMemo, useRef, useState } from "react";
import type { FlowGraph } from "../../shared/flow";
import type { WorkGrid } from "../../shared/ui";
import { Err, Loading } from "../components";
import { cls, LIVE, useCall, useNav, useProject } from "../lib";
import { ProjectNote, ProjectTag, useProjectTotals } from "./home/ProjectNote";
import { FlowCanvas, type Counts } from "./pipeline/FlowCanvas";
import { HeldWarnings } from "./pipeline/Held";
import { layoutFlow } from "./pipeline/model";
import { namedWorkers, type Connector, type Pipeline, type Worker } from "./pipeline/types";
import "./pipeline/pipeline.css";

/**
 * Live flow: every pipeline in one drawing (Triage → Builders → Outlets → Monitors) with live
 * counts on the cards. A card flashes when its count changes: blue when work arrives, green when
 * it leaves (static outlines under reduced motion). Designing happens on a pipeline's own page;
 * here a card opens its worker and a route opens its pipeline. With a project chosen in the side
 * menu: its pipelines, the workers they can use (their own and the shared ones) and its work only.
 */

const busy = (c: Counts) => c.active + c.waiting + c.needsYou;
const ZERO: Counts = { active: 0, needsYou: 0, waiting: 0, failed: 0, done24h: 0 };

export function Flow() {
  const nav = useNav();
  const graph = useCall<FlowGraph>("flow.graph", {}, LIVE, 60_000);
  const pipelines = useCall<Pipeline[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const workers = useCall<(Worker & { project?: string })[]>("worker.list", {}, ["config.changed", "app.ready"]);
  const connectors = useCall<Connector[]>("connector.list", {}, ["config.changed", "app.ready"]);
  const project = useProject();
  // A project's totals are counted from the grid's rows, as on Home (only asked for when one is chosen).
  const grid = useCall<WorkGrid>(project.id ? "work.grid" : null, {}, LIVE, 60_000);
  const mine = useProjectTotals(grid.data?.rows);
  const prev = useRef(new Map<string, number>());
  const [flash, setFlash] = useState<Record<string, "in" | "out">>({});

  const shown = useMemo(() => (pipelines.data ?? []).filter((p) => project.has(p.id)), [pipelines.data, project]);
  // With a project chosen: the workers its pipelines name, its own, and the ones every project shares.
  const cast = useMemo(() => {
    if (!project.id) return workers.data ?? [];
    const named = new Set(shown.flatMap(namedWorkers));
    // A shared worker that only other projects' pipelines name is theirs in practice: leave it out.
    const elsewhere = new Set((pipelines.data ?? []).filter((p) => !project.has(p.id)).flatMap(namedWorkers));
    return (workers.data ?? []).filter((w) => named.has(w.id) || (project.hasWorker(w) && !elsewhere.has(w.id)));
  }, [workers.data, pipelines.data, shown, project]);
  // Counts per card: everything, or the chosen project's pipelines added up.
  const counts = useMemo(() => {
    const g = graph.data;
    if (!g) return {} as Record<string, Counts>;
    if (!project.id) return Object.fromEntries(g.nodes.map((n) => [n.key, n.counts])) as Record<string, Counts>;
    const out: Record<string, Counts> = {};
    for (const p of shown)
      for (const [key, c] of Object.entries(g.byPipeline[p.id] ?? {})) {
        const sum = (out[key] ??= { ...ZERO });
        sum.active += c.active;
        sum.needsYou += c.needsYou;
        sum.waiting += c.waiting;
        sum.failed += c.failed;
        sum.done24h += c.done24h;
      }
    // A card with no work of this project still reads zero, not the other projects' counts.
    for (const n of g.nodes) out[n.key] ??= ZERO;
    return out;
  }, [graph.data, shown, project.id]);

  // Flash cards whose in-flight count changed since the last graph.
  useEffect(() => {
    // Until the pipelines are known, a project's counts would all read zero and then flash.
    if (!graph.data || !pipelines.data) return;
    const next: Record<string, "in" | "out"> = {};
    for (const [key, c] of Object.entries(counts)) {
      const was = prev.current.get(key);
      const now = busy(c);
      if (was !== undefined && was !== now) next[key] = now > was ? "in" : "out";
      prev.current.set(key, now);
    }
    if (!Object.keys(next).length) return;
    setFlash(next);
    const t = setTimeout(() => setFlash({}), 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts]);

  const layout = useMemo(() => (pipelines.data && workers.data ? layoutFlow(shown, cast, connectors.data ?? [], { all: true }) : null), [pipelines.data, workers.data, shown, cast, connectors.data]);
  const names = useMemo(() => Object.fromEntries(shown.map((p) => [p.id, { name: p.name, automation: p.automation }])), [shown]);

  const error = graph.error ?? pipelines.error ?? workers.error;
  if (error) return <Err error={`Engine error: ${error}`} />;
  if (!graph.data || !layout || !pipelines.data || !workers.data || (project.id && !grid.data && !grid.error)) return <Loading />;
  if (project.id && !shown.length)
    return (
      <div className="stack">
        <ProjectNote />
        <section className="card dim" data-testid="flow-empty-project">
          No pipelines in {project.name} yet.{" "}
          <button className="link" onClick={() => nav.go("pipelines")}>
            Open Pipelines
          </button>
        </section>
      </div>
    );
  if (!layout.cards.length) return <section className="card dim">Nothing is set up yet. Add workers in Settings, or start a pipeline from a template (Pipelines › Design).</section>;

  const t = mine ?? graph.data.totals;
  const open = (id: string) => nav.go("pipelines", { id });
  return (
    <div className="stack">
      <ProjectNote />
      <section className="card pl-head" data-testid="flow-totals">
        <span>
          <b data-testid="total-active">{t.active}</b> active
        </span>
        <span className={cls(t.needsYou > 0 && "warn-text")}>
          <b>{t.needsYou}</b> need you
        </span>
        <span className={cls(t.failed24h > 0 && "bad")}>
          <b>{t.failed24h}</b> failed today
        </span>
        <span>
          <b data-testid="total-done">{t.done24h ?? "…"}</b> done today
        </span>
        <span className="grow" />
        {shown.map((p) => (
          <button key={p.id} className="ghost" onClick={() => open(p.id)} title={`Open ${p.name}`}>
            {p.name}
            <ProjectTag pipeline={p.id} /> <span className={cls("pl-state", p.automation && "on")}>{p.automation ? "Running" : "Stopped"}</span>
          </button>
        ))}
      </section>
      {shown.some((p) => p.automation) && (
        <div>
          {shown.map((p) => (
            <HeldWarnings key={p.id} p={p} workers={workers.data!} graph={graph.data} named onChanged={() => void graph.reload()} />
          ))}
        </div>
      )}
      <section className="card">
        <div className="pf-legend">
          <span className="key">
            <span className="swatch" />
            named by a route
          </span>
          <span className="key">
            <span className="swatch implied" />
            matched by what the worker accepts
          </span>
          <span className="grow" />
          <span className="dim">Click a card for the worker's settings, or a route for its pipeline.</span>
        </div>
        <FlowCanvas
          layout={layout}
          counts={counts}
          pipelines={names}
          flash={flash}
          cardHint="Open this worker's settings"
          onCard={(c) => nav.go("settings", { tab: "workers", id: c.id })}
          onPort={(port) => open(port.pipeline)}
          impliedToo
          onPipeline={open}
        />
      </section>
    </div>
  );
}
