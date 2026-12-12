import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { cls, useNow } from "../../lib";
import { countdown } from "./countdown";
import { PILL_TONE, pillTip } from "./live-tip";
import { boxHeight as heightOf, HEAD, portIndex, portY, routeEdges, ROW, W } from "./geometry";
import { canDisable, ERROR, NEEDS_YOU, offOutputs, outputsOf, STEP_KINDS, type Edge, type Live, type StepKind, type Pipeline, type Step, type Trigger, type TriggerTimes } from "./types";
import "./graph.css";

/**
 * Draws a pipeline graph: triggers and steps at their x/y, each step's outputs as ports down its
 * right side, and a line from each port to the step it's wired to (routed round boxes in its way:
 * geometry.ts). In Edit mode boxes are dragged
 * from anywhere but their output dots and lines drawn by dragging from a port onto a step; in Live mode each box shows
 * how many items are at it (hover a count for which) and each line how many took it in the last day.
 */

export { W };
const PAD = 40;

export type Sel = { kind: "step" | "trigger"; id: string } | { kind: "edge"; edge: Edge } | null;

interface Box {
  id: string;
  trigger: boolean;
  x: number;
  y: number;
  title: string;
  sub: string;
  outs: string[];
  /** Turned off: items skip it or wait for you here. */
  disabled: boolean;
  /** True when it has exactly one output of its own, so items skip it. */
  skips?: boolean;
}

function boxes(p: Pipeline): Box[] {
  const kindLabel = (k: string) => STEP_KINDS.find((x) => x.kind === k)?.label ?? k;
  const sub = (s: Step) =>
    s.kind === "decision"
      ? `Decide · ${s.method === "rule" ? "rule" : s.method === "code" ? "code" : s.method === "decider" ? "AI Decision Maker" : "AI"}`
      : s.kind === "build"
        ? `AI Work · ${s.mode === "agent" ? "agent" : "text"}`
        : s.kind === "action"
          ? `Action · ${s.function ?? (s.connector ? `${s.connector}/${s.tool ?? "?"}` : "?")}`
          : kindLabel(s.kind);
  const tsub = (t: Trigger) => (t.kind === "schedule" ? `Schedule${t.connector ? ` · ${t.connector}/${t.tool ?? "?"}` : ""}` : `Trigger · ${t.connector ?? "?"}`);
  return [
    ...p.triggers.map((t, i) => ({ id: t.id, trigger: true, x: t.x ?? 0, y: t.y ?? i * 120, title: t.name || t.id, sub: tsub(t), outs: [""], disabled: false })),
    ...p.steps.map((s, i) => ({ id: s.id, trigger: false, x: s.x ?? 240 + (i % 4) * 240, y: s.y ?? Math.floor(i / 4) * 160, title: s.name, sub: sub(s), outs: outputsOf(s), disabled: !!s.disabled && canDisable(s), skips: offOutputs(s).length === 1 })),
  ];
}

export interface CanvasProps {
  pipeline: Pipeline;
  mode: "edit" | "live";
  sel: Sel;
  onSelect(s: Sel): void;
  onMove?(id: string, x: number, y: number): void;
  onConnect?(e: Edge): void;
  /** Edit: a kind dragged from the Add panel was dropped here (top-left corner at `at`). */
  onDropKind?(kind: StepKind | "trigger", at: { x: number; y: number }): void;
  /** Live: branches at each step by status. */
  live?: Record<string, Record<string, number>>;
  /** Live: items per line in the last day, by "<from>:<output>-><to>". */
  lines?: Record<string, number>;
  /** Live: the items behind each step's counts, shown when a count is hovered. */
  liveItems?: Live["items"];
  /** Steps and triggers with a problem. */
  flagged?: Set<string>;
  /** Each saved trigger's next check, drawn as a countdown above it. */
  clocks?: { triggers: Record<string, TriggerTimes>; running: boolean; paused: boolean };
}

const DRAG_TYPE = "application/x-ns-kind";
const KINDS = new Set<string>([...STEP_KINDS.map((k) => k.kind), "trigger"]);

export function GraphCanvas({ pipeline, mode, sel, onSelect, onMove, onConnect, onDropKind, live, lines, flagged, clocks, liveItems }: CanvasProps) {
  const pill = (id: string, status: string, n: number | undefined, text: string, tone?: string) => {
    if (!n) return null;
    const label = `${n} ${text}`;
    return (
      <span className={tone} title={pillTip(label, liveItems?.[id]?.[status])} data-testid={`pill-${id}-${status}`}>
        {label}
      </span>
    );
  };
  const all = boxes(pipeline);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number; x: number; y: number; sx: number; sy: number; moved: boolean } | null>(null);
  const [wire, setWire] = useState<{ from: string; output: string; x1: number; y1: number; x2: number; y2: number } | null>(null);
  // Panning: dragging the empty canvas (or with the middle button anywhere) scrolls it.
  const [pan, setPan] = useState<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // A kind being dragged over from the Add panel: a ghost box shows where it would land.
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  const at = (b: Box) => (drag?.id === b.id ? { ...b, x: drag.x, y: drag.y } : b);
  const shown = all.map(at);
  const routes = routeEdges(shown, pipeline.edges);
  // Lines routed round the boxes can run past them, so they count toward the canvas's size too.
  const pts = routes.flatMap((r) => r.curves.flat());
  const minX = Math.min(0, ...shown.map((b) => b.x), ...pts.map((p) => p[0]));
  const minY = Math.min(0, ...shown.map((b) => b.y), ...pts.map((p) => p[1]));
  const ox = PAD - minX;
  const oy = PAD - minY;
  const width = Math.max(800, ...shown.map((b) => b.x + W), ...pts.map((p) => p[0])) + ox + PAD;
  const height = Math.max(400, ...shown.map((b) => b.y + heightOf(b)), ...pts.map((p) => p[1])) + oy + PAD;
  const byId = new Map(shown.map((b) => [b.id, b]));

  const point = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left + ref.current!.scrollLeft - ox, y: e.clientY - r.top + ref.current!.scrollTop - oy };
  };

  const startDrag = (b: Box, e: RPointerEvent) => {
    if (mode !== "edit" || e.button !== 0) return;
    if ((e.target as Element).closest?.(".gc-dot")) return;
    const p = point(e);
    setDrag({ id: b.id, dx: p.x - b.x, dy: p.y - b.y, x: b.x, y: b.y, sx: e.clientX, sy: e.clientY, moved: false });
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const startWire = (b: Box, output: string, i: number, e: RPointerEvent) => {
    if (mode !== "edit" || e.button !== 0) return;
    e.stopPropagation();
    const p = point(e);
    setWire({ from: b.id, output, x1: b.x + W, y1: portY(b, i), x2: p.x, y2: p.y });
    (e.target as Element).setPointerCapture(e.pointerId);
  };
  const startPan = (e: RPointerEvent) => {
    const bg = e.target === e.currentTarget || e.target === ref.current?.firstElementChild;
    if (!((e.button === 0 && bg) || e.button === 1)) return;
    e.preventDefault();
    const el = ref.current!;
    setPan({ x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false });
    el.setPointerCapture(e.pointerId);
  };
  const move = (e: RPointerEvent) => {
    if (pan) {
      const dx = e.clientX - pan.x;
      const dy = e.clientY - pan.y;
      if (!pan.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      ref.current!.scrollLeft = pan.left - dx;
      ref.current!.scrollTop = pan.top - dy;
      if (!pan.moved) setPan({ ...pan, moved: true });
    } else if (drag) {
      if (!drag.moved && Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) < 4) return;
      const p = point(e);
      setDrag({ ...drag, moved: true, x: Math.round((p.x - drag.dx) / 10) * 10, y: Math.round((p.y - drag.dy) / 10) * 10 });
    } else if (wire) {
      const p = point(e);
      setWire({ ...wire, x2: p.x, y2: p.y });
    }
  };
  const end = (e: RPointerEvent) => {
    if (pan) {
      // A click on the empty canvas (no drag) clears the selection.
      if (!pan.moved && e.button === 0) onSelect(null);
      setPan(null);
    } else if (drag) {
      const b = all.find((x) => x.id === drag.id)!;
      if (drag.moved && (drag.x !== b.x || drag.y !== b.y)) onMove?.(drag.id, drag.x, drag.y);
      setDrag(null);
    } else if (wire) {
      const el = document.elementsFromPoint(e.clientX, e.clientY).find((x) => (x as HTMLElement).dataset?.node);
      const to = (el as HTMLElement | undefined)?.dataset.node;
      const target = to && byId.get(to);
      if (target && !target.trigger && to !== wire.from) onConnect?.({ from: wire.from, ...(wire.output ? { output: wire.output } : {}), to });
      setWire(null);
    }
  };

  const dragOver = (e: React.DragEvent) => {
    if (mode !== "edit" || !onDropKind || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    const p = point(e);
    setGhost({ x: Math.round(p.x / 10) * 10, y: Math.round(p.y / 10) * 10 });
  };
  const drop = (e: React.DragEvent) => {
    setGhost(null);
    const kind = e.dataTransfer.getData(DRAG_TYPE);
    if (mode !== "edit" || !onDropKind || !KINDS.has(kind)) return;
    e.preventDefault();
    onDropKind(kind as StepKind | "trigger", point(e));
  };

  // A box that's selected (a new one, or one picked from the problems list) is scrolled into view.
  const selId = sel && sel.kind !== "edge" ? sel.id : null;
  useEffect(() => {
    if (selId) ref.current?.querySelector(`[data-testid="node-${CSS.escape(selId)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selId, all.length]);

  const edgeKey = (e: Edge) => `${e.from}:${e.output ?? ""}->${e.to}`;
  const selEdge = sel?.kind === "edge" ? edgeKey(sel.edge) : null;

  return (
    <div className={cls("gc", mode, pan?.moved && "panning")} ref={ref} onPointerMove={move} onPointerUp={end} onPointerCancel={() => (setPan(null), setDrag(null), setWire(null))} onPointerDownCapture={(e) => e.button === 1 && (e.stopPropagation(), startPan(e))} onPointerDown={startPan} onMouseDown={(e) => e.button === 1 && e.preventDefault()} onDragOver={dragOver} onDragLeave={() => setGhost(null)} onDrop={drop} data-testid="graph-canvas">
      <div className="gc-inner" style={{ width, height }}>
        <svg className="gc-wires" width={width} height={height} aria-hidden="true">
          <defs>
            <marker id="gc-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" className="gc-arrowhead" />
            </marker>
          </defs>
          <g transform={`translate(${ox} ${oy})`}>
            {routes.map(({ edge: e, d, label }) => {
              const a = byId.get(e.from)!;
              const i = portIndex(a, e);
              const k = edgeKey(e);
              const n = lines?.[`${e.from}:${e.output ?? (a.trigger ? "" : (a.outs[i] ?? ""))}->${e.to}`] ?? 0;
              const bad = e.output === ERROR || e.output === NEEDS_YOU;
              return (
                <g key={k}>
                  <path d={d} className="gc-hit" onPointerDown={(ev) => (ev.stopPropagation(), onSelect({ kind: "edge", edge: e }))} data-testid={`edge-${k}`} />
                  <path d={d} className={cls("gc-wire", selEdge === k && "sel", bad && "bad", mode === "live" && n > 0 && "busy")} markerEnd="url(#gc-arrow)" />
                  {mode === "live" && n > 0 && (
                    <text x={label[0]} y={label[1] - 4} className="gc-count" textAnchor="middle">
                      {n}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
          {wire && <path d={`M ${wire.x1 + ox} ${wire.y1 + oy} L ${wire.x2 + ox} ${wire.y2 + oy}`} className="gc-wire drawing" />}
        </svg>
        {ghost && <div className="gc-ghost" style={{ left: ghost.x + ox, top: ghost.y + oy, width: W, height: heightOf({ outs: [""] }) }} data-testid="drop-ghost" />}
        {shown.map((b) => {
          const counts = live?.[b.id] ?? {};
          const busy = (counts.running ?? 0) + (counts.ready ?? 0);
          const isSel = sel && sel.kind !== "edge" && sel.id === b.id;
          return (
            <div
              key={b.id}
              className={cls("gc-box", b.trigger && "trigger", isSel && "sel", flagged?.has(b.id) && "flagged", busy > 0 && "busy", b.disabled && "off", drag?.id === b.id && drag.moved && "dragging")}
              style={{ left: b.x + ox, top: b.y + oy, width: W, height: heightOf(b) }}
              data-node={b.id}
              data-testid={`node-${b.id}`}
              onPointerDown={(e) => (e.stopPropagation(), onSelect({ kind: b.trigger ? "trigger" : "step", id: b.id }), startDrag(b, e))}
            >
              <div className="gc-head" data-node={b.id}>
                <span className="gc-title" data-node={b.id}>
                  {b.title}
                </span>
                {b.disabled && (
                  <span className="gc-offtag" data-node={b.id} title={b.skips ? "Turned off: items skip it" : "Turned off: items wait for you here"}>
                    off
                  </span>
                )}
                <span className="gc-sub" data-node={b.id}>
                  {b.sub}
                </span>
              </div>
              {b.trigger && clocks && <Countdown id={b.id} clocks={clocks} />}
              {mode === "live" && !b.trigger && (
                <div className="gc-live" data-testid={`live-${b.id}`}>
                  {pill(b.id, "running", counts.running, "running", PILL_TONE.running)}
                  {pill(b.id, "ready", counts.ready, "waiting", PILL_TONE.ready)}
                  {pill(b.id, "paused", counts.paused, "paused", PILL_TONE.paused)}
                  {pill(b.id, "needs_you", counts.needs_you, "need you", PILL_TONE.needs_you)}
                  {pill(b.id, "joined", counts.joined, "joined")}
                </div>
              )}
              {b.outs.map((o, i) => (
                <div key={o || "out"} className={cls("gc-port", (o === ERROR || o === NEEDS_YOU) && "builtin")} style={{ top: HEAD + i * ROW }} data-node={b.id}>
                  <span className="gc-port-label" data-node={b.id}>
                    {o || "items"}
                  </span>
                  <span className="gc-dot" title={mode === "edit" ? `Drag onto a step to wire "${o || "items"}" to it` : undefined} onPointerDown={(e) => startWire(b, o, i, e)} data-testid={`port-${b.id}-${o || "out"}`} />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The time left until a trigger's next check; only it re-renders each second. */
function Countdown({ id, clocks }: { id: string; clocks: NonNullable<CanvasProps["clocks"]> }) {
  const now = useNow(1000);
  const c = countdown(clocks.triggers[id], { running: clocks.running, paused: clocks.paused, now });
  const sk = clocks.triggers[id]?.skipped;
  if (!c && !sk?.count) return null;
  return (
    <div className="gc-live gc-clock" data-testid={`clock-${id}`} title={clocks.triggers[id]?.last ? `Last checked ${new Date(clocks.triggers[id]!.last!).toLocaleTimeString()}` : "Not checked yet"}>
      {c && <span className={c.tone || undefined}>{c.text}</span>}
      {sk?.count ? (
        <span className="warn" data-testid={`skipped-${id}`} title={sk.sample.map((x) => `${x.ref} by ${x.author}`).join("\n")}>
          {c ? " · " : ""}
          {sk.count} skipped: from people who can't write to the repo
        </span>
      ) : null}
    </div>
  );
}
