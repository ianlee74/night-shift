// Helpers for showing usage-limit readings, shared by the CLI and the app.

export interface LimitWin {
  kind: "five_hour" | "weekly" | "weekly_model" | "credit" | "other";
  label?: string;
  usedPct?: number;
  /** Prepaid credit left, in dollars (kind "credit"). */
  remainingUsd?: number;
  /** The account's usual top-off, in dollars (kind "credit"). */
  topOffUsd?: number;
  resetsAt?: string;
  state: "ok" | "warning" | "limited";
}

export interface LimitsEntry {
  name: string;
  type: string;
  kind: "subscription" | "api" | "prepaid" | "unknown";
  at?: number;
  windows: LimitWin[];
  pausedUntil?: string;
}

export const LIMITS_HELP = "Numbers come from Claude Code / Codex while they run. Night Shift doesn't ask the vendor between runs, as that uses quota.";

export const CREDIT_HELP = "Credit left is read from TypeSafe with each status check (every few minutes), as a share of the account's Top-off amount.";

export type Tone = "green" | "amber" | "red" | "black";

export function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

/** A credit window from the dollars left and the top-off: used% is rounded and clamped to 0-100. */
export function creditWindow(remainingUsd: number, topOffUsd: number): LimitWin {
  const top = topOffUsd > 0 ? topOffUsd : 25;
  const usedPct = Math.min(100, Math.max(0, Math.round(100 - (remainingUsd / top) * 100)));
  return remainingUsd <= 0 ? { kind: "credit", remainingUsd, topOffUsd: top, usedPct: 100, state: "limited" } : { kind: "credit", remainingUsd, topOffUsd: top, usedPct, state: "ok" };
}

export function windowName(w: LimitWin): string {
  if (w.kind === "credit") return "credit";
  if (w.kind === "five_hour") return "5-hour";
  if (w.kind === "weekly") return "weekly";
  if (w.kind === "weekly_model") return `weekly ${w.label ?? "model"}`;
  return w.label ?? "other";
}

/** green under 70%, amber from 70% or a warning, red from 90%, black when the limit is reached. */
export function windowTone(w: LimitWin): Tone {
  if (w.state === "limited" || (w.usedPct ?? 0) >= 100) return "black";
  if ((w.usedPct ?? 0) >= 90) return "red";
  if (w.state === "warning" || (w.usedPct ?? 0) >= 70) return "amber";
  return "green";
}

const TONES: Tone[] = ["green", "amber", "red", "black"];
export function worstTone(ws: LimitWin[]): Tone {
  return ws.reduce<Tone>((t, w) => (TONES.indexOf(windowTone(w)) > TONES.indexOf(t) ? windowTone(w) : t), "green");
}

export function clock(iso: string | number, now = Date.now()): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date(now).toDateString();
  const t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return sameDay ? t : `${d.toLocaleDateString([], { weekday: "short" })} ${t}`;
}

export function relative(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso) - now;
  if (!(ms > 0)) return "now";
  const m = Math.round(ms / 60000);
  if (m < 60) return `in ${m} m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `in ${h} h ${m % 60} m`;
  return `in ${Math.round(h / 24)} d`;
}

/** When every account is paused (each has a `pausedUntil` after now): the earliest end and the account count. Otherwise null. */
export function allPaused(entries: Record<string, LimitsEntry>, now = Date.now()): { until: string; count: number } | null {
  const list = Object.values(entries);
  if (!list.length) return null;
  let first: number | null = null;
  for (const e of list) {
    const t = e.pausedUntil ? Date.parse(e.pausedUntil) : NaN;
    if (!(t > now)) return null;
    if (first === null || t < first) first = t;
  }
  return first === null ? null : { until: new Date(first).toISOString(), count: list.length };
}

/** A live countdown: "h:mm:ss" under 24 hours, "{d} d {h} h" from then on. */
export function countdown(ms: number): string {
  if (!(ms > 0)) return "0:00:00";
  const s = Math.floor(ms / 1000);
  const day = 86400;
  if (s >= day) return `${Math.floor(s / day)} d ${Math.floor((s % day) / 3600)} h`;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(s / 3600)}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

/** What one window says, as text: "5-hour 62% (resets 15:00)", "weekly near the limit", "5-hour limited until 15:00". */
export function windowText(w: LimitWin): string {
  if (w.kind === "credit") {
    if (w.state === "limited" || (w.remainingUsd ?? 1) <= 0) return "credit used up";
    return `credit ${usd(w.remainingUsd ?? 0)} left${w.topOffUsd ? ` of $${w.topOffUsd}` : ""}${w.usedPct !== undefined ? ` (${w.usedPct}% used)` : ""}`;
  }
  const resets = w.resetsAt ? clock(w.resetsAt) : "";
  if (w.usedPct !== undefined && w.state !== "limited") return `${windowName(w)} ${w.usedPct}%${resets ? ` (resets ${resets})` : ""}`;
  if (w.state === "limited") return `${windowName(w)} limited${resets ? ` until ${resets}` : ""}`;
  return `${windowName(w)} ${w.state === "warning" ? "near the limit" : "OK"}${resets ? ` (resets ${resets})` : ""}`;
}

export function limitsLine(id: string, e: LimitsEntry): string {
  if (e.kind === "api") return `${id}: no 5-hour or weekly limits (pay as you go)`;
  if (e.kind === "prepaid") {
    if (!e.windows.length) return `${id}: no credit reading yet; shown after the next status check`;
    return `${id}: ${e.windows.map(windowText).join(", ")}${e.at ? `, as of ${clock(e.at)}` : ""}`;
  }
  const paused = e.pausedUntil ? `; paused until ${clock(e.pausedUntil)}` : "";
  if (!e.windows.length) return `${id}: no reading yet; shown after the next agent run${paused}`;
  return `${id}: ${e.windows.map(windowText).join(", ")}${e.at ? `, as of ${clock(e.at)}` : ""}${paused}`;
}

/** The 5-hour and weekly windows of an account, for compact views. */
export function mainWindows(e: LimitsEntry): { five?: LimitWin; week?: LimitWin; others: LimitWin[] } {
  return { five: e.windows.find((w) => w.kind === "five_hour"), week: e.windows.find((w) => w.kind === "weekly"), others: e.windows.filter((w) => w.kind !== "five_hour" && w.kind !== "weekly") };
}

/** How used an account is, for ordering (limited counts as 100). */
export function usedScore(e: LimitsEntry): number {
  return Math.max(0, ...e.windows.map((w) => (w.state === "limited" ? 100 : (w.usedPct ?? (w.state === "warning" ? 70 : 0)))));
}
