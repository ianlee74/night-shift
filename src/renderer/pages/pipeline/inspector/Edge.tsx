import { outOf, subMembers, subsOf, type Edge } from "../types";
import type { InspectorCtx } from "./ctx";

export function EdgeInspector({ edge, ctx, onDelete }: { edge: Edge; ctx: InspectorCtx; onDelete(): void }) {
  const name = (id: string) => ctx.pipeline.steps.find((s) => s.id === id)?.name ?? ctx.pipeline.triggers.find((t) => t.id === id)?.name ?? id;
  const n = ctx.live?.lines[`${edge.from}:${edge.output ?? ""}->${edge.to}`];
  // Sub-pipelines that start at this line's step alone: sending the line through one hides it and changes nothing else.
  const hideIn = subsOf(ctx.pipeline).filter((x) => {
    const starts = ctx.pipeline.edges.filter((e) => e.from === x.id);
    return starts.length === 1 && starts[0]!.to === edge.to && edge.from !== x.id && !subMembers(ctx.pipeline, x.id).includes(edge.from);
  });
  // The line becomes a line to the sub-pipeline, in place (or goes, when the output is already sent there).
  const sendThrough = (to: string) => {
    const p = ctx.pipeline;
    const same = (e: Edge) => e.from === edge.from && outOf(p, e) === outOf(p, edge);
    const already = p.edges.some((e) => same(e) && e.to === to);
    ctx.setEdges(p.edges.flatMap((e) => (same(e) && e.to === edge.to ? (already ? [] : [{ ...e, to }]) : [e])));
  };
  return (
    <div data-testid="edge-inspector">
      <h3>Line</h3>
      <p>
        {name(edge.from)}
        {edge.output ? ` (${edge.output})` : ""} → {name(edge.to)}
      </p>
      {n !== undefined && <p className="dim small">{n} item(s) took it in the last day.</p>}
      {ctx.edit && hideIn.length > 0 && (
        <p>
          {hideIn.map((x) => (
            <button key={x.id} className="small" onClick={() => sendThrough(x.id)} data-testid={`hide-in-${x.id}`}>
              Send through {x.name}
            </button>
          ))}
        </p>
      )}
      {ctx.edit && (
        <button className="danger small" onClick={onDelete} data-testid="delete-edge">
          Delete line
        </button>
      )}
    </div>
  );
}
