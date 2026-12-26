/** Text helpers shared by `ns` commands and the `ns run` dashboard. */

/** 90 → "1m 30s", 7200 → "2h". */
export function dur(sec: number): string {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = Math.round(sec % 60);
  return [h && `${h}h`, m && `${m}m`, (!h && x) || (!h && !m) ? `${x}s` : ""].filter(Boolean).join(" ");
}

/** Escape codes and other control characters (all but a new line and a tab), and marks that turn text around. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;

/**
 * An answer with those taken out of every text in it, for showing in a terminal. A title comes from
 * outside: with an escape code in it, it could clear the screen, rename the window or fake a line.
 */
export function plain<T>(v: T): T {
  if (typeof v === "string") return v.replace(/\r\n/g, "\n").replace(CONTROL, " ") as T;
  if (Array.isArray(v)) return v.map(plain) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [plain(k), plain(x)])) as T;
  return v;
}

export function table(rows: Record<string, unknown>[], cols: string[]): string {
  if (!rows.length) return "(none)";
  const cell = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)).replace(/\s+/g, " ").slice(0, 70);
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)));
  const line = (vals: string[]) => vals.map((v, i) => v.padEnd(w[i]!)).join("  ").trimEnd();
  return [line(cols), ...rows.map((r) => line(cols.map((c) => cell(r[c]))))].join("\n");
}
