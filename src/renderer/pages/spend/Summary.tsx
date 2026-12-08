import { useMemo, useState } from "react";
import type { UsageBy, UsageSummary } from "../../../shared/ui";
import { Empty, Err, Loading, Toggle } from "../../components";
import { cls, csv, download, money, tokens, useCall, useNav, useProject } from "../../lib";
import { ProjectTag } from "../home/ProjectNote";
import "./spend.css";

/**
 * Spend → Summary: cost and tokens over a range, compared with the range before it; cost over time
 * stacked by pipeline or model; a breakdown table; where each budget stands; CSV export. A "run"
 * is one AI call.
 */

type Range = "today" | "7d" | "30d" | "month" | "custom";
const RANGES: { id: Range; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "month", label: "This month" },
  { id: "custom", label: "Custom" },
];
const DAY = 86_400_000;

const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const isoDay = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const parseDay = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1).getTime();
};

function rangeOf(r: Range, custom: { from: string; to: string }, now: number) {
  if (r === "today") return { from: startOfDay(now), to: now };
  if (r === "7d") return { from: startOfDay(now) - 6 * DAY, to: now };
  if (r === "30d") return { from: startOfDay(now) - 29 * DAY, to: now };
  if (r === "month") {
    const d = new Date(now);
    return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), to: now };
  }
  const from = parseDay(custom.from);
  const to = parseDay(custom.to) + DAY; // the end day is included
  return { from, to: Math.max(from + 1, to) };
}

export function Summary({ onCalls }: { onCalls?(): void }) {
  const [range, setRange] = useState<Range>("7d");
  const [custom, setCustom] = useState(() => ({ from: isoDay(Date.now() - 13 * DAY), to: isoDay(Date.now()) }));
  const [compare, setCompare] = useState(true);
  const [stack, setStack] = useState<"pipeline" | "model">("pipeline");
  const [by, setBy] = useState<UsageBy>("pipeline");
  // The range is fixed when it's chosen, so live reloads keep the same window.
  const [now, setNow] = useState(() => Date.now());
  const { from, to } = useMemo(() => rangeOf(range, custom, now), [range, custom, now]);
  const project = useProject();
  const args = { from, to, by, stack, compare: compare ? "previous" : null, tzOffsetMin: -new Date().getTimezoneOffset(), project: project.id ?? undefined };
  const u = useCall<UsageSummary>("usage.summary", args, ["config.changed", "app.ready"]);

  const exportCsv = () => {
    if (!u.data) return;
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
      <section className="filters spend-bar">
        <div className="spend-chips" role="group" aria-label="Range">
          {RANGES.map((r) => (
            <button
              key={r.id}
              aria-pressed={range === r.id}
              className={cls("spend-chip", range === r.id && "on")}
              data-testid={`spend-range-${r.id}`}
              onClick={() => {
                setRange(r.id);
                setNow(Date.now());
              }}
            >
              {r.label}
            </button>
          ))}
        </div>
        {range === "custom" && (
          <>
            <label>
              From
              <input type="date" value={custom.from} onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })} />
            </label>
            <label>
              To
              <input type="date" value={custom.to} onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })} />
            </label>
          </>
        )}
        <Toggle on={compare} onChange={setCompare} label="Compare to previous" />
        <span className="grow" />
        <button onClick={() => setNow(Date.now())}>Refresh</button>
        <button onClick={exportCsv} disabled={!u.data}>
          Export CSV
        </button>
      </section>
      <Err error={u.error} />
      {!u.data ? <Loading /> : <Body d={u.data} stack={stack} setStack={setStack} by={by} setBy={setBy} onCalls={onCalls} />}
      <Budgets />
    </div>
  );
}

function Body({ d, stack, setStack, by, setBy, onCalls }: { d: UsageSummary; stack: "pipeline" | "model"; setStack(v: "pipeline" | "model"): void; by: UsageBy; setBy(v: UsageBy): void; onCalls?(): void }) {
  // Spend by project is offered once there are projects to compare (not while showing just one).
  const scope = useProject();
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
        <Chart s={d.series} pipelines={stack === "pipeline"} />
      </section>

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
                <th>{by}</th>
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
                    {b.key || <span className="dim">(none)</span>}
                    {by === "pipeline" && <ProjectTag pipeline={b.key} />}
                  </td>
                  <td className="num">{money(b.cost)}</td>
                  <td className="num dim">{b.apiEquivalent ? money(b.apiEquivalent) : ""}</td>
                  <td className="num">{tokens(b.tokens)}</td>
                  <td className="num">{b.runs}</td>
                  <td className="num">{money(b.avgCost)}</td>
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
  const b = useCall<{ budgets: BudgetRow[] }>("budgets.list", {}, ["config.changed", "app.ready", "work.changed"]);
  if (!b.data) return null;
  const own = (x: BudgetRow) => (x.scope === "project" ? x.target === project.id : x.scope === "pipeline" && project.has(x.target));
  const all = b.data.budgets.filter((x) => x.enabled);
  const on = project.id ? all.filter(own) : all;
  const what = (x: BudgetRow) => (x.scope === "app" ? "Whole app" : x.scope === "project" ? `Project ${project.projects.find((p) => p.id === x.target)?.name ?? x.target}` : (x.target ?? ""));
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
                    {x.scope === "app" || x.scope === "project" ? what(x) : <span className="mono">{x.target}</span>}, per {x.period}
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

function Stat({ label, value, cur, prev, note, lowerIsBetter }: { label: string; value: string; cur?: number; prev?: number; note?: string; lowerIsBetter?: boolean }) {
  let delta: string | null = null;
  if (prev !== undefined && cur !== undefined) {
    if (prev === 0) delta = cur === 0 ? "no change" : "new";
    else {
      const pct = ((cur - prev) / Math.abs(prev)) * 100;
      delta = `${pct >= 0 ? "▲" : "▼"} ${Math.abs(pct).toFixed(pct !== 0 && Math.abs(pct) < 10 ? 1 : 0)}% vs previous`;
    }
  }
  void lowerIsBetter;
  return (
    <div className="stat">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {delta && <div className="delta">{delta}</div>}
      {note && <div className="delta">{note}</div>}
    </div>
  );
}

const color = (k: string, i: number) => (k === "other" ? "var(--series-other)" : `var(--series-${(i % 6) + 1})`);

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** Stacked bars of cost per bucket (inline SVG), with a hover readout and a legend. `pipelines`: the keys are pipelines, so the legend names each one's project. */
function Chart({ s, pipelines }: { s: UsageSummary["series"]; pipelines?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 760;
  const H = 220;
  const L = 52;
  const B = 22;
  const T = 8;
  const n = s.points.length;
  const totals = s.points.map((p) => s.keys.reduce((a, k) => a + (p.values[k] ?? 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  if (!n || totals.every((x) => x === 0)) return <Empty>No cost recorded in this range.</Empty>;
  const bw = (W - L - 4) / n;
  const barW = Math.max(1, Math.min(36, bw - 3));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const fmtX = (t: number) => (s.bucket === "hour" ? new Date(t).toLocaleTimeString(undefined, { hour: "numeric" }) : new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
  const labelEvery = Math.max(1, Math.ceil(n / 10));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const h = hover !== null ? s.points[hover] : null;
  return (
    <div>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Cost over time" onMouseLeave={() => setHover(null)}>
        {ticks.map((v) => (
          <g key={v}>
            <line className={v === 0 ? "baseline" : "gridline"} x1={L} x2={W} y1={y(v)} y2={y(v)} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end">
              {money(v, Math.min(4, Math.max(0, Math.ceil(-Math.log10(max / 4)))))}
            </text>
          </g>
        ))}
        {s.points.map((p, i) => {
          const x = L + i * bw + (bw - barW) / 2;
          let acc = 0;
          return (
            <g key={p.start}>
              {s.keys.map((k, ki) => {
                const v = p.values[k] ?? 0;
                if (v <= 0) return null;
                const y0 = y(acc);
                acc += v;
                const y1 = y(acc);
                // A 2px surface gap between stacked segments.
                return <rect key={k} x={x} y={y1} width={barW} height={Math.max(0.5, y0 - y1 - (acc < totals[i]! ? 2 : 0))} rx={Math.min(2, barW / 4)} style={{ fill: color(k, ki) }} />;
              })}
              {i % labelEvery === 0 && (
                <text x={x + barW / 2} y={H - 6} textAnchor="middle">
                  {fmtX(p.start)}
                </text>
              )}
              <rect className="hit" x={L + i * bw} y={T} width={bw} height={H - T - B} onMouseEnter={() => setHover(i)}>
                <title>{`${fmtX(p.start)}: ${money(totals[i])}`}</title>
              </rect>
            </g>
          );
        })}
      </svg>
      <div className="chart-tip" aria-live="polite">
        {h ? (
          <>
            <b>
              {s.bucket === "hour" ? new Date(h.start).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric" }) : new Date(h.start).toLocaleDateString()}
            </b>
            {": "}
            {money(totals[hover!])} ·{" "}
            {s.keys
              .filter((k) => (h.values[k] ?? 0) > 0)
              .map((k) => `${k} ${money(h.values[k])}`)
              .join(" · ")}
          </>
        ) : (
          <span className="dim">Hover a bar for its figures.</span>
        )}
      </div>
      <div className="legend">
        {s.keys.map((k, i) => (
          <span key={k}>
            <span className="sw" style={{ background: color(k, i) }} />
            {k || "(none)"}
            {pipelines && <ProjectTag pipeline={k} />}
          </span>
        ))}
      </div>
    </div>
  );
}
