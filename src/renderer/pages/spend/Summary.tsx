import { useMemo, useState } from "react";
import type { UsageBy, UsageSummary } from "../../../shared/ui";
import { Empty, Err, Loading } from "../../components";
import { cls, csv, download, money, tokens, useCall, useNav, useProject } from "../../lib";
import { ProjectTag } from "../home/ProjectNote";
import { ProviderChart } from "./ProviderReport";
import { CellTrend, Chart, RangeBar, Stat, isoDay, lastTwoWeeks, rangeOf, usePipelineNames, type Range, type RangeState } from "./shared";
import "./spend.css";

/**
 * Spend → Summary: cost and tokens over a range, compared with the range before it; cost over time
 * stacked by pipeline or model, and beside it by AI provider; a breakdown table; where each budget
 * stands; CSV export. A "run" is one AI call.
 */

export function Summary({ onCalls, onProviders }: { onCalls?(): void; onProviders?(r: RangeState): void }) {
  const [range, setRange] = useState<Range>("7d");
  const [custom, setCustom] = useState(() => lastTwoWeeks(Date.now()));
  const [compare, setCompare] = useState(true);
  const [stack, setStack] = useState<"pipeline" | "model">("pipeline");
  const [by, setBy] = useState<UsageBy>("pipeline");
  // The range is fixed when it's chosen, so live reloads keep the same window.
  const [now, setNow] = useState(() => Date.now());
  const { from, to } = useMemo(() => rangeOf(range, custom, now), [range, custom, now]);
  const project = useProject();
  const args = { from, to, by, stack, providers: true, compare: compare ? "previous" : null, tzOffsetMin: -new Date().getTimezoneOffset(), project: project.id ?? undefined };
  // The figures before a change of range, Stack by or By stay up until the new ones are in.
  const u = useCall<UsageSummary, typeof args>("usage.summary", args, ["config.changed", "app.ready"], 0, { keep: project.id ?? "all projects" });
  const shown = u.dataArgs ?? args;
  const old = JSON.stringify(shown) !== JSON.stringify(args);

  const exportCsv = () => {
    if (!u.data || old) return;
    const d = u.data;
    const rows: (string | number | null)[][] = [[by, "cost_usd", "api_equivalent_usd", "calls_with_unknown_cost", "tokens", "runs", "avg_cost_usd"]];
    for (const b of d.breakdown) rows.push([b.key, b.cost.toFixed(6), b.apiEquivalent.toFixed(6), b.unknownCost, b.tokens, b.runs, b.avgCost.toFixed(6)]);
    rows.push([]);
    rows.push(["bucket_start", ...d.series.keys]);
    for (const p of d.series.points) rows.push([new Date(p.start).toISOString(), ...d.series.keys.map((k) => (p.values[k] ?? 0).toFixed(6))]);
    download(`night-shift-usage-${isoDay(from)}-to-${isoDay(to - 1)}.csv`, csv(rows));
  };

  return (
    <div className="stack spend">
      <RangeBar range={range} setRange={setRange} custom={custom} setCustom={setCustom} compare={compare} setCompare={setCompare} refresh={() => setNow(Date.now())} onExport={exportCsv} canExport={!!u.data && !old} />
      <Err error={u.error} />
      {u.error && old && u.data && <p className="small dim">These are the figures from before that change.</p>}
      {!u.data ? <Loading /> : <Body d={u.data} of={shown} stack={stack} setStack={setStack} by={by} setBy={setBy} onCalls={onCalls} onProviders={onProviders && (() => onProviders({ range, custom, compare, now }))} />}
      <Budgets />
    </div>
  );
}

/** `of`: what the figures are by, which until new ones are in can differ from what is picked. */
function Body({ d, of, stack, setStack, by, setBy, onCalls, onProviders }: { d: UsageSummary; of: { stack: "pipeline" | "model"; by: UsageBy }; stack: "pipeline" | "model"; setStack(v: "pipeline" | "model"): void; by: UsageBy; setBy(v: UsageBy): void; onCalls?(): void; onProviders?(): void }) {
  // Spend by project is offered once there are projects to compare (not while showing just one).
  const scope = useProject();
  const pipelineName = usePipelineNames();
  const projects = scope.projects.length > 0 && (!scope.id || by === "project");
  const t = d.totals;
  const c = d.compare?.totals;
  return (
    <>
      <div className="stat-row" data-testid="usage-totals">
        <Stat label="Cost" value={money(t.cost)} cur={t.cost} prev={c?.cost} lowerIsBetter note={t.apiEquivalent > 0 ? `${money(t.apiEquivalent)} API-equivalent` : undefined} />
        <Stat label="Tokens" value={tokens(t.tokens)} cur={t.tokens} prev={c?.tokens} />
        <Stat label="AI calls" value={String(t.runs)} cur={t.runs} prev={c?.runs} note={t.unknownCost ? `${t.unknownCost} with cost unknown` : undefined} />
        <Stat label="Average per call" value={money(t.avgCost)} cur={t.avgCost} prev={c?.avgCost} lowerIsBetter />
        <Stat label="Median per call" value={money(t.medianCost)} cur={t.medianCost} prev={c?.medianCost} lowerIsBetter />
        <Stat label="Per completed item" value={t.costPerCompleted === null ? "—" : money(t.costPerCompleted)} cur={t.costPerCompleted ?? undefined} prev={c?.costPerCompleted ?? undefined} lowerIsBetter note={`${t.completed} completed`} />
      </div>

      <div className="spend-charts">
        <section className="card">
          <div className="row">
            <h2 style={{ margin: 0 }}>Cost over time</h2>
            <span className="grow" />
            <label className="small">
              Stack by{" "}
              <select value={stack} onChange={(e) => setStack(e.target.value as "pipeline" | "model")}>
                <option value="pipeline">pipeline</option>
                <option value="model">model</option>
              </select>
            </label>
          </div>
          <Chart s={d.series} pipelines={of.stack === "pipeline"} format={(v, digits) => money(v, digits)} aria="Cost over time" empty="No cost recorded in this range." />
        </section>
        {d.providers && <ProviderChart report={d.providers} onSee={onProviders} />}
      </div>

      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Breakdown</h2>
          <span className="grow" />
          <label className="small">
            By{" "}
            <select value={by} onChange={(e) => setBy(e.target.value as UsageBy)}>
              {([...(projects ? (["project"] as const) : []), "pipeline", "worker", "model", "task", "provider", "failover"] as const).map((b) => (
                <option key={b} value={b}>
                  {b === "worker" ? "step" : b}
                </option>
              ))}
            </select>
          </label>
        </div>
        {!d.breakdown.length ? (
          <Empty>No AI calls in this range.</Empty>
        ) : (
          <table className="list spend-table" data-testid="usage-breakdown">
            <thead>
              <tr>
                <th>{of.by}</th>
                <th className="num">Cost</th>
                <th className="num">API-equivalent</th>
                <th className="num">Tokens</th>
                <th className="num">AI calls</th>
                <th className="num">Average</th>
                <th className="num">Cost unknown</th>
              </tr>
            </thead>
            <tbody>
              {d.breakdown.map((b) => (
                <tr key={b.key}>
                  <td className="key">
                    {(b.label ?? (of.by === "pipeline" ? pipelineName(b.key) : b.key)) || <span className="dim">(none)</span>}
                    {of.by === "pipeline" && <ProjectTag pipeline={b.key} />}
                  </td>
                  <td className="num">
                    {money(b.cost)}
                    <CellTrend cur={b.cost} prev={b.prev?.cost} compared={b.prev !== undefined} lowerIsBetter fmt={money} testId={`usage-cost-trend-${b.key}`} />
                  </td>
                  <td className="num dim">{b.apiEquivalent ? money(b.apiEquivalent) : ""}</td>
                  <td className="num">{tokens(b.tokens)}</td>
                  <td className="num">
                    {b.runs}
                    <CellTrend cur={b.runs} prev={b.prev?.runs} compared={b.prev !== undefined} fmt={String} testId={`usage-runs-trend-${b.key}`} />
                  </td>
                  <td className="num">
                    {money(b.avgCost)}
                    <CellTrend cur={b.avgCost} prev={b.prev?.avgCost} compared={b.prev !== undefined} lowerIsBetter fmt={money} testId={`usage-avg-trend-${b.key}`} />
                  </td>
                  <td className="num">{b.unknownCost ? <span className="warn">{b.unknownCost}</span> : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="dim small">
          API-equivalent is what a subscription's usage would cost at API prices; it isn't billed. Calls with cost unknown have no price set (Settings → AI → Accounts &amp; models).
          {onCalls && (
            <>
              {" "}
              <button className="link" onClick={onCalls} data-testid="spend-see-calls">
                See every AI call
              </button>
            </>
          )}
        </p>
      </section>
    </>
  );
}

interface BudgetRow {
  id: string;
  scope: "app" | "project" | "pipeline" | "provider";
  target?: string;
  period: "day" | "week" | "month";
  limitUsd: number;
  enabled: boolean;
  spent: number;
  resetsAt: number;
  state: "ok" | "warn" | "over" | "off";
  text: string;
}

/**
 * Where each budget stands this period (read only; they are edited in Settings → Budgets). With a
 * project chosen: its own budgets and its pipelines' only (the whole app's, the providers' and other
 * projects' are in Settings → Budgets).
 */
function Budgets() {
  const nav = useNav();
  const project = useProject();
  const pipelineName = usePipelineNames();
  const b = useCall<{ budgets: BudgetRow[] }>("budgets.list", {}, ["config.changed", "app.ready", "work.changed"]);
  if (!b.data) return null;
  const own = (x: BudgetRow) => (x.scope === "project" ? x.target === project.id : x.scope === "pipeline" && project.has(x.target));
  const all = b.data.budgets.filter((x) => x.enabled);
  const on = project.id ? all.filter(own) : all;
  const what = (x: BudgetRow) => (x.scope === "app" ? "Whole app" : x.scope === "project" ? `Project ${project.projects.find((p) => p.id === x.target)?.name ?? x.target}` : x.scope === "pipeline" ? pipelineName(x.target) : (x.target ?? ""));
  return (
    <section className="card" data-testid="spend-budgets">
      <div className="row">
        <h2 style={{ margin: 0 }}>Budgets</h2>
        <span className="grow" />
        <button className="link" onClick={() => nav.go("settings", { tab: "budgets" })}>
          {on.length ? "Edit budgets" : "Set a budget"}
        </button>
      </div>
      {!on.length ? (
        <p className="dim small">{project.id ? `No budget is on for ${project.name}.` : "No budget is on."} A budget makes new AI work wait once its limit is reached.</p>
      ) : (
        <div className="spend-budgets">
          {on.map((x) => {
            const pct = x.limitUsd > 0 ? Math.min(100, (x.spent / x.limitUsd) * 100) : 0;
            return (
              <div key={x.id} className="spend-budget" title={`${x.text}; resets ${new Date(x.resetsAt).toLocaleString()}`}>
                <div className="row small">
                  <span>
                    {x.scope === "provider" ? <span className="mono">{x.target}</span> : what(x)}, per {x.period}
                    {x.scope === "pipeline" && <ProjectTag pipeline={x.target} />}
                  </span>
                  <span className="grow" />
                  <span className={cls("mono", x.state === "over" ? "bad" : x.state === "warn" ? "warn-text" : "dim")}>
                    {money(x.spent)} of {money(x.limitUsd)}
                  </span>
                </div>
                <div className="meter" role="progressbar" aria-label={`${what(x)} per ${x.period}`} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
                  <div className={`fill ${x.state}`} style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
