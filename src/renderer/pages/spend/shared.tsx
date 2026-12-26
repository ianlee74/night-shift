import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { Empty, Toggle, TrendArrow } from "../../components";
import { trendOf } from "../../../shared/trend";
import { cls, useCall } from "../../lib";
import { ProjectTag } from "../home/ProjectNote";
import { axis, chartWidth, labelStep } from "./chart-size";
import type { Range } from "./range";
import "./spend.css";

/** What Spend's Summary, AI providers and API usage tabs share: the range bar, a figure tile and the stacked chart. */

export { isoDay, lastTwoWeeks, rangeOf, type Range } from "./range";
export const RANGES: { id: Range; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "month", label: "This month" },
  { id: "custom", label: "Custom" },
];

/** What a tab's range bar is set to, so another tab can open on the same window. */
export interface RangeState {
  range: Range;
  custom: { from: string; to: string };
  compare: boolean;
  /** When the range was chosen: the range ends here. */
  now: number;
}

/** Names pipelines by their id; one that's gone keeps its id. */
export function usePipelineNames(): (id: string | null | undefined) => string {
  const list = useCall<{ id: string; name: string }[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const names = useMemo(() => new Map((list.data ?? []).map((p) => [p.id, p.name])), [list.data]);
  return (id) => (id ? (names.get(id) ?? id) : "");
}

/** The range chips, Custom dates, Compare to previous, Refresh and Export CSV. */
export function RangeBar({
  range,
  setRange,
  custom,
  setCustom,
  compare,
  setCompare,
  refresh,
  onExport,
  canExport,
}: {
  range: Range;
  setRange(r: Range): void;
  custom: { from: string; to: string };
  setCustom(c: { from: string; to: string }): void;
  compare: boolean;
  setCompare(v: boolean): void;
  refresh(): void;
  onExport(): void;
  canExport: boolean;
}) {
  return (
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
              refresh();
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
      <button onClick={refresh}>Refresh</button>
      <button onClick={onExport} disabled={!canExport}>
        Export CSV
      </button>
    </section>
  );
}

export function Stat({ label, value, cur, prev, note, lowerIsBetter }: { label: string; value: string; cur?: number; prev?: number; note?: string; lowerIsBetter?: boolean }) {
  let delta: string | null = null;
  let tone: "good" | "bad" | null = null;
  const t = trendOf(cur, prev, { lowerIsBetter });
  if (t) {
    // Nothing to compare with is neither better nor worse.
    tone = t.pct === null ? null : t.tone;
    if (t.dir === "flat") delta = "no change";
    else if (t.pct === null) delta = "new";
    else delta = `${t.dir === "up" ? "▲" : "▼"} ${Math.abs(t.pct).toFixed(Math.abs(t.pct) < 10 ? 1 : 0)}% vs previous`;
  }
  return (
    <div className="stat">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {delta && <div className={cls("delta", tone && "trend", tone)}>{delta}</div>}
      {note && <div className="delta">{note}</div>}
    </div>
  );
}

/** A breakdown cell's trend against the same key in the comparison range: an arrow, or a dim "new" when the key wasn't there. */
export function CellTrend({ cur, prev, compared, lowerIsBetter, fmt, testId }: { cur: number; prev: number | undefined; compared: boolean; lowerIsBetter?: boolean; fmt: (n: number) => string; testId?: string }) {
  if (!compared) return null;
  if (prev === undefined) return <span className="dim small trend" title="Not in the previous range" data-testid={testId}>new</span>;
  return (
    <TrendArrow
      cur={cur}
      prev={prev}
      lowerIsBetter={lowerIsBetter}
      flatBelowPct={1}
      testId={testId}
      title={(t) => (t.pct === null ? `Up from ${fmt(prev)} in the previous range` : `${t.dir === "up" ? "Up" : "Down"} ${Math.abs(t.pct).toFixed(Math.abs(t.pct) < 10 ? 1 : 0)}% vs previous range (${fmt(prev)} → ${fmt(cur)})`)}
    />
  );
}

const color = (k: string, i: number) => (k === "other" ? "var(--series-other)" : `var(--series-${(i % 6) + 1})`);

export interface ChartSeries {
  bucket: "hour" | "day";
  keys: string[];
  points: { start: number; values: Record<string, number>; failed?: number }[];
}

/**
 * Stacked bars per bucket (inline SVG), with a hover readout and a legend, or the same figures as a
 * table (Show as table), which the keyboard and a screen reader can go through. `pipelines`: the keys
 * are pipelines, so they are named, with each one's project. `whole`: the values are counts. `format` writes a value (`digits`: decimals for
 * the axis). `labelOf` names a key in the legend and readout. It is drawn at the width it has, so
 * the text keeps its size in a narrow card.
 */
export function Chart({
  s,
  pipelines,
  whole,
  format,
  aria,
  empty,
  labelOf,
  tipExtra,
}: {
  s: ChartSeries;
  pipelines?: boolean;
  whole?: boolean;
  format: (v: number, digits?: number) => string;
  aria: string;
  empty: string;
  labelOf?: (k: string) => string;
  tipExtra?: (p: ChartSeries["points"][number]) => ReactNode;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const pipelineName = usePipelineNames();
  // The wrapper is only there once there is something to draw, so it's kept in state to be measured then.
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [measured, setMeasured] = useState(0);
  useLayoutEffect(() => {
    if (!box) return;
    const read = () => setMeasured(box.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);
  const W = chartWidth(measured);
  const H = 220;
  const L = 52;
  const B = 22;
  const T = 8;
  const n = s.points.length;
  const totals = s.points.map((p) => s.keys.reduce((a, k) => a + (p.values[k] ?? 0), 0));
  const { ticks, top: max, digits } = axis(Math.max(0, ...totals), whole);
  if (!n || totals.every((x) => x === 0)) return <Empty>{empty}</Empty>;
  const name = labelOf ?? ((k: string) => (pipelines && k !== "other" ? pipelineName(k) : k));
  const bw = (W - L - 4) / n;
  const barW = Math.max(1, Math.min(36, bw - 3));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const fmtX = (t: number) => (s.bucket === "hour" ? new Date(t).toLocaleTimeString(undefined, { hour: "numeric" }) : new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
  const labelEvery = labelStep(n, W);
  const h = hover !== null ? s.points[hover] : null;
  const longX = (t: number) => (s.bucket === "hour" ? new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric" }) : new Date(t).toLocaleDateString());
  const swap = (
    <button className="link small" aria-pressed={table} onClick={() => setTable(!table)} data-testid="chart-as-table">
      {table ? "Show as chart" : "Show as table"}
    </button>
  );
  if (table)
    return (
      <div ref={setBox}>
        <div className="chart-table" tabIndex={0} role="region" aria-label={aria}>
          <table className="list spend-table">
            <thead>
              <tr>
                <th scope="col">{s.bucket === "hour" ? "Hour" : "Day"}</th>
                <th scope="col" className="num">
                  Total
                </th>
                {s.keys.map((k) => (
                  <th key={k} scope="col" className="num">
                    {name(k) || "(none)"}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.points.map((p, i) => (
                <tr key={p.start}>
                  <th scope="row">{longX(p.start)}</th>
                  <td className="num">
                    {format(totals[i]!)}
                    {tipExtra?.(p)}
                  </td>
                  {s.keys.map((k) => (
                    <td key={k} className="num">
                      {p.values[k] ? format(p.values[k]) : ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {swap}
      </div>
    );
  return (
    <div ref={setBox}>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} onMouseLeave={() => setHover(null)}>
        {ticks.map((v) => (
          <g key={v}>
            <line className={v === 0 ? "baseline" : "gridline"} x1={L} x2={W} y1={y(v)} y2={y(v)} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end">
              {format(v, digits)}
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
                <title>{`${fmtX(p.start)}: ${format(totals[i]!)}`}</title>
              </rect>
            </g>
          );
        })}
      </svg>
      <div className="chart-tip" aria-live="polite">
        {h ? (
          <>
            <b>{longX(h.start)}</b>
            {": "}
            {format(totals[hover!]!)} ·{" "}
            {s.keys
              .filter((k) => (h.values[k] ?? 0) > 0)
              .map((k) => `${name(k)} ${format(h.values[k]!)}`)
              .join(" · ")}
            {tipExtra?.(h)}
          </>
        ) : (
          <span className="dim">Hover a bar for its figures.</span>
        )}
      </div>
      <div className="legend">
        {s.keys.map((k, i) => (
          <span key={k}>
            <span className="sw" style={{ background: color(k, i) }} />
            {name(k) || "(none)"}
            {pipelines && <ProjectTag pipeline={k} />}
          </span>
        ))}
      </div>
      {swap}
    </div>
  );
}
