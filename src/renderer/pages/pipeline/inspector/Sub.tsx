import { useEffect, useState } from "react";
import { Field } from "../../../components";
import { flatEdges, outOf, SUB_COLORS, subColor, subMembers, subsOf, type Edge, type Pipeline, type Subpipeline } from "../types";
import type { InspectorCtx } from "./ctx";

/** Whether a sub-pipeline name can be used: an output-like word (graph.ts `outputName`), not taken. */
const subNameProblem = (p: Pipeline, id: string, name: string) =>
  !name.trim() ? "Give it a name." : name !== name.trim() ? "No spaces at the ends." : name.length > 40 ? "40 characters at most." : /[.{}]/.test(name) ? "No dots or braces." : subsOf(p).some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase()) ? "Another sub-pipeline has that name." : null;

/** A sub-pipeline's color: one of the suggested colors, or any other from the color picker. */
function SubColorField({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (color: string) => void }) {
  const v = value.toLowerCase();
  return (
    <Field label="Color" help="Its marker, frame and tags show in this color.">
      <div className="pc-swatches" role="radiogroup" aria-label="Color" data-testid="sub-color">
        {SUB_COLORS.map((c) => (
          <button
            key={c.color}
            type="button"
            role="radio"
            aria-checked={v === c.color}
            aria-label={c.name}
            title={c.name}
            className={v === c.color ? "on" : undefined}
            style={{ background: c.color }}
            disabled={disabled}
            onClick={() => onChange(c.color)}
            data-testid={`sub-color-${c.name.toLowerCase()}`}
          />
        ))}
        <input type="color" aria-label="Other color" title="Other color" value={v} disabled={disabled} onChange={(e) => onChange(e.target.value.toLowerCase())} data-testid="sub-color-custom" />
      </div>
    </Field>
  );
}

export function SubInspector({ sub, ctx, onChange, onDelete }: { sub: Subpipeline; ctx: InspectorCtx; onChange(x: Subpipeline): void; onDelete(): void }) {
  const p = ctx.pipeline;
  const [name, setName] = useState(sub.name);
  useEffect(() => setName(sub.name), [sub.name]);
  const label = (id: string) => p.steps.find((s) => s.id === id)?.name ?? p.triggers.find((t) => t.id === id)?.name ?? id;
  const starts = p.edges.filter((e) => e.from === sub.id);
  const into = p.edges.filter((e) => e.to === sub.id);
  const start = starts.length === 1 ? starts[0]!.to : undefined;
  // Lines drawn straight to the one step it starts at, from outside it: they can go through it instead.
  const inside = new Set(subMembers(p, sub.id));
  const subIds = new Set(subsOf(p).map((x) => x.id));
  const direct = start ? p.edges.filter((e) => e.to === start && !subIds.has(e.from) && !inside.has(e.from)) : [];
  const problem = subNameProblem(p, sub.id, name);
  const flat = flatEdges(p);
  // Counts are for Live; in Edit they'd be about the saved pipeline, not the draft.
  const lines = ctx.edit ? undefined : ctx.live?.lines;
  const count = (e: Edge) => flat.filter((f) => f.from === e.from && outOf(p, f) === outOf(p, e) && starts.some((x) => x.to === f.to)).reduce((n, f) => n + (lines?.[`${f.from}:${outOf(p, f)}->${f.to}`] ?? 0), 0);
  const total = lines ? into.reduce((n, e) => n + count(e), 0) : undefined;
  // In place, so the lines keep their order (the graph's hash depends on it).
  const drawAsLine = (e: Edge) =>
    ctx.setEdges(p.edges.flatMap((x) => (x !== e ? [x] : starts.filter((s) => !p.edges.some((y) => y.from === e.from && outOf(p, y) === outOf(p, e) && y.to === s.to)).map((s) => ({ from: e.from, ...(e.output ? { output: e.output } : {}), to: s.to })))));
  return (
    <div data-testid="sub-inspector">
      <h3>Sub-pipeline</h3>
      <p className="dim small">A named marker. An output sent here shows a tag instead of a line, and its items go on to the step this starts at, just as if the line were drawn.</p>
      <Field label="Name" help="Shown on the marker and on every output sent here.">
        <input value={name} disabled={!ctx.edit} onChange={(e) => setName(e.target.value)} onBlur={() => !problem && name !== sub.name && onChange({ ...sub, name })} onKeyDown={(e) => e.key === "Enter" && !problem && name !== sub.name && onChange({ ...sub, name })} data-testid="sub-name" />
      </Field>
      {problem && <p className="bad small">{problem}</p>}
      <SubColorField value={subColor(p, sub.id)} disabled={!ctx.edit} onChange={(color) => onChange({ ...sub, color })} />
      <label className="small" style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
        <input
          type="checkbox"
          checked={sub.when === "cancelled"}
          disabled={!ctx.edit || (sub.when !== "cancelled" && (into.length > 0 || subsOf(p).some((x) => x.when === "cancelled")))}
          onChange={(e) => onChange(e.target.checked ? { ...sub, when: "cancelled" } : (({ when: _w, ...rest }) => rest)(sub))}
          data-testid="sub-when-cancelled"
        />
        <span>
          When cancelled
          <span className="dim"> · runs by itself when you cancel an item, after the undo: its actions run one after another (an error ends it). Nothing is sent here. One per pipeline.</span>
        </span>
      </label>
      <h4>Starts at</h4>
      {!starts.length && <p className="dim small">Nothing yet. Drag from its dot onto the first step of the sub-pipeline.</p>}
      {starts.map((e) => (
        <span className="pc-chip" key={e.to}>
          → {label(e.to)}
          {ctx.edit && (
            <button className="link" aria-label={`Unwire from ${label(e.to)}`} onClick={() => ctx.setEdges(p.edges.filter((x) => x !== e))}>
              ×
            </button>
          )}
        </span>
      ))}
      {sub.when !== "cancelled" && <h4>Sent here ({into.length})</h4>}
      {sub.when !== "cancelled" && !into.length && <p className="dim small">No output is sent here, so its steps don't run. Drag an output's dot onto this marker, or onto empty canvas and pick it.</p>}
      <ul className="pc-sub-list">
        {into.map((e) => (
          <li key={`${e.from}:${e.output ?? ""}`}>
            {label(e.from)}
            {e.output ? ` › ${e.output}` : ""}
            {lines && <span className="dim small"> · {count(e)} in the last day</span>}
            {ctx.edit && (
              <>
                {" "}
                <button className="link small" onClick={() => drawAsLine(e)} title="Draw this output's line again instead of the tag" data-testid={`draw-${e.from}-${e.output ?? "out"}`}>
                  Draw as a line
                </button>{" "}
                <button className="link" aria-label={`Unwire ${label(e.from)} ${e.output ?? ""}`} onClick={() => ctx.setEdges(p.edges.filter((x) => x !== e))}>
                  ×
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {total !== undefined && <p className="dim small">{total} item(s) sent here in the last day.</p>}
      {ctx.edit && direct.length > 0 && (
        <div className="pc-sub-note">
          <p className="small">
            {direct.length} line{direct.length === 1 ? "" : "s"} still go{direct.length === 1 ? "es" : ""} straight to {label(start!)}.
          </p>
          <button
            className="small"
            onClick={() => {
              // In place, so the lines keep their order; an output already sent here just loses its line.
              ctx.setEdges(p.edges.flatMap((e) => (!direct.includes(e) ? [e] : into.some((x) => x.from === e.from && outOf(p, x) === outOf(p, e)) ? [] : [{ ...e, to: sub.id }])));
            }}
            data-testid="sub-take-over"
          >
            Send {direct.length === 1 ? "it" : "them"} through {sub.name}
          </button>
        </div>
      )}
      {ctx.edit && (
        <p>
          <button className="danger small" onClick={onDelete} title="Takes the marker away and draws every line sent here again" data-testid="delete-sub">
            Delete sub-pipeline
          </button>
        </p>
      )}
    </div>
  );
}
