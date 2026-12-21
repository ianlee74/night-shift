import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { parse } from "yaml";
import { cls } from "../../lib";
import { GraphCanvas } from "./GraphCanvas";
import { heightOf, W } from "./geometry";
import { autoArrange } from "./layout";
import { clampPan, pannable, previewScale, type PreviewView } from "./preview-pan";
import { outputsOf, subsOf, type Pipeline, type Problem } from "./types";
import type { Marks } from "./upgrade-diff";

/** New pipeline's small drawing of what will be made, and the helpers that make a file drawable. */

/** The first pipeline in a pipeline file, drawn-ready (positions filled in), or null when it isn't one. */
export function drawable(text: string): Pipeline | null {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return null;
  }
  const first = (doc as { pipelines?: unknown[] } | null)?.pipelines?.[0] as Partial<Pipeline> | undefined;
  if (!first || typeof first !== "object") return null;
  return arranged({ id: "preview", name: "", running: false, retries: [], ...first, triggers: first.triggers ?? [], steps: first.steps ?? [], edges: first.edges ?? [] } as Pipeline);
}

/** Boxes without a place get one from the auto-arrange. */
export function arranged(p: Pipeline): Pipeline {
  if (![...p.triggers, ...p.steps, ...subsOf(p)].some((b) => b.x === undefined || b.y === undefined)) return p;
  const at = autoArrange(p);
  return { ...p, triggers: p.triggers.map((t) => ({ ...t, ...(at[t.id] ?? {}) })), steps: p.steps.map((s) => ({ ...s, ...(at[s.id] ?? {}) })), ...(p.subpipelines ? { subpipelines: p.subpipelines.map((x) => ({ ...x, ...(at[x.id] ?? {}) })) } : {}) };
}

/** The canvas's size, for shrinking it to fit. */
function sizeOf(p: Pipeline) {
  const xs = [...p.triggers, ...p.steps, ...subsOf(p)].map((b) => (b.x ?? 0) + W);
  const ys = [...p.triggers.map((t) => (t.y ?? 0) + heightOf(1)), ...p.steps.map((s) => (s.y ?? 0) + heightOf(outputsOf(s).length)), ...subsOf(p).map((x) => (x.y ?? 0) + heightOf(1))];
  return { w: Math.max(800, ...xs) + 120, h: Math.max(400, ...ys) + 120 };
}

/** The boxes' real extent: right and bottom edges plus a margin (not the padded minimum of sizeOf). */
function contentOf(p: Pipeline) {
  const xs = [...p.triggers, ...p.steps, ...subsOf(p)].map((b) => (b.x ?? 0) + W);
  const ys = [...p.triggers.map((t) => (t.y ?? 0) + heightOf(1)), ...p.steps.map((s) => (s.y ?? 0) + heightOf(outputsOf(s).length)), ...subsOf(p).map((x) => (x.y ?? 0) + heightOf(1))];
  return { w: Math.max(0, ...xs) + 40, h: Math.max(0, ...ys) + 40 };
}

const MAX_BOX_H = 520;
const KEY_STEP = 40;

/**
 * What will be made, drawn small. It shrinks to fit (never below `minScale`); labels hide when it's too small
 * to read; it can be expanded or hidden, dragged (or moved with the arrow keys) when it overflows, and
 * hovering a box shows its description.
 */
export function Preview({ pipeline, empty, problems, minScale = 0, title = "Preview", marks, tools, focus }: { pipeline: Pipeline | null; empty?: ReactNode; problems?: Problem[]; minScale?: number; title?: string | null; marks?: Marks; tools?: ReactNode; focus?: string }) {
  const [view, setView] = useState<PreviewView>("fit");
  const box = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(420);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; sx: number; sy: number; ox: number; oy: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setAvail(el.clientWidth || 420);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth || 420));
    ro.observe(el);
    return () => ro.disconnect();
  }, [view, pipeline]);
  const size = pipeline ? sizeOf(pipeline) : { w: 800, h: 400 };
  const scale = previewScale(view, avail, size.w, minScale);
  const content = pipeline ? contentOf(pipeline) : { w: 0, h: 0 };
  const drawing = { w: content.w * scale, h: content.h * scale };
  const boxH = Math.min(drawing.h, MAX_BOX_H);
  const view_ = { w: avail, h: boxH };
  const can = !!pipeline && pannable(view_, drawing);
  // A new pipeline, view or width starts at the top left, or with the `focus` box in the middle.
  const at = focus ? [...(pipeline?.triggers ?? []), ...(pipeline?.steps ?? []), ...(pipeline ? subsOf(pipeline) : [])].find((b) => b.id === focus) : undefined;
  useEffect(() => {
    setPan(at ? clampPan({ x: view_.w / 2 - ((at.x ?? 0) + W / 2) * scale, y: view_.h / 2 - ((at.y ?? 0) + 40) * scale }, view_, drawing) : { x: 0, y: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pipeline?.id, focus, content.w, content.h, view, avail]);
  const move = (x: number, y: number) => setPan(clampPan({ x, y }, view_, drawing));
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    // A drag anywhere, boxes included, pans; the canvas underneath never sees it.
    e.stopPropagation();
    if (e.button !== 0 || !can) return;
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    e.stopPropagation();
    move(d.ox + e.clientX - d.sx, d.oy + e.clientY - d.sy);
  };
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    e.stopPropagation();
    drag.current = null;
    setDragging(false);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!can) return;
    const keys: Record<string, [number, number]> = { ArrowLeft: [KEY_STEP, 0], ArrowRight: [-KEY_STEP, 0], ArrowUp: [0, KEY_STEP], ArrowDown: [0, -KEY_STEP] };
    const d = keys[e.key];
    if (!d) return;
    e.preventDefault();
    move(pan.x + d[0], pan.y + d[1]);
  };
  return (
    <div className={cls("np-pv", view)} data-testid="new-preview">
      <div className="row">
        {title !== null && <h3 style={{ margin: 0 }}>{title}</h3>}
        {tools}
        <span className="grow" />
        {pipeline && view !== "hidden" && (
          <button className="ghost" onClick={() => setView(view === "wide" ? "fit" : "wide")}>
            {view === "wide" ? "Shrink" : "Expand"}
          </button>
        )}
        <button className="ghost" onClick={() => setView(view === "hidden" ? "fit" : "hidden")}>
          {view === "hidden" ? "Show" : "Hide"}
        </button>
      </div>
      {view !== "hidden" &&
        (pipeline ? (
          <div
            ref={box}
            className={cls("np-pv-box", scale < 0.45 && "tiny", can && "pan", dragging && "dragging")}
            style={{ height: boxH }}
            tabIndex={0}
            aria-label="Pipeline drawing: drag or use the arrow keys to see the rest"
            onPointerDownCapture={onDown}
            onPointerMoveCapture={onMove}
            onPointerUpCapture={onUp}
            onPointerCancelCapture={onUp}
            onMouseDownCapture={(e) => e.stopPropagation()}
            onClickCapture={(e) => e.stopPropagation()}
            onDoubleClickCapture={(e) => e.stopPropagation()}
            onKeyDown={onKey}
          >
            <div style={{ width: size.w, height: size.h, transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`, transformOrigin: "0 0" }}>
              <GraphCanvas pipeline={pipeline} mode="live" sel={null} onSelect={() => {}} marks={marks} />
            </div>
          </div>
        ) : (
          <div ref={box} className="np-pv-empty dim">
            {empty ?? "Nothing to show yet."}
          </div>
        ))}
      {view !== "hidden" && can && <p className="dim small">Drag the drawing to see the rest.</p>}
      {view !== "hidden" && pipeline && scale < 0.45 && <p className="dim small">Too small to read here: Expand it, or look it over on its canvas after it's made.</p>}
      {view !== "hidden" && !!problems?.length && (
        <ul className="small" data-testid="new-problems">
          {problems.map((m, i) => (
            <li key={i} className={m.level === "error" ? "bad" : "dim"}>
              {m.at ? `${m.at}: ` : ""}
              {m.message}
              {m.level === "error" ? " (it can't start until this is fixed)" : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
