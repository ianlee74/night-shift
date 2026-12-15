import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { cls, useNow } from "../../lib";
import { countdown } from "./countdown";
import { PILL_TONE, pillTip } from "./live-tip";
import { boxHeight as heightOf, HEAD, portIndex, portY, routeEdges, ROW, W } from "./geometry";
import { canDisable, ERROR, flatEdges, NEEDS_YOU, offOutputs, outOf, outputsOf, STEP_KINDS, subColor, subMembers, subsOf, type Edge, type Live, type StepKind, type Pipeline, type Step, type Trigger, type TriggerTimes } from "./types";
import { boxes, type Box } from "./boxes";
import "./graph.css";

/**
 * Draws a pipeline graph: triggers and steps at their x/y, each step's outputs as ports down its
 * right side, and a line from each port to the step it's wired to (routed round boxes in its way:
 * geometry.ts). In Edit mode boxes are dragged
 * from anywhere but their output dots and lines drawn by dragging from a port onto a step; in Live mode each box shows
 * how many items are at it (hover a count for which) and each line how many took it in the last day.
 *
 * A sub-pipeline draws as an arrow in its color (its entry marker) inside a titled frame round the
 * steps it leads to. A line to
 * it isn't drawn: its output shows a tag with the sub-pipeline's name instead, and selecting the
 * sub-pipeline shows those hidden lines dashed. A line dropped on empty canvas offers the
 * sub-pipelines to send it to.
 */

export { W };
const PAD = 40;

export type Sel = { kind: "step" | "trigger" | "sub"; id: string } | { kind: "edge"; edge: Edge } | null;


export interface CanvasProps {
  pipeline: Pipeline;
  mode: "edit" | "live";
  sel: Sel;
  onSelect(s: Sel): void;
  onMove?(id: string, x: number, y: number): void;
  onConnect?(e: Edge): void;
  /** Edit: a kind dragged from the Add panel was dropped here (top-left corner at `at`). */
  onDropKind?(kind: StepKind | "trigger" | "subpipeline", at: { x: number; y: number }): void;
  /** Edit: a line dropped on empty canvas, sent to a new sub-pipeline placed at `at`. */
  onNewSub?(from: { from: string; output?: string }, at: { x: number; y: number }): void;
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
const KINDS = new Set<string>([...STEP_KINDS.map((k) => k.kind), "trigger", "subpipeline"]);

export function GraphCanvas({ pipeline, mode, sel, onSelect, onMove, onConnect, onDropKind, onNewSub, live, lines, flagged, clocks, liveItems }: CanvasProps) {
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
  // A line dropped on empty canvas: where, and the sub-pipelines it could go to.
  const [picker, setPicker] = useState<{ from: string; output?: string; x: number; y: number } | null>(null);
  const at = (b: Box) => (drag?.id === b.id ? { ...b, x: drag.x, y: drag.y } : b);
  const shown = all.map(at);
  const subs = subsOf(pipeline);
  const subIds = new Set(subs.map((x) => x.id));
  // Lines to a sub-pipeline are hidden: their outputs show a tag instead.
  const routes = routeEdges(
    shown,
    pipeline.edges.filter((e) => !subIds.has(e.to)),
  );
  // Lines routed round the boxes can run past them, so they count toward the canvas's size too.
  const pts = routes.flatMap((r) => r.curves.flat());
  const minX = Math.min(0, ...shown.map((b) => b.x), ...pts.map((p) => p[0]));
  const minY = Math.min(0, ...shown.map((b) => b.y), ...pts.map((p) => p[1]));
  const ox = PAD - minX;
  const oy = PAD - minY;
  // Tags on outputs stick out right of their box: leave room for them.
  const width = Math.max(800, ...shown.map((b) => b.x + W), ...pts.map((p) => p[0])) + ox + PAD + (subs.length ? 120 : 0);
  const height = Math.max(400, ...shown.map((b) => b.y + heightOf(b)), ...pts.map((p) => p[1])) + oy + PAD;
  const byId = new Map(shown.map((b) => [b.id, b]));
  const subName = new Map(subs.map((x) => [x.id, x.name]));
  const flat = flatEdges(pipeline);
  /** Items that took a hidden line in the last day: the lines it stands for, summed. */
  const hiddenCount = (e: Edge) => flat.filter((f) => f.from === e.from && outOf(pipeline, f) === outOf(pipeline, e) && pipeline.edges.some((x) => x.from === e.to && x.to === f.to)).reduce((n, f) => n + (lines?.[`${f.from}:${outOf(pipeline, f)}->${f.to}`] ?? 0), 0);
  /** The tags on each box's ports: "<box>:<port index>" → the sub-pipelines its lines go to. */
  const tags = new Map<string, Edge[]>();
  for (const e of pipeline.edges) {
    const a = byId.get(e.from);
    if (!subIds.has(e.to) || !a) continue;
    const k = `${e.from}:${portIndex(a, e)}`;
    tags.set(k, [...(tags.get(k) ?? []), e]);
  }
  const selSub = sel?.kind === "sub" ? sel.id : null;
  // The hidden lines of the selected sub-pipeline, drawn dashed.
  const hidden = selSub
    ? pipeline.edges.flatMap((e) => {
        const a = byId.get(e.from);
        const b = byId.get(e.to);
        if (e.to !== selSub || !a || !b) return [];
        const x1 = a.x + W;
        const y1 = portY(a, portIndex(a, e));
        // Into the middle of the arrow's top (or bottom, from below), so it stays on the canvas.
        // The arrow is drawn 22px down the marker's box and 36px tall (.gc-chev).
        const x2 = b.x + W / 2;
        const below = y1 > b.y + 58;
        const y2 = below ? b.y + 58 : b.y + 22;
        const c = Math.max(40, Math.abs(y2 - y1) / 2);
        return [`M ${x1} ${y1} C ${x1 + 60} ${y1}, ${x2} ${below ? y2 + c : y2 - c}, ${x2} ${y2}`];
      })
    : [];
  // A titled frame, in the sub-pipeline's color, round it and the steps it leads to.
  const frames = subs.flatMap((x) => {
    const members = [x.id, ...subMembers(pipeline, x.id)].map((id) => byId.get(id)).filter((b): b is Box => !!b);
    if (!members.length) return [];
    const x0 = Math.min(...members.map((b) => b.x)) - 16;
    const y0 = Math.min(...members.map((b) => b.y)) - 34;
    const x1 = Math.max(...members.map((b) => b.x + W)) + 16;
    const y1 = Math.max(...members.map((b) => b.y + heightOf(b))) + 16;
    return [{ id: x.id, name: x.name, color: subColor(pipeline, x.id), x: x0, y: y0, w: x1 - x0, h: y1 - y0 }];
  });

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
    setPicker(null);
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
      const fromSub = subIds.has(wire.from);
      if (target && !target.trigger && to !== wire.from && !(fromSub && target.marker)) onConnect?.({ from: wire.from, ...(wire.output ? { output: wire.output } : {}), to });
      else if (!target && !fromSub && onNewSub) {
        // Dropped on empty canvas: offer the sub-pipelines to send it to.
        const p = point(e);
        setPicker({ from: wire.from, ...(wire.output ? { output: wire.output } : {}), x: p.x, y: p.y });
      }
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
    onDropKind(kind as StepKind | "trigger" | "subpipeline", point(e));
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
        {frames.map((f) => (
          <div
            key={f.id}
            className={cls("gc-frame", selSub === f.id && "sel")}
            style={{ left: f.x + ox, top: f.y + oy, width: f.w, height: f.h, ["--c" as string]: f.color }}
            data-testid={`frame-${f.id}`}
          >
            <span className="gc-frame-title">
              Sub-pipeline · {f.name}
            </span>
          </div>
        ))}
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
          <g transform={`translate(${ox} ${oy})`}>
            {hidden.map((d, i) => (
              <path key={i} d={d} className="gc-wire hidden" style={selSub ? { ["--c" as string]: subColor(pipeline, selSub) } : undefined} data-testid="hidden-line" />
            ))}
          </g>
          {wire && <path d={`M ${wire.x1 + ox} ${wire.y1 + oy} L ${wire.x2 + ox} ${wire.y2 + oy}`} className="gc-wire drawing" />}
        </svg>
        {ghost && <div className="gc-ghost" style={{ left: ghost.x + ox, top: ghost.y + oy, width: W, height: heightOf({ outs: [""] }) }} data-testid="drop-ghost" />}
        {shown.map((b) => {
          const counts = live?.[b.id] ?? {};
          const busy = (counts.running ?? 0) + (counts.ready ?? 0);
          const isSel = sel && sel.kind !== "edge" && sel.id === b.id;
          const total = b.marker && mode === "live" ? pipeline.edges.filter((e) => e.to === b.id).reduce((n, e) => n + hiddenCount(e), 0) : 0;
          return (
            <div
              key={b.id}
              className={cls("gc-box", b.trigger && "trigger", b.marker && "marker", isSel && "sel", flagged?.has(b.id) && "flagged", busy > 0 && "busy", b.disabled && "off", drag?.id === b.id && drag.moved && "dragging")}
              style={{ left: b.x + ox, top: b.y + oy, width: W, height: heightOf(b) }}
              data-node={b.id}
              data-testid={`node-${b.id}`}
              onPointerDown={(e) => (e.stopPropagation(), setPicker(null), onSelect({ kind: b.trigger ? "trigger" : b.marker ? "sub" : "step", id: b.id }), startDrag(b, e))}
            >
              {b.marker ? (
                <div
                  className="gc-chev"
                  data-node={b.id}
                  style={{ ["--c" as string]: b.color }}
                  title={mode === "live" ? `${b.title}: ${total} item${total === 1 ? "" : "s"} sent here in the last day` : b.sub}
                  data-testid={`chev-${b.id}`}
                >
                  <span data-node={b.id} data-testid={mode === "live" ? `live-${b.id}` : undefined}>
                    {b.title} · {mode === "live" ? total : b.sent}
                  </span>
                </div>
              ) : (
                <div className="gc-head" data-node={b.id} title={b.description || undefined}>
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
              )}
              {b.trigger && clocks && <Countdown id={b.id} clocks={clocks} />}
              {mode === "live" && !b.trigger && !b.marker && (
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
                  {!b.marker && (
                    <span className="gc-port-label" data-node={b.id}>
                      {o || "items"}
                    </span>
                  )}
                  <span className="gc-dot" title={mode === "edit" ? (b.marker ? "Drag onto the step this sub-pipeline starts at" : `Drag onto a step or a sub-pipeline to wire "${o || "items"}" to it, or onto empty canvas to send it to a sub-pipeline`) : undefined} onPointerDown={(e) => startWire(b, o, i, e)} data-testid={`port-${b.id}-${o || "out"}`} />
                  {(tags.get(`${b.id}:${i}`) ?? []).length > 0 && (
                    <span className="gc-tags">
                      {tags.get(`${b.id}:${i}`)!.map((e) => {
                        const n = mode === "live" ? hiddenCount(e) : 0;
                        const c = subColor(pipeline, e.to);
                        return (
                          <button
                            key={e.to}
                            className={cls("gc-tag", selSub === e.to && "sel")}
                            style={{ ["--c" as string]: c }}
                            title={`"${o || "items"}" goes to sub-pipeline ${subName.get(e.to)}. Click to show where.`}
                            onPointerDown={(ev) => (ev.stopPropagation(), setPicker(null), onSelect({ kind: "sub", id: e.to }))}
                            data-testid={`tag-${b.id}-${o || "out"}-${e.to}`}
                          >
                            {subName.get(e.to)}
                            {n > 0 ? ` · ${n}` : ""}
                          </button>
                        );
                      })}
                    </span>
                  )}
                </div>
              ))}
            </div>
          );
        })}
        {picker && (
          <div className="gc-picker" role="menu" aria-label="Send to a sub-pipeline" style={{ left: picker.x + ox, top: picker.y + oy }} onPointerDown={(e) => e.stopPropagation()} data-testid="sub-picker">
            <div className="dim small">Send to a sub-pipeline</div>
            {subs.map((x) => (
              <button key={x.id} role="menuitem" onClick={() => (setPicker(null), onConnect?.({ from: picker.from, ...(picker.output ? { output: picker.output } : {}), to: x.id }))} data-testid={`pick-${x.id}`}>
                {x.name}
              </button>
            ))}
            <button role="menuitem" onClick={() => (setPicker(null), onNewSub?.({ from: picker.from, ...(picker.output ? { output: picker.output } : {}) }, { x: picker.x, y: picker.y }))} data-testid="pick-new">
              New sub-pipeline…
            </button>
            <button role="menuitem" className="ghost" onClick={() => setPicker(null)}>
              Cancel
            </button>
          </div>
        )}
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
