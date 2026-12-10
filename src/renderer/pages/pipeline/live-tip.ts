import type { LiveItem } from "./types.js";

/** Tooltip for a Live pill: its own text, then the items behind it (one per line). */
export function pillTip(label: string, list?: { items: LiveItem[]; more: number }): string {
  if (!list || (!list.items?.length && !list.more)) return label;
  const lines = (list.items ?? []).map((i) => `#${i.id} ${i.title}${i.n > 1 ? ` ×${i.n}` : ""}`);
  if (list.more > 0) lines.push(`and ${list.more} more`);
  return [`${label}:`, ...lines].join("\n");
}
