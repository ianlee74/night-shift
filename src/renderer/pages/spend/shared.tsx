import { useLayoutEffect, useState, type ReactNode } from "react";
import { Empty, Toggle, TrendArrow } from "../../components";
import { trendOf } from "../../../shared/trend";
import { cls } from "../../lib";
import { ProjectTag } from "../home/ProjectNote";
import { chartWidth, labelStep } from "./chart-size";
import "./spend.css";

/** What Spend's Summary, AI providers and API usage tabs share: the range bar, a figure tile and the stacked chart. */

export type Range = "today" | "7d" | "30d" | "month" | "custom";
export const RANGES: { id: Range; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "month", label: "This month" },
  { id: "custom", label: "Custom" },
];
export const DAY = 86_400_000;

/** What a tab's range bar is set to, so another tab can open on the same window. */
export interface RangeState {
  range: Range;
  custom: { from: string; to: string };
  compare: boolean;
  /** When the range was chosen: the range ends here. */
  now: number;
}

const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
export const isoDay = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const parseDay = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1).getTime();
};

export function rangeOf(r: Range, custom: { from: string; to: string }, now: number) {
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
    tone = t.tone;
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

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

export interface ChartSeries {
  bucket: "hour" | "day";
  keys: string[];
  points: { start: number; values: Record<string, number>; failed?: number }[];
}

/**
 * Stacked bars per bucket (inline SVG), with a hover readout and a legend. `pipelines`: the keys are
 * pipelines, so the legend names each one's project. `format` writes a value (`digits`: decimals for
 * the axis). `labelOf` names a key in the legend and readout. It is drawn at the width it has, so
 * the text keeps its size in a narrow card.
 */
export function Chart({
  s,
  pipelines,
  format,
  aria,
  empty,
  labelOf,
  tipExtra,
}: {
  s: ChartSeries;
  pipelines?: boolean;
  format: (v: number, digits?: number) => string;
  aria: string;
  empty: string;
  labelOf?: (k: string) => string;
  tipExtra?: (p: ChartSeries["points"][number]) => ReactNode;
}) {
  const [hover, setHover] = useState<number | null>(null);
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
  const max = niceMax(Math.max(0, ...totals));
  if (!n || totals.every((x) => x === 0)) return <Empty>{empty}</Empty>;
  const name = labelOf ?? ((k: string) => k);
  const bw = (W - L - 4) / n;
  const barW = Math.max(1, Math.min(36, bw - 3));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const fmtX = (t: number) => (s.bucket === "hour" ? new Date(t).toLocaleTimeString(undefined, { hour: "numeric" }) : new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
  const labelEvery = labelStep(n, W);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const h = hover !== null ? s.points[hover] : null;
  return (
    <div ref={setBox}>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} onMouseLeave={() => setHover(null)}>
        {ticks.map((v) => (
          <g key={v}>
            <line className={v === 0 ? "baseline" : "gridline"} x1={L} x2={W} y1={y(v)} y2={y(v)} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end">
              {format(v, Math.min(4, Math.max(0, Math.ceil(-Math.log10(max / 4)))))}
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
            <b>
              {s.bucket === "hour" ? new Date(h.start).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric" }) : new Date(h.start).toLocaleDateString()}
            </b>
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
    </div>
  );
}
