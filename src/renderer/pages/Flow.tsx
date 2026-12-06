import { useEffect, useMemo, useRef, useState } from "react";
import type { FlowGraph, FlowNode } from "../../shared/flow";
import { Err, Loading } from "../components";
import { cls, LIVE, useCall, useNav } from "../lib";
import { FlowCanvas, type Counts } from "./pipeline/FlowCanvas";
import { HeldWarnings } from "./pipeline/Held";
import { layoutFlow } from "./pipeline/model";
import type { Connector, Pipeline, Worker } from "./pipeline/types";
import "./pipeline/pipeline.css";

/**
 * Live flow: every pipeline in one drawing (Triage → Builders → Outlets → Monitors) with live
 * counts on the cards. A card flashes when its count changes: blue when work arrives, green when
 * it leaves (static outlines under reduced motion). Designing happens on a pipeline's own page;
 * here a card opens its worker and a route opens its pipeline.
 */

const busy = (n: FlowNode) => n.counts.active + n.counts.waiting + n.counts.needsYou;

export function Flow() {
  const nav = useNav();
  const graph = useCall<FlowGraph>("flow.graph", {}, LIVE, 60_000);
  const pipelines = useCall<Pipeline[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const workers = useCall<Worker[]>("worker.list", {}, ["config.changed", "app.ready"]);
  const connectors = useCall<Connector[]>("connector.list", {}, ["config.changed", "app.ready"]);
  const prev = useRef(new Map<string, number>());
  const [flash, setFlash] = useState<Record<string, "in" | "out">>({});

  // Flash cards whose in-flight count changed since the last graph.
  useEffect(() => {
    if (!graph.data) return;
    const next: Record<string, "in" | "out"> = {};
    for (const n of graph.data.nodes) {
      const was = prev.current.get(n.key);
      const now = busy(n);
      if (was !== undefined && was !== now) next[n.key] = now > was ? "in" : "out";
      prev.current.set(n.key, now);
    }
    if (!Object.keys(next).length) return;
    setFlash(next);
    const t = setTimeout(() => setFlash({}), 1200);
    return () => clearTimeout(t);
  }, [graph.data]);

  const layout = useMemo(() => (pipelines.data && workers.data ? layoutFlow(pipelines.data, workers.data, connectors.data ?? [], { all: true }) : null), [pipelines.data, workers.data, connectors.data]);
  const counts = useMemo(() => Object.fromEntries((graph.data?.nodes ?? []).map((n) => [n.key, n.counts])) as Record<string, Counts>, [graph.data]);
  const names = useMemo(() => Object.fromEntries((pipelines.data ?? []).map((p) => [p.id, { name: p.name, automation: p.automation }])), [pipelines.data]);

  const error = graph.error ?? pipelines.error ?? workers.error;
  if (error) return <Err error={`Engine error: ${error}`} />;
  if (!graph.data || !layout || !pipelines.data || !workers.data) return <Loading />;
  if (!layout.cards.length) return <section className="card dim">Nothing is set up yet. Add workers in Settings, or start a pipeline from a template (Pipelines › Design).</section>;

  const t = graph.data.totals;
  const open = (id: string) => nav.go("pipelines", { id });
  return (
    <div className="stack">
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
          <b data-testid="total-done">{t.done24h}</b> done today
        </span>
        <span className="grow" />
        {pipelines.data.map((p) => (
          <button key={p.id} className="ghost" onClick={() => open(p.id)} title={`Open ${p.name}`}>
            {p.name} <span className={cls("pl-state", p.automation && "on")}>{p.automation ? "Running" : "Stopped"}</span>
          </button>
        ))}
      </section>
      {pipelines.data.some((p) => p.automation) && (
        <div>
          {pipelines.data.map((p) => (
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
