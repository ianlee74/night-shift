import { ERROR, NEEDS_YOU, subsOf, type Edge } from "../types";
import type { InspectorCtx } from "./ctx";

export function Wiring({ from, outs, ctx }: { from: string; outs: string[]; ctx: InspectorCtx }) {
  const p = ctx.pipeline;
  const steps = p.steps.filter((s) => s.id !== from);
  const subs = subsOf(p);
  const name = (id: string) => p.steps.find((s) => s.id === id)?.name ?? subs.find((x) => x.id === id)?.name ?? id;
  const match = (e: Edge, o: string) => e.from === from && (e.output ?? "") === o;
  return (
    <table className="pc-wired" data-testid="wiring">
      <tbody>
        {outs.map((o) => {
          const wired = p.edges.filter((e) => match(e, o) || (o && !e.output && e.from === from && outs.filter((x) => x !== ERROR && x !== NEEDS_YOU).length === 1 && o === outs[0]));
          const builtin = o === ERROR || o === NEEDS_YOU;
          return (
            <tr key={o || "out"}>
              <td className={builtin ? "dim" : ""}>{o || "items"}</td>
              <td>
                {wired.map((e) => (
                  <span className="pc-chip" key={e.to}>
                    → {subs.some((x) => x.id === e.to) ? `sub-pipeline ${name(e.to)}` : name(e.to)}
                    {ctx.edit && (
                      <button className="link" aria-label={`Unwire from ${name(e.to)}`} onClick={() => ctx.setEdges(p.edges.filter((x) => x !== e))}>
                        ×
                      </button>
                    )}
                  </span>
                ))}
                {!wired.length && <span className="dim small">{builtin ? (o === ERROR ? "comes to you after its retries" : "comes to you") : "not wired: ends here"}</span>}
                {ctx.edit && (
                  <select
                    value=""
                    aria-label={`Wire ${o || "items"} to a step`}
                    onChange={(e) => e.target.value && ctx.setEdges([...p.edges, { from, ...(o ? { output: o } : {}), to: e.target.value }])}
                    style={{ width: "auto", marginLeft: 4 }}
                  >
                    <option value="">+ to…</option>
                    {steps
                      .filter((s) => !wired.some((w) => w.to === s.id))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    {subs.some((x) => !wired.some((w) => w.to === x.id)) && (
                      <optgroup label="Sub-pipelines">
                        {subs
                          .filter((x) => !wired.some((w) => w.to === x.id))
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                      </optgroup>
                    )}
                  </select>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
