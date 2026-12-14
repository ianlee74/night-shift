import { useState } from "react";
import type { ProjectSummary } from "../../../shared/ui";
import { Err } from "../../components";
import { age, money, since, useCall, useNav, useProject } from "../../lib";

/** A project's Summary: what was done in it over a range, by pipeline, and the last finished items. */

const RANGES = [
  { id: "7", label: "Last 7 days", days: 7 },
  { id: "30", label: "Last 30 days", days: 30 },
  { id: "90", label: "Last 90 days", days: 90 },
  { id: "all", label: "All time", days: 0 },
] as const;
const TOPICS = ["work.changed", "needs.changed", "config.changed", "project.log.changed", "app.ready"];

export function Summary({ id }: { id: string }) {
  const nav = useNav();
  const scope = useProject();
  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("30");
  const days = RANGES.find((r) => r.id === range)!.days;
  // The range's start is rounded to the minute so the request doesn't change on every render.
  const from = days ? Math.floor((Date.now() - days * 86_400_000) / 60_000) * 60_000 : 0;
  const r = useCall<ProjectSummary>("project.summary", { id, from }, TOPICS);
  const t = r.data?.totals;
  const show = (page: "work" | "usage") => {
    scope.set(id);
    nav.go(page);
  };
  const tile = (label: string, value: string, sub?: string, testid?: string) => (
    <div className="pj-tile" key={label} data-testid={testid}>
      <span className="small dim">{label}</span>
      <b className="pj-tile-value">{value}</b>
      {sub && <span className="small dim">{sub}</span>}
    </div>
  );
  return (
    <div className="stack" data-testid="project-summary">
      <div className="row">
        <label className="small dim" htmlFor="pj-range">
          Range
        </label>
        <select id="pj-range" value={range} onChange={(e) => setRange(e.target.value as typeof range)} data-testid="project-range">
          {RANGES.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </select>
        <span className="grow" />
        <button className="link" onClick={() => show("work")}>
          Open in Work
        </button>
        <button className="link" onClick={() => show("usage")}>
          Open in Spend
        </button>
      </div>
      <Err error={r.error} />
      {t && (
        <div className="pj-tiles">
          {tile("Done", String(t.done))}
          {tile("Failed", String(t.failed))}
          {tile("Cancelled", String(t.cancelled))}
          {tile("Active now", String(t.active))}
          {tile("Waiting on you", String(t.needsYou))}
          {tile("Success rate", t.successRate === null ? "—" : `${Math.round(t.successRate * 100)}%`)}
          {tile("Median time to done", t.medianDoneMs === null ? "—" : age(t.medianDoneMs))}
          {tile("AI cost", money(t.costUsd))}
          {tile("AI calls", String(t.aiCalls))}
          {tile("Log entries", String(t.logCount), t.logWarnings ? `${t.logWarnings} warning or error` : undefined)}
        </div>
      )}
      {r.data && (
        <>
          <section className="card">
            <h2>By pipeline</h2>
            {r.data.byPipeline.length ? (
              <table className="pj-table">
                <thead>
                  <tr>
                    <th>Pipeline</th>
                    <th>Done</th>
                    <th>Failed</th>
                    <th>Active</th>
                    <th>Cost</th>
                    <th>Median time</th>
                  </tr>
                </thead>
                <tbody>
                  {r.data.byPipeline.map((p) => (
                    <tr key={p.pipeline}>
                      <td>
                        <button className="link" onClick={() => nav.go("pipelines", { id: p.pipeline })}>
                          {p.name}
                        </button>
                      </td>
                      <td>{p.done}</td>
                      <td>{p.failed}</td>
                      <td>{p.active}</td>
                      <td>{money(p.costUsd)}</td>
                      <td>{p.medianDoneMs === null ? "—" : age(p.medianDoneMs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="quiet dim">This project has no pipelines yet. Move one here from its canvas.</p>
            )}
          </section>
          <section className="card">
            <h2>Recently finished</h2>
            {r.data.recent.length ? (
              <ul className="pj-recent">
                {r.data.recent.map((x) => (
                  <li key={x.id}>
                    <button className="link" onClick={() => nav.go("work", { id: String(x.id) })}>
                      {x.title}
                    </button>
                    {x.ref && (x.ref.url
                      ? <a className="small dim mono" href={x.ref.url} target="_blank" rel="noreferrer" title={x.ref.full} data-testid={`project-recent-ref-${x.id}`}>{x.ref.label}</a>
                      : <span className="small dim mono" title={x.ref.full} data-testid={`project-recent-ref-${x.id}`}>{x.ref.label}</span>)}
                    <span className="small dim">{x.pipelineName}</span>
                    <span className={x.stage === "done" ? "badge ok" : "badge bad"}>{x.stage === "done" ? "done" : "failed"}</span>
                    <span className="small dim">{since(x.at)} ago</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="quiet dim">Nothing finished in this range.</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
