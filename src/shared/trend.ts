/** Which way a figure moved, by how much, and whether that is good or bad. */
export interface TrendInfo {
  dir: "up" | "down" | "flat";
  /** Percent change; null when the previous value was 0 and the current one isn't ("new"). */
  pct: number | null;
  /** Only set when lower is better: down is good, up is bad. Flat is never coloured. */
  tone: "good" | "bad" | null;
}

export function trendOf(
  cur: number | null | undefined,
  prev: number | null | undefined,
  o: { lowerIsBetter?: boolean; flatBelowPct?: number } = {},
): TrendInfo | null {
  if (typeof cur !== "number" || typeof prev !== "number" || !Number.isFinite(cur) || !Number.isFinite(prev)) return null;
  const toneOf = (dir: "up" | "down" | "flat"): TrendInfo["tone"] => (!o.lowerIsBetter || dir === "flat" ? null : dir === "down" ? "good" : "bad");
  if (prev === 0) {
    if (cur === 0) return { dir: "flat", pct: 0, tone: null };
    const dir = cur > 0 ? "up" : "down";
    return { dir, pct: null, tone: toneOf(dir) };
  }
  const pct = ((cur - prev) / Math.abs(prev)) * 100;
  if (cur === prev || Math.abs(pct) < (o.flatBelowPct ?? 0)) return { dir: "flat", pct, tone: null };
  const dir = cur > prev ? "up" : "down";
  return { dir, pct, tone: toneOf(dir) };
}
