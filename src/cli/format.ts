/** Text helpers shared by `ns` commands and the `ns run` dashboard. */

/** 90 → "1m 30s", 7200 → "2h". */
export function dur(sec: number): string {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = Math.round(sec % 60);
  return [h && `${h}h`, m && `${m}m`, (!h && x) || (!h && !m) ? `${x}s` : ""].filter(Boolean).join(" ");
}

export function table(rows: Record<string, unknown>[], cols: string[]): string {
  if (!rows.length) return "(none)";
  const cell = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)).replace(/\s+/g, " ").slice(0, 70);
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)));
  const line = (vals: string[]) => vals.map((v, i) => v.padEnd(w[i]!)).join("  ").trimEnd();
  return [line(cols), ...rows.map((r) => line(cols.map((c) => cell(r[c]))))].join("\n");
}
