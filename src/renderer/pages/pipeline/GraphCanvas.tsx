import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from "react";
import { cls, useNow } from "../../lib";
import { boxName, boxTowards, fitZoom, nextZoom, originOf, outline, PAD, pointAt, routeKey, scrollAfterZoom, ZOOMS } from "./canvas-view";
import { countdown } from "./countdown";
import { PILL_TONE, pillTip } from "./live-tip";
import { boxHeight as heightOf, frameOf, HEAD, portIndex, portY, routeEdges, ROW, W } from "./geometry";
import { boxesIn, frameIds, moveBy, selIds, selOf, toggle, type Sel } from "./selection";
import { canDisable, ERROR, flatEdges, NEEDS_YOU, offOutputs, outOf, outputsOf, STEP_KINDS, subColor, subMembers, subsOf, type Edge, type Live, type StepKind, type Pipeline, type Step, type Trigger, type TriggerTimes } from "./types";
import { boxes, type Box } from "./boxes";
import { bypasses } from "./bypass";
import { CustomizationNote } from "./CustomizationNote";
import type { Mark, Marks } from "./upgrade-diff";
import "./graph.css";

/**
 * Draws a pipeline graph: triggers and steps at their x/y, each step's outputs as ports down its
 * right side, and a line from each port to the step it's wired to (routed round boxes in its way:
 * geometry.ts). In Edit mode boxes are dragged
 * from anywhere but their output dots and lines drawn by dragging from a port onto a step; in Live mode each box shows
 * how many items are at it (hover a count for which) and each line how many took it in the last day.
 *
 * A step that's turned off shows an OFF badge, its outputs blurred and its header greyed; the lines
 * into and out of it are faint, and where items skip it a dotted read-only bypass line shows where
 * they go instead (bypass.ts).
 *
 * A sub-pipeline draws as an arrow in its color (its entry marker) inside a titled frame round the
 * steps it leads to. A line to
 * it isn't drawn: its output shows a tag with the sub-pipeline's name instead, and selecting the
 * sub-pipeline shows those hidden lines dashed. A line dropped on empty canvas offers the
 * sub-pipelines to send it to.
 *
 * Edit mode selects several boxes (Shift/Ctrl/⌘-click, or Shift-drag a rectangle on empty canvas) and
 * drags them as one, keeping their spacing (selection.ts); dragging a frame's border moves the
 * sub-pipeline's marker and every step in the frame. A drag reports once, on release (`onMoveMany`).
 *
 * A trigger or step with a customization note has a note icon in its header; hovering or clicking it
 * shows the note beside it (CustomizationNote.tsx).
 *
 * With `onOpen` (the canvas page, not the small previews) it works from the keyboard too: one box is in
 * the tab order, the arrow keys go to the box that way and Enter opens it. It also gets zoom buttons
 * and an outline: the same boxes and lines as a list.
 */

export { W };

export type { Sel };

type Kind = "step" | "trigger" | "sub";

export interface CanvasProps {
  pipeline: Pipeline;
  mode: "edit" | "live";
  sel: Sel;
  onSelect(s: Sel): void;
  /** Edit: boxes dragged to new places (one call, when the drag ends). */
  onMoveMany?(moves: Record<string, { x: number; y: number }>): void;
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
  /** Upgrade review: boxes and lines drawn as added, changed or removed. */
  marks?: Marks;
  /** Each saved trigger's next check, drawn as a countdown above it. */
  clocks?: { triggers: Record<string, TriggerTimes>; running: boolean; paused: boolean };
  /** Enter on a box, or its row in the outline: select it and go to its settings. Turns on the keyboard, zoom and outline. */
  onOpen?(s: Sel): void;
}

/** The word on a box in an upgrade review, so the change doesn't rest on color alone. */
const DIFF_WORDS: Record<Mark, string> = { added: "New", changed: "Changed", removed: "Removed" };

const DRAG_TYPE = "application/x-ns-kind";
const KINDS = new Set<string>([...STEP_KINDS.map((k) => k.kind), "trigger", "subpipeline"]);

export function GraphCanvas({ pipeline, mode, sel, onSelect, onMoveMany, onConnect, onDropKind, onNewSub, live, lines, flagged, clocks, liveItems, marks, onOpen }: CanvasProps) {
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
  // A group drag: the boxes moving, the one grabbed (the others follow it by the same snapped step),
  // where its top-left is now, and (pressed on one of several selected) the box to select if it's only a click.
  const [drag, setDrag] = useState<{ ids: string[]; grabbed: string; dx: number; dy: number; to: { x: number; y: number }; sx: number; sy: number; moved: boolean; collapse?: string; origin: { ox: number; oy: number } } | null>(null);
  // A selection rectangle (Shift-drag on empty canvas), in canvas coordinates.
  const [band, setBand] = useState<{ x1: number; y1: number; x2: number; y2: number; sx: number; sy: number; moved: boolean } | null>(null);
  const [wire, setWire] = useState<{ from: string; output: string; x1: number; y1: number; x2: number; y2: number } | null>(null);
  // Panning: dragging the empty canvas (or with the middle button anywhere) scrolls it.
  const [pan, setPan] = useState<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // A kind being dragged over from the Add panel: a ghost box shows where it would land.
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  // A line dropped on empty canvas: where, and the sub-pipelines it could go to.
  const [picker, setPicker] = useState<{ from: string; output?: string; x: number; y: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  /** The scroll position to take once a new zoom is drawn. */
  const scrollTo = useRef<{ left: number; top: number } | null>(null);
  const [listed, setListed] = useState(false);
  /** The box the keyboard was last on. */
  const [focused, setFocused] = useState<string | null>(null);
  const moves = drag?.moved ? moveBy(all, drag.ids, drag.grabbed, drag.to) : {};
  const at = (b: Box) => (moves[b.id] ? { ...b, ...moves[b.id] } : b);
  const kindOf = (id: string): Kind => (all.find((b) => b.id === id)?.trigger ? "trigger" : all.find((b) => b.id === id)?.marker ? "sub" : "step");
  const selected = new Set(selIds(sel));
  const shown = all.map(at);
  const subs = subsOf(pipeline);
  const subIds = new Set(subs.map((x) => x.id));
  // Lines to a sub-pipeline are hidden: their outputs show a tag instead.
  const drawn = pipeline.edges.filter((e) => !subIds.has(e.to));
  const routes = useMemo(() => routeEdges(shown, drawn), [routeKey(shown, drawn)]); // eslint-disable-line react-hooks/exhaustive-deps
  // Lines into and out of a turned-off step are faint; a dotted bypass shows where its items go instead.
  const offIds = new Set(all.filter((b) => b.disabled).map((b) => b.id));
  const passed = bypasses(pipeline, all);
  const byp = useMemo(() => routeEdges(shown, passed), [routeKey(shown, passed)]); // eslint-disable-line react-hooks/exhaustive-deps
  // Lines routed round the boxes can run past them, so they count toward the canvas's size too.
  const pts = [...routes, ...byp].flatMap((r) => r.curves.flat());
  // Held still during a drag: worked out again from the box being dragged past the left or top edge,
  // the drawing would slide under the pointer and send the box further at every move.
  const { ox, oy } = drag?.origin ?? originOf(shown, pts);
  // Tags on outputs stick out right of their box: leave room for them.
  const right = Math.max(0, ...shown.map((b) => b.x + W), ...pts.map((p) => p[0]));
  const bottom = Math.max(0, ...shown.map((b) => b.y + heightOf(b)), ...pts.map((p) => p[1]));
  const extra = ox + PAD + (subs.length ? 120 : 0);
  const width = Math.max(800, right) + extra;
  const height = Math.max(400, bottom) + oy + PAD;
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
    // Highlighted too when all of it is in a selection of several boxes.
    const whole = sel?.kind === "boxes" && members.every((b) => sel.ids.includes(b.id));
    return [{ id: x.id, name: x.name, color: subColor(pipeline, x.id), whole, ...frameOf(members) }];
  });

  const point = (e: { clientX: number; clientY: number }) => {
    const el = ref.current!;
    const r = el.getBoundingClientRect();
    return pointAt(e, { left: r.left, top: r.top, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop }, { ox, oy }, zoom);
  };

  const startDrag = (b: Box, e: RPointerEvent, ids: string[], collapse?: string) => {
    const p = point(e);
    setDrag({ ids, grabbed: b.id, dx: p.x - b.x, dy: p.y - b.y, to: { x: b.x, y: b.y }, sx: e.clientX, sy: e.clientY, moved: false, collapse, origin: { ox, oy } });
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const modifier = (e: RPointerEvent) => e.shiftKey || e.ctrlKey || e.metaKey;
  /** Pressing a box: select it (or, in Edit, add it to or take it out of the selection with Shift/Ctrl/⌘) and start moving it, with the rest of a selection it's in. */
  const pressBox = (b: Box, e: RPointerEvent) => {
    e.stopPropagation();
    setPicker(null);
    const own: Sel = { kind: kindOf(b.id), id: b.id };
    if (mode !== "edit" || e.button !== 0) return onSelect(own);
    if ((e.target as Element).closest?.(".gc-dot")) return;
    if (modifier(e)) return onSelect(toggle(sel, [b.id], kindOf));
    const group = sel?.kind === "boxes" && sel.ids.includes(b.id) ? sel.ids : null;
    if (!group) onSelect(own);
    startDrag(b, e, group ?? [b.id], group ? b.id : undefined);
  };
  /** Pressing a sub-pipeline's frame border: select it and move the marker and its steps together. */
  const pressFrame = (id: string, e: RPointerEvent) => {
    if (mode !== "edit" || e.button !== 0) return;
    e.stopPropagation();
    setPicker(null);
    const ids = frameIds(pipeline, id).filter((x) => all.some((b) => b.id === x));
    if (modifier(e)) return onSelect(toggle(sel, ids, kindOf));
    onSelect({ kind: "sub", id });
    const marker = all.find((b) => b.id === id);
    if (marker) startDrag(marker, e, ids);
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
    if (e.button === 0 && e.shiftKey && mode === "edit") {
      // Shift-drag on the empty canvas draws a selection rectangle.
      const p = point(e);
      setBand({ x1: p.x, y1: p.y, x2: p.x, y2: p.y, sx: e.clientX, sy: e.clientY, moved: false });
      el.setPointerCapture(e.pointerId);
      return;
    }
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
    } else if (band) {
      if (!band.moved && Math.abs(e.clientX - band.sx) + Math.abs(e.clientY - band.sy) < 4) return;
      const p = point(e);
      setBand({ ...band, x2: p.x, y2: p.y, moved: true });
    } else if (drag) {
      if (!drag.moved && Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) < 4) return;
      const p = point(e);
      setDrag({ ...drag, moved: true, to: { x: p.x - drag.dx, y: p.y - drag.dy } });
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
    } else if (band) {
      if (band.moved) {
        const hit = boxesIn(shown, { x: Math.min(band.x1, band.x2), y: Math.min(band.y1, band.y2), w: Math.abs(band.x2 - band.x1), h: Math.abs(band.y2 - band.y1) });
        if (hit.length) onSelect(selOf([...selIds(sel), ...hit], kindOf));
      }
      setBand(null);
    } else if (drag) {
      if (drag.moved) {
        const changed = Object.entries(moves).filter(([id, m]) => {
          const b = all.find((x) => x.id === id);
          return b && (b.x !== m.x || b.y !== m.y);
        });
        if (changed.length) onMoveMany?.(Object.fromEntries(changed));
      } else if (drag.collapse) onSelect({ kind: kindOf(drag.collapse), id: drag.collapse });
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
  const selId = sel && sel.kind !== "edge" && sel.kind !== "boxes" ? sel.id : null;
  useEffect(() => {
    if (selId) ref.current?.querySelector(`[data-testid="node-${CSS.escape(selId)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selId, all.length]);

  // When the drawing grows to the left or up, scroll along, so what's on screen stays where it was.
  const was = useRef({ ox, oy, zoom });
  useLayoutEffect(() => {
    const el = ref.current!;
    const w = was.current;
    was.current = { ox, oy, zoom };
    if (scrollTo.current) {
      el.scrollLeft = scrollTo.current.left;
      el.scrollTop = scrollTo.current.top;
      scrollTo.current = null;
    } else if (w.zoom === zoom) {
      if (w.ox !== ox) el.scrollLeft += (ox - w.ox) * zoom;
      if (w.oy !== oy) el.scrollTop += (oy - w.oy) * zoom;
    }
  }, [ox, oy, zoom]);

  /** Zooms keeping the point `at` (from the canvas's top left; left out: its middle) where it is. */
  const zoomTo = (to: number, at?: { x: number; y: number }) => {
    const el = ref.current!;
    const c = at ?? { x: el.clientWidth / 2, y: el.clientHeight / 2 };
    if (to === zoom) return;
    scrollTo.current = { left: scrollAfterZoom(el.scrollLeft, c.x, zoom, to), top: scrollAfterZoom(el.scrollTop, c.y, zoom, to) };
    setZoom(to);
  };
  const fit = () => {
    const el = ref.current!;
    const to = fitZoom({ w: right + extra, h: bottom + oy + PAD }, { w: el.clientWidth, h: el.clientHeight });
    if (to === zoom) return el.scrollTo(0, 0);
    scrollTo.current = { left: 0, top: 0 };
    setZoom(to);
  };
  // Ctrl (or a trackpad's pinch, which arrives as Ctrl) and the wheel zoom at the pointer. React's own
  // wheel listener can't stop the page from scrolling as well.
  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = (e) => {
    if (!onOpen || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    if (drag || wire || band || !e.deltaY) return;
    const r = ref.current!.getBoundingClientRect();
    const to = Math.min(ZOOMS.at(-1)!, Math.max(ZOOMS[0]!, zoom * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 300)));
    zoomTo(Math.round(to * 100) / 100, { x: e.clientX - r.left, y: e.clientY - r.top });
  };
  useEffect(() => {
    const el = ref.current!;
    const on = (e: WheelEvent) => wheel.current(e);
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  }, []);

  /** The one box Tab stops at: the one last on, else the selected one, else the first. */
  const stop = !onOpen ? null : ([focused, selId].find((id) => id && byId.has(id)) ?? boxTowards(shown, "", "Home"));
  const boxKeys = (b: Box, e: KeyboardEvent<HTMLElement>) => {
    // Not the keys of a button inside it (a sub-pipeline's tag), nor the ones that copy, undo or zoom.
    if (!onOpen || e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      return onOpen({ kind: kindOf(b.id), id: b.id });
    }
    const to = boxTowards(shown, b.id, e.key);
    if (!to && !e.key.startsWith("Arrow")) return;
    e.preventDefault();
    if (to) ref.current?.querySelector<HTMLElement>(`[data-testid="node-${CSS.escape(to)}"]`)?.focus();
  };

  const edgeKey = (e: Edge) => `${e.from}:${e.output ?? ""}->${e.to}`;
  const selEdge = sel?.kind === "edge" ? edgeKey(sel.edge) : null;

  const canvas = (
    <div className={cls("gc", mode, pan?.moved && "panning")} ref={ref} onPointerMove={move} onPointerUp={end} onPointerCancel={() => (setPan(null), setDrag(null), setBand(null), setWire(null))} onPointerDownCapture={(e) => e.button === 1 && (e.stopPropagation(), startPan(e))} onPointerDown={startPan} onMouseDown={(e) => e.button === 1 && e.preventDefault()} onDragOver={dragOver} onDragLeave={() => setGhost(null)} onDrop={drop} data-testid="graph-canvas" {...(onOpen ? { role: "group", "aria-label": "Pipeline canvas. The arrow keys move between the boxes; Enter opens one." } : {})}>
      <div className="gc-inner" style={{ width, height, ...(zoom !== 1 ? { zoom } : {}) }}>
        {frames.map((f) => (
          <div
            key={f.id}
            className={cls("gc-frame", (selSub === f.id || f.whole) && "sel")}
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
            <marker id="gc-arrow-bypass" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" className="gc-arrowhead bypass" />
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
                  <path d={d} className={cls("gc-wire", selEdge === k && "sel", bad && "bad", (offIds.has(e.from) || offIds.has(e.to)) && "off",mode === "live" && n > 0 && "busy", marks?.edges[k] && `diff-${marks.edges[k]}`)} markerEnd="url(#gc-arrow)" />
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
            {byp.map(({ edge: e, d }) => (
              <path key={`bypass:${edgeKey(e)}`} d={d} className="gc-wire bypass" markerEnd="url(#gc-arrow-bypass)" data-testid={`bypass-${edgeKey(e)}`} />
            ))}
          </g>
          <g transform={`translate(${ox} ${oy})`}>
            {hidden.map((d, i) => (
              <path key={i} d={d} className="gc-wire hidden" style={selSub ? { ["--c" as string]: subColor(pipeline, selSub) } : undefined} data-testid="hidden-line" />
            ))}
          </g>
          {wire && <path d={`M ${wire.x1 + ox} ${wire.y1 + oy} L ${wire.x2 + ox} ${wire.y2 + oy}`} className="gc-wire drawing" />}
        </svg>
        {mode === "edit" &&
          frames.flatMap((f) => {
            // Four strips along the dashed border take the pointer (above the lines, below the boxes); the inside still pans.
            const T = 10;
            const strips = [
              { k: "t", left: f.x - T / 2, top: f.y - T / 2, width: f.w + T, height: T },
              { k: "b", left: f.x - T / 2, top: f.y + f.h - T / 2, width: f.w + T, height: T },
              { k: "l", left: f.x - T / 2, top: f.y - T / 2, width: T, height: f.h + T },
              { k: "r", left: f.x + f.w - T / 2, top: f.y - T / 2, width: T, height: f.h + T },
            ];
            return strips.map(({ k, ...s }) => (
              <div key={`${f.id}-${k}`} className="gc-frame-edge" style={{ ...s, left: s.left + ox, top: s.top + oy }} title="Drag to move this sub-pipeline and its steps" onPointerDown={(e) => pressFrame(f.id, e)} data-testid={`frame-edge-${f.id}-${k}`} />
            ));
          })}
        {band?.moved && <div className="gc-band" style={{ left: Math.min(band.x1, band.x2) + ox, top: Math.min(band.y1, band.y2) + oy, width: Math.abs(band.x2 - band.x1), height: Math.abs(band.y2 - band.y1) }} data-testid="select-band" />}
        {ghost && <div className="gc-ghost" style={{ left: ghost.x + ox, top: ghost.y + oy, width: W, height: heightOf({ outs: [""] }) }} data-testid="drop-ghost" />}
        {shown.map((b) => {
          const counts = live?.[b.id] ?? {};
          const busy = (counts.running ?? 0) + (counts.ready ?? 0);
          const isSel = selected.has(b.id);
          const total = b.marker && mode === "live" ? pipeline.edges.filter((e) => e.to === b.id).reduce((n, e) => n + hiddenCount(e), 0) : 0;
          return (
            <div
              key={b.id}
              className={cls("gc-box", b.trigger && "trigger", b.marker && "marker", isSel && "sel", flagged?.has(b.id) && "flagged", busy > 0 && "busy", b.disabled && "off", b.note && "noted", moves[b.id] && "dragging", marks?.boxes[b.id] && `diff-${marks.boxes[b.id]}`)}
              style={{ left: b.x + ox, top: b.y + oy, width: W, height: heightOf(b) }}
              data-node={b.id}
              data-testid={`node-${b.id}`}
              onPointerDown={(e) => pressBox(b, e)}
              {...(onOpen
                ? {
                    role: "button",
                    "aria-label": boxName(b, { problem: flagged?.has(b.id), counts: mode === "live" ? counts : undefined }),
                    "aria-current": isSel || undefined,
                    tabIndex: b.id === stop ? 0 : -1,
                    onFocus: () => setFocused(b.id),
                    onKeyDown: (e: KeyboardEvent<HTMLElement>) => boxKeys(b, e),
                  }
                : {})}
            >
              {marks?.boxes[b.id] && (
                <span className={`gc-diff ${marks.boxes[b.id]}`} data-testid={`diff-${b.id}`}>
                  {DIFF_WORDS[marks.boxes[b.id]!]}
                </span>
              )}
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
                  <span className="gc-sub" data-node={b.id}>
                    {b.sub}
                  </span>
                </div>
              )}
              {!b.marker && b.glyph && (
                <span className="gc-icon" data-node={b.id} title={b.kind} data-testid={`icon-${b.id}`}>
                  {b.glyph}
                </span>
              )}
              {b.note && <CustomizationNote id={b.id} name={b.title} note={b.note} tabIndex={onOpen ? -1 : undefined} />}
              {b.disabled && (
                <span className="gc-offbadge" data-node={b.id} data-testid={`off-${b.id}`} title={b.skips ? "Turned off: items skip it" : "Turned off: items wait for you here"}>
                  Off
                </span>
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
                            tabIndex={onOpen ? -1 : undefined}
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
  if (!onOpen) return canvas;
  return (
    <div className="gc-wrap">
      {canvas}
      <div className="gc-tools" role="group" aria-label="View">
        <button className="small" onClick={() => zoomTo(nextZoom(zoom, -1))} disabled={nextZoom(zoom, -1) === zoom} aria-label="Zoom out" title="Zoom out" data-testid="zoom-out">
          −
        </button>
        <button className="small gc-zoom" onClick={() => zoomTo(1)} aria-label={`Zoom: ${Math.round(zoom * 100)}%. Back to 100%`} title="Back to 100%" data-testid="zoom-reset">
          {Math.round(zoom * 100)}%
        </button>
        <button className="small" onClick={() => zoomTo(nextZoom(zoom, 1))} disabled={nextZoom(zoom, 1) === zoom} aria-label="Zoom in" title="Zoom in" data-testid="zoom-in">
          +
        </button>
        <button className="small" onClick={fit} title="Show the whole pipeline" data-testid="zoom-fit">
          Fit
        </button>
        <button className="small" onClick={() => setListed(!listed)} aria-expanded={listed} title="The boxes and where their lines go, as a list" data-testid="outline-open">
          Outline
        </button>
      </div>
      {listed && (
        <nav className="gc-outline" aria-label="Outline" data-testid="outline" onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), setListed(false))}>
          <ol>
            {outline(pipeline, all).map((r) => (
              <li key={r.id}>
                <button className="link" aria-current={selected.has(r.id) || undefined} onClick={() => onOpen({ kind: kindOf(r.id), id: r.id })} data-testid={`outline-${r.id}`}>
                  {boxName(r.box, { problem: flagged?.has(r.id), counts: mode === "live" ? live?.[r.id] : undefined })}
                </button>
                {r.goes.length > 0 && (
                  <ul>
                    {r.goes.map((g) => (
                      <li key={g.output}>
                        {g.output ? `${g.output}: ` : ""}goes to {g.to.join(", ")}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}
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
