import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FlowGraph, FlowKind, FlowNode } from "../../shared/flow";
import { useNav } from "../lib";

/**
 * The Flow page (thin, milestone 4): every connector and worker as a box in five columns, the
 * wiring between them, and live counts. A box flashes when its count changes: green when work
 * leaves it, blue when work arrives (static outlines under reduced motion).
 */

const COLUMNS: { kind: FlowKind; label: string }[] = [
  { kind: "connector", label: "Connectors" },
  { kind: "triage", label: "Triage" },
  { kind: "builder", label: "Builders" },
  { kind: "outlet", label: "Outlets" },
  { kind: "monitor", label: "Monitors" },
];

type Line = { d: string; implied: boolean; kind: string; title: string; label?: string; mx: number; my: number };

function useFlow() {
  const [graph, setGraph] = useState<FlowGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const load = useCallback(async () => {
    const r = await window.nightShift.call<FlowGraph>("flow.graph");
    if (r.ok) {
      setGraph(r.result);
      setError(null);
    } else setError(r.error.message);
  }, []);
  useEffect(() => {
    void load();
    const soon = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void load(), 150);
    };
    const offs = ["work.changed", "needs.changed", "config.changed", "app.ready"].map((t) => window.nightShift.on(t, soon));
    // Done-in-24h counts age out without any event.
    const slow = setInterval(() => void load(), 60_000);
    return () => {
      offs.forEach((off) => off());
      clearInterval(slow);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);
  return { graph, error };
}

const load = (n: FlowNode) => n.counts.active + n.counts.waiting + n.counts.needsYou;

export function Flow() {
  const { graph, error } = useFlow();
  const wrap = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const prev = useRef(new Map<string, number>());
  const [flash, setFlash] = useState<Record<string, "in" | "out">>({});

  // Flash boxes whose in-flight count changed since the last graph.
  useEffect(() => {
    if (!graph) return;
    const next: Record<string, "in" | "out"> = {};
    for (const n of graph.nodes) {
      const was = prev.current.get(n.key);
      const now = load(n);
      if (was !== undefined && was !== now) next[n.key] = now > was ? "in" : "out";
      prev.current.set(n.key, now);
    }
    if (!Object.keys(next).length) return;
    setFlash(next);
    const t = setTimeout(() => setFlash({}), 1200);
    return () => clearTimeout(t);
  }, [graph]);

  // Draw the wiring from where the boxes actually are.
  const measure = useCallback(() => {
    const el = wrap.current;
    if (!el || !graph) return;
    const r = el.getBoundingClientRect();
    // Content coordinates: the diagram scrolls sideways when the window is narrow.
    const base = { left: r.left - el.scrollLeft, top: r.top - el.scrollTop };
    const box = (key: string) => el.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.getBoundingClientRect();
    const out: Line[] = [];
    for (const e of graph.edges) {
      const a = box(e.from);
      const b = box(e.to);
      if (!a || !b) continue;
      const x1 = a.right - base.left;
      const y1 = a.top + a.height / 2 - base.top;
      const x2 = b.left - base.left;
      const y2 = b.top + b.height / 2 - base.top;
      const mid = (x1 + x2) / 2;
      out.push({
        d: `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`,
        implied: !!e.implied,
        kind: e.kind,
        title: [e.kind, e.label, e.implied ? "(matched by what it accepts)" : ""].filter(Boolean).join(" · "),
        // Routes carry the kind of work; intake wires carry the pipeline's name.
        label: e.kind === "route" ? e.label : undefined,
        mx: mid,
        my: (y1 + y2) / 2,
      });
    }
    setLines(out);
  }, [graph]);
  useLayoutEffect(() => {
    measure();
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  if (error) return <section className="card bad">Engine error: {error}</section>;
  if (!graph) return <section className="card dim">Loading…</section>;
  if (!graph.nodes.length) return <section className="card dim">Nothing is set up yet. Add a connector and workers, or apply a template.</section>;

  const t = graph.totals;
  return (
    <>
      <section className="card flow-totals" data-testid="flow-totals">
        <span><b data-testid="total-active">{t.active}</b> active</span>
        <span className={t.needsYou ? "warn" : ""}><b>{t.needsYou}</b> need you</span>
        <span className={t.failed24h ? "bad" : ""}><b>{t.failed24h}</b> failed today</span>
        <span><b data-testid="total-done">{t.done24h}</b> done today</span>
        <span className="grow" />
        {graph.pipelines.map((p) => (
          <span key={p.id} className="dim" title={`Pipeline ${p.id}`}>
            {p.name}: automation {p.automation ? "on" : "off"}
          </span>
        ))}
      </section>
      <div className="flow" ref={wrap}>
        {/* 1×1 with visible overflow: the wires draw everywhere but never add to the scroll area. */}
        <svg className="flow-wires" width={1} height={1} aria-hidden="true">
          {lines.map((l, i) => (
            <g key={i}>
              <path d={l.d} className={`wire ${l.kind}${l.implied ? " implied" : ""}`}>
                <title>{l.title}</title>
              </path>
              {l.label && (
                <text x={l.mx} y={l.my - 6} textAnchor="middle" className="wire-label">
                  {l.label}
                </text>
              )}
            </g>
          ))}
        </svg>
        {COLUMNS.map((c) => {
          const nodes = graph.nodes.filter((n) => n.kind === c.kind);
          return (
            <div key={c.kind} className="flow-col">
              <h2>{c.label}</h2>
              {nodes.length ? nodes.map((n) => <Box key={n.key} n={n} flash={flash[n.key]} />) : <div className="flow-empty dim">none</div>}
            </div>
          );
        })}
      </div>
    </>
  );
}

function Box({ n, flash }: { n: FlowNode; flash?: "in" | "out" }) {
  const nav = useNav();
  const open = () => nav.go("settings", { tab: n.kind === "connector" ? "connectors" : "workers", id: n.id });
  const c = n.counts;
  const cls = ["flow-box", !n.enabled && "off", c.failed && "has-failed", c.needsYou && "has-needs", flash && `flash-${flash}`].filter(Boolean).join(" ");
  return (
    <div
      className={cls}
      role="link"
      tabIndex={0}
      style={{ cursor: "pointer" }}
      onClick={open}
      onKeyDown={(e) => e.key === "Enter" && open()}
      data-key={n.key}
      data-testid={`flow-${n.kind}-${n.id}`}
      data-active={c.active}
      data-waiting={c.waiting}
      data-needs={c.needsYou}
      data-failed={c.failed}
      data-done={c.done24h}
      title={[n.module, n.grants?.map((g) => `${g.connector} (${g.access})`).join(", ")].filter(Boolean).join(" · ")}
    >
      <div className="flow-name">{n.name}</div>
      <div className="flow-mod dim">
        {n.module}
        {!n.enabled ? " · disabled" : n.automation === false ? " · automation off" : ""}
      </div>
      {n.accepts?.length ? <div className="flow-acc dim">takes {n.accepts.join(", ")}</div> : null}
      <div className="flow-counts">
        <Count v={c.active} label="active" />
        <Count v={c.waiting} label="waiting" />
        <Count v={c.needsYou} label="need you" cls="warn" />
        <Count v={c.failed} label="failed" cls="bad" />
        <Count v={c.done24h} label="done today" cls="ok" />
      </div>
    </div>
  );
}

function Count({ v, label, cls }: { v: number; label: string; cls?: string }) {
  if (!v) return null;
  return (
    <span className={`pill ${cls ?? ""}`}>
      {v} {label}
    </span>
  );
}
