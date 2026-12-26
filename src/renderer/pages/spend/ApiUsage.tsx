import { useMemo, useState } from "react";
import type { ApiBy, ApiUsage as ApiUsageData } from "../../../shared/ui";
import { Empty, Err, Loading } from "../../components";
import { csv, download, ms, useCall, useProject } from "../../lib";
import { ProjectTag } from "../home/ProjectNote";
import { Chart, RangeBar, CellTrend, Stat, isoDay, lastTwoWeeks, rangeOf, type Range } from "./shared";
import "./spend.css";

/**
 * Spend → API usage: how pipelines use their connections over a range, compared with the range
 * before it. One API call is a tool call, a trigger check or a blocker lookup (not an HTTP request).
 * Calls over time stacked by connection or pipeline; a breakdown table; CSV export.
 */

const count = (v: number) => String(Math.round(v));
const time = (v: number) => (v > 0 ? ms(Math.round(v)) : "—");

export function ApiUsage() {
  const [range, setRange] = useState<Range>("7d");
  const [custom, setCustom] = useState(() => lastTwoWeeks(Date.now()));
  const [compare, setCompare] = useState(true);
  const [stack, setStack] = useState<"connection" | "pipeline">("connection");
  const [by, setBy] = useState<ApiBy>("connection");
  // The range is fixed when it's chosen, so live reloads keep the same window.
  const [now, setNow] = useState(() => Date.now());
  const { from, to } = useMemo(() => rangeOf(range, custom, now), [range, custom, now]);
  const project = useProject();
  const args = { from, to, by, stack, compare: compare ? "previous" : null, tzOffsetMin: -new Date().getTimezoneOffset(), project: project.id ?? undefined };
  // The figures before a change of range, Stack by or By stay up until the new ones are in.
  const u = useCall<ApiUsageData, typeof args>("api.usage", args, ["config.changed", "app.ready"], 0, { keep: project.id ?? "all projects" });
  const shown = u.dataArgs ?? args;
  const old = JSON.stringify(shown) !== JSON.stringify(args);

  const exportCsv = () => {
    if (!u.data || old) return;
    const d = u.data;
    const rows: (string | number | null)[][] = [[by, "label", "api_calls", "failed", "reads", "writes", "avg_ms", "p90_ms"]];
    for (const b of d.breakdown) rows.push([b.key, b.label, b.calls, b.failed, b.reads, b.writes, Math.round(b.avgMs), Math.round(b.p90Ms)]);
    rows.push([]);
    rows.push(["bucket_start", ...d.series.keys, "failed"]);
    for (const p of d.series.points) rows.push([new Date(p.start).toISOString(), ...d.series.keys.map((k) => p.values[k] ?? 0), p.failed]);
    download(`night-shift-api-usage-${isoDay(from)}-to-${isoDay(to - 1)}.csv`, csv(rows));
  };

  return (
    <div className="stack spend">
      <RangeBar range={range} setRange={setRange} custom={custom} setCustom={setCustom} compare={compare} setCompare={setCompare} refresh={() => setNow(Date.now())} onExport={exportCsv} canExport={!!u.data && !old} />
      <Err error={u.error} />
      {u.error && old && u.data && <p className="small dim">These are the figures from before that change.</p>}
      {!u.data ? <Loading /> : <Body d={u.data} of={shown} stack={stack} setStack={setStack} by={by} setBy={setBy} />}
    </div>
  );
}

/** `of`: what the figures are by, which until new ones are in can differ from what is picked. */
function Body({ d, of, stack, setStack, by, setBy }: { d: ApiUsageData; of: { stack: "connection" | "pipeline"; by: ApiBy }; stack: "connection" | "pipeline"; setStack(v: "connection" | "pipeline"): void; by: ApiBy; setBy(v: ApiBy): void }) {
  // Spend by project is offered once there are projects to compare (not while showing just one).
  const scope = useProject();
  const projects = scope.projects.length > 0 && (!scope.id || by === "project");
  const t = d.totals;
  const c = d.compare?.totals;
  const rate = t.calls ? Math.round((t.failed / t.calls) * 1000) / 10 : 0;
  const options: ApiBy[] = [...(projects ? (["project"] as ApiBy[]) : []), "connection", "type", "tool", "pipeline", "step", "kind", "access", "outcome"];
  return (
    <>
      <div className="stat-row" data-testid="api-totals">
        <Stat label="API calls" value={String(t.calls)} cur={t.calls} prev={c?.calls} />
        <Stat label="Failed" value={String(t.failed)} cur={t.failed} prev={c?.failed} lowerIsBetter note={`${rate}% of calls`} />
        <Stat label="Reads" value={String(t.reads)} cur={t.reads} prev={c?.reads} />
        <Stat label="Writes" value={String(t.writes)} cur={t.writes} prev={c?.writes} />
        <Stat label="Trigger checks" value={String(t.polls)} cur={t.polls} prev={c?.polls} />
        <Stat label="Average time" value={time(t.avgMs)} cur={t.avgMs} prev={c?.avgMs} lowerIsBetter />
        <Stat label="90th percentile" value={time(t.p90Ms)} cur={t.p90Ms} prev={c?.p90Ms} lowerIsBetter />
      </div>

      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Calls over time</h2>
          <span className="grow" />
          <label className="small">
            Stack by{" "}
            <select value={stack} onChange={(e) => setStack(e.target.value as "connection" | "pipeline")}>
              <option value="connection">connection</option>
              <option value="pipeline">pipeline</option>
            </select>
          </label>
        </div>
        <Chart s={d.series} pipelines={of.stack === "pipeline"} whole format={count} aria="API calls over time" empty="No API calls in this range." tipExtra={(p) => (p.failed ? ` · ${p.failed} failed` : null)} />
      </section>

      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Breakdown</h2>
          <span className="grow" />
          <label className="small">
            By{" "}
            <select value={by} onChange={(e) => setBy(e.target.value as ApiBy)}>
              {options.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
        </div>
        {!d.breakdown.length ? (
          <Empty>No API calls in this range.</Empty>
        ) : (
          <table className="list spend-table" data-testid="api-breakdown">
            <thead>
              <tr>
                <th>{of.by}</th>
                <th className="num">API calls</th>
                <th className="num">Failed</th>
                <th className="num">Reads</th>
                <th className="num">Writes</th>
                <th className="num">Average time</th>
                <th className="num">90th percentile</th>
              </tr>
            </thead>
            <tbody>
              {d.breakdown.map((b) => (
                <tr key={b.key}>
                  <td className="key">
                    {b.label || <span className="dim">(none)</span>}
                    {of.by === "pipeline" && <ProjectTag pipeline={b.key} />}
                  </td>
                  <td className="num">
                    {b.calls}
                    <CellTrend cur={b.calls} prev={b.prev?.calls} compared={b.prev !== undefined} fmt={String} testId={`api-calls-trend-${b.key}`} />
                  </td>
                  <td className="num">
                    {b.failed ? <span className="warn">{b.failed}</span> : ""}
                    <CellTrend cur={b.failed} prev={b.prev?.failed} compared={b.prev !== undefined} lowerIsBetter fmt={String} testId={`api-failed-trend-${b.key}`} />
                  </td>
                  <td className="num">{b.reads}</td>
                  <td className="num">{b.writes}</td>
                  <td className="num">
                    {time(b.avgMs)}
                    <CellTrend cur={b.avgMs} prev={b.prev?.avgMs} compared={b.prev !== undefined} lowerIsBetter fmt={time} testId={`api-time-trend-${b.key}`} />
                  </td>
                  <td className="num">{time(b.p90Ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="dim small">
          One API call is a tool call, a trigger check or a blocker lookup that Night Shift asked a connection for; one call can make several requests to the service, or none when it's shared or cached. AI calls are on Summary, AI providers and AI calls.
        </p>
      </section>
    </>
  );
}
