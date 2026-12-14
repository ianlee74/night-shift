/** The reference people know a work item by in its source system (issue/PR number, release tag, ticket id). Shared by the host and the screens. */

export interface ItemRef {
  label: string;
  full: string;
  url?: string;
}

/** The number (or tag) people know an item by in its source; null when the source has none. */
export function itemRef(origin: { connector: string; ref: string; url?: string | null; data?: unknown }): ItemRef | null {
  const make = (label: string): ItemRef => ({ label, full: origin.ref, ...(origin.url ? { url: origin.url } : {}) });
  const d = origin.data && typeof origin.data === "object" ? (origin.data as Record<string, unknown>) : {};
  if (d.kind === "release" && typeof d.tag === "string" && d.tag) return make(d.tag);
  if (typeof d.number === "number" && Number.isFinite(d.number)) return make(`#${d.number}`);
  const m = /([#!]\d+)$/.exec(origin.ref);
  if (m) return make(m[1]!);
  if (/^\d+$/.test(origin.ref)) return make(`#${origin.ref}`);
  return null;
}

/** JSON.parse that gives undefined instead of throwing. */
export function safeJson(text: string | null | undefined): unknown {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

/** Normalises a typed reference: trim, lowercase, one leading "#" or "!" dropped. */
export function normRef(v: string): string {
  return v.trim().toLowerCase().replace(/^[#!]/, "");
}

/** "ref:<value>" as the WHOLE search text (trimmed, case-insensitive prefix) -> normalised value; anything else -> null. */
export function parseRefQuery(text: string): string | null {
  const m = /^ref:(.*)$/is.exec(text.trim());
  if (!m) return null;
  const v = normRef(m[1] ?? "");
  return v ? v : null;
}

/** Whether a ref string (origin or link) matches a normalised value (the same rules the store uses). */
export function refStringMatches(ref: string, tag: string | undefined, v: string): boolean {
  if (!v) return false;
  const r = (ref ?? "").toLowerCase();
  if (r === v) return true;
  if (/^\d+$/.test(v) && (r.endsWith(`#${v}`) || r.endsWith(`!${v}`))) return true;
  return !!tag && tag.toLowerCase() === v;
}

/** Items with the same source reference together (the Work view's Group by ref): groups in the order their newest item comes, oldest item first in a group; items without a reference stay where they are. */
export function groupByRef<T extends { id: number; ref?: { full?: string } | null }>(rows: T[]): T[] {
  const key = (w: T) => w.ref?.full?.toLowerCase() || null;
  const by = new Map<string, T[]>();
  for (const w of rows) {
    const k = key(w);
    if (k) by.set(k, [...(by.get(k) ?? []), w]);
  }
  const out: T[] = [];
  const done = new Set<string>();
  for (const w of rows) {
    const k = key(w);
    if (!k) out.push(w);
    else if (!done.has(k)) (done.add(k), out.push(...by.get(k)!.sort((a, b) => a.id - b.id)));
  }
  return out;
}
