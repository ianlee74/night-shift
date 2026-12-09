import type { TriggerTimes } from "./types.js";

/** What the canvas shows above a trigger: the time left until its next check, or why there isn't one. */
export function countdown(t: TriggerTimes | undefined, o: { running: boolean; paused: boolean; now: number }): { text: string; tone: "on" | "warn" | "" } | null {
  if (!t) return null;
  if (!o.running) return { text: "stopped", tone: "" };
  if (o.paused) return { text: "paused", tone: "warn" };
  if (t.checking) return { text: "checking…", tone: "on" };
  if (t.held) return { text: "waiting for space", tone: "warn" };
  // A live connection hears about new work as it happens: its catch-up checks aren't worth a countdown.
  if (t.next === null || t.live) return null;
  const left = Math.ceil((t.next - o.now) / 1000);
  if (left <= 0) return { text: "checking soon", tone: "on" };
  return { text: `next check ${span(left)}`, tone: "" };
}

/** 59 → "0:59", 3725 → "1:02:05", 2 days and more → "2d 3h". */
export function span(sec: number) {
  const d = Math.floor(sec / 86_400);
  const h = Math.floor((sec % 86_400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  if (d >= 1) return `${d}d ${h}h`;
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
