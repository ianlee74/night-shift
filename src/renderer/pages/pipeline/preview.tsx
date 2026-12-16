import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { parse } from "yaml";
import { cls } from "../../lib";
import { GraphCanvas } from "./GraphCanvas";
import { heightOf, W } from "./geometry";
import { autoArrange } from "./layout";
import { outputsOf, subsOf, type Pipeline, type Problem } from "./types";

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

/** What will be made, drawn small. It shrinks to fit; labels hide when it's too small to read; it can be expanded or hidden. */
export function Preview({ pipeline, empty, problems }: { pipeline: Pipeline | null; empty?: ReactNode; problems?: Problem[] }) {
  const [view, setView] = useState<"fit" | "wide" | "hidden">("fit");
  const box = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(420);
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
  const scale = Math.min(1, avail / size.w);
  return (
    <div className={cls("np-pv", view)} data-testid="new-preview">
      <div className="row">
        <h3 style={{ margin: 0 }}>Preview</h3>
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
          <div ref={box} className={cls("np-pv-box", scale < 0.45 && "tiny")} style={{ height: size.h * scale }}>
            <div style={{ width: size.w, height: size.h, transform: `scale(${scale})`, transformOrigin: "0 0" }}>
              <GraphCanvas pipeline={pipeline} mode="live" sel={null} onSelect={() => {}} />
            </div>
          </div>
        ) : (
          <div ref={box} className="np-pv-empty dim">
            {empty ?? "Nothing to show yet."}
          </div>
        ))}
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
