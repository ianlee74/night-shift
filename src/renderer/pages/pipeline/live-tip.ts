import type { LiveItem } from "./types.js";

/** Tone class for each Live pill status: running green, waiting pulsing green, paused and need-you amber. */
export const PILL_TONE: Record<string, string | undefined> = {
  running: "run",
  ready: "wait",
  paused: "warn",
  needs_you: "warn",
  joined: undefined,
};

/** Tooltip for a Live pill: its own text, then the items behind it (one per line). */
export function pillTip(label: string, list?: { items: LiveItem[]; more: number }): string {
  if (!list || (!list.items?.length && !list.more)) return label;
  const lines = (list.items ?? []).map((i) => `#${i.id} ${i.title}${i.n > 1 ? ` ×${i.n}` : ""}`);
  if (list.more > 0) lines.push(`and ${list.more} more`);
  return [`${label}:`, ...lines].join("\n");
}
