import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Modal } from "../components";
import { describeDiagram, diagramOf, trunc, type DiagramInput, type Mark } from "../pages/pipeline/diagram-model";
import { W, heightOf, portY } from "../pages/pipeline/geometry";
import { ERROR, NEEDS_YOU } from "../pages/pipeline/types";

/**
 * A small, read-only diagram of a pipeline config with the editor's box and line geometry. It is
 * built from React elements only (no raw HTML), with every name as a text node. Nothing on it can
 * be dragged, selected or edited; Enlarge opens the same drawing at full size.
 */

const MAX_BOXES = 40;
const MIN_SCALE = 0.6;

export type PipelineMarks = Record<string, Mark>;

function Drawing({ model, marks, label, scale }: { model: ReturnType<typeof diagramOf>; marks?: PipelineMarks; label: string; scale: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const { boxes, routes, view } = model;
  return (
    <svg
      className="pd-svg"
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      width={Math.round(view.w * scale)}
      height={Math.round(view.h * scale)}
      role="img"
      aria-label={label}
      data-boxes={boxes.length}
    >
      <desc>{label}</desc>
      <defs>
        <marker id={`pd-arrow-${uid}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path className="pd-arrow" d="M0 0 L10 5 L0 10 z" />
        </marker>
        {boxes.map((b, i) => (
          <clipPath key={b.id} id={`pd-clip-${uid}-${i}`}>
            <rect x={b.x} y={b.y} width={W} height={heightOf(b.outs.length)} rx={8} />
          </clipPath>
        ))}
      </defs>
      {routes.map((r, i) => (
        <path key={i} className={`pd-wire${r.edge.output === ERROR || r.edge.output === NEEDS_YOU ? " bad" : ""}`} d={r.d} fill="none" markerEnd={`url(#pd-arrow-${uid})`} />
      ))}
      {boxes.map((b, i) => {
        const mark = marks?.[b.id];
        return (
          <g key={b.id} className={`pd-box ${b.cls.replace("d-", "pd-")}${mark ? ` pd-${mark}` : ""}`} data-testid="pd-box">
            <title>{b.name}</title>
            <rect className="pd-rect" x={b.x} y={b.y} width={W} height={heightOf(b.outs.length)} rx={8} />
            <g clipPath={`url(#pd-clip-${uid}-${i})`}>
              <text className="pd-name" x={b.x + 10} y={b.y + 13}>
                {b.glyph} {trunc(b.name, 24)}
              </text>
              <text className="pd-sub" x={b.x + 10} y={b.y + 25}>
                {b.sub}
              </text>
              {b.outs.map((o, j) => (
                <g key={j}>
                  {o ? (
                    <text className="pd-port" x={b.x + W - 16} y={portY(b, j) + 3.5} textAnchor="end">
                      {trunc(o, 18)}
                    </text>
                  ) : null}
                  <circle className="pd-dot" cx={b.x + W} cy={portY(b, j)} r={4} />
                </g>
              ))}
            </g>
            {mark === "new" ? (
              <text className="pd-tag" x={b.x + W - 6} y={b.y + 13} textAnchor="end">
                NEW
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

export function PipelineDiagram({
  pipeline,
  title,
  caption,
  marks,
  removed,
  testid,
}: {
  pipeline: DiagramInput;
  title: string;
  caption?: string;
  marks?: PipelineMarks;
  removed?: string[];
  testid?: string;
}) {
  const model = useMemo(() => {
    try {
      return diagramOf(pipeline);
    } catch {
      return null;
    }
  }, [pipeline]);
  const [big, setBig] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setAvail(el.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [model]);

  if (!model) return null;
  if (model.boxes.length > MAX_BOXES) {
    return (
      <div className="pd" data-testid={testid}>
        <div className="small dim">Too large to draw here; open it in the editor.</div>
      </div>
    );
  }
  const label = describeDiagram(model) || "No lines yet.";
  const scale = avail > 0 ? Math.max(MIN_SCALE, Math.min(1, avail / model.view.w)) : 1;
  const legend = marks && Object.values(marks).some((m) => m === "new" || m === "changed") ? "new ▢ green · changed ▢ amber" : "";
  return (
    <div className="pd" data-testid={testid}>
      <div className="pd-head">
        <span className="pd-title" data-testid="pd-title">
          {title}
        </span>
        <span className="grow" />
        <button type="button" className="ghost small pd-enlarge" aria-label="Enlarge" title="Enlarge" onClick={() => setBig(true)}>
          ⤢
        </button>
      </div>
      <div ref={box} className="pd-scroll" tabIndex={0} role="group" aria-label="Pipeline diagram (scrolls sideways)">
        <Drawing model={model} marks={marks} label={label} scale={scale} />
      </div>
      {legend || removed?.length || caption ? (
        <div className="pd-caption small dim">
          {[legend, removed?.length ? `Removes: ${removed.join(", ")}` : "", caption].filter(Boolean).join(" · ")}
        </div>
      ) : null}
      {big ? (
        <Modal title={title} onClose={() => setBig(false)} wide>
          <div className="pd-big" data-testid="pd-big">
            <Drawing model={model} marks={marks} label={label} scale={1} />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

/** Marks for the steps a list of problem messages names (by `step <id>` or a quoted id). */
export function errorMarks(ids: string[], messages: string[], into: PipelineMarks = {}): PipelineMarks {
  for (const id of ids) if (messages.some((m) => m.includes(`step ${id}`) || m.includes(`"${id}"`) || m.includes(`'${id}'`))) into[id] = "error";
  return into;
}
