/** The fields of a listed model these use (ModelInfoLite in components.tsx); kept here so tests can load this file. */
interface ModelInfoLite {
  id: string;
  aliasOf?: string;
  family?: string;
  priceFrom?: string;
  priceAt?: number;
}

/** Settings → AI → Accounts & models: the models table's rows and the Refresh note (no React, so tests can use them). */

export type Row<M extends ModelInfoLite = ModelInfoLite> = { kind: "model"; m: M; version?: string; pointedBy?: string[] } | { kind: "versions"; family: string; count: number };

/**
 * The models table's rows: each alias (`opus`), then after a family's last alias a "Show versions"
 * row and that family's versions (`version` set: shown only while the family is open). Models of no
 * aliased family come as they are.
 */
export function modelRows<M extends ModelInfoLite>(ms: M[]): Row<M>[] {
  const aliased = new Set(ms.flatMap((m) => (m.aliasOf && m.family ? [m.family] : [])));
  const lastAlias = new Map<string, string>();
  for (const m of ms) if (m.aliasOf && m.family) lastAlias.set(m.family, m.id);
  const out: Row<M>[] = [];
  for (const m of ms) {
    if (!m.aliasOf && m.family && aliased.has(m.family)) continue;
    out.push({ kind: "model", m });
    const f = m.family;
    if (!f || lastAlias.get(f) !== m.id) continue;
    const vs = ms.filter((v) => !v.aliasOf && v.family === f);
    if (!vs.length) continue;
    out.push({ kind: "versions", family: f, count: vs.length });
    for (const v of vs) out.push({ kind: "model", m: v, version: f, pointedBy: ms.filter((a) => a.aliasOf === v.id).map((a) => a.id) });
  }
  return out;
}

export const day = (ms?: number) => (ms ? new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");

/**
 * What Refresh found, for the line under the button: nothing when it failed outright (its error
 * shows instead); a note when the vendor couldn't be reached and the old list is shown.
 */
export function refreshNote(r: { models: ModelInfoLite[]; error?: string; listedAt?: number | null } | undefined, started: number, name = "it"): string {
  if (!r || r.error) return "";
  if (typeof r.listedAt === "number" && r.listedAt < started) return `Couldn't list ${name}'s models again (Night Shift's log says why); showing the list from ${day(r.listedAt)}.`;
  const ms = r.models;
  if (!ms.length) return "It lists no models.";
  const from = (k: string) => ms.filter((m) => m.priceFrom === k).length;
  const own = from("owner");
  const mine = own ? ` ${own} ${own === 1 ? "price is" : "prices are"} yours and kept (Edit → Use the vendor's price to drop ${own === 1 ? "it" : "them"}).` : "";
  if (from("vendor")) return `Prices read from the vendor's price page just now.${mine}`;
  if (from("earlier")) return `Couldn't read the vendor's price page; kept the prices read on ${day(ms.find((m) => m.priceFrom === "earlier")?.priceAt)}.${mine}`;
  if (from("built-in")) return `Couldn't read the vendor's price page; using Night Shift's own copy of its prices.${mine}`;
  return own ? `The vendor publishes no prices Night Shift can read.${mine}` : "Models listed. The vendor publishes no prices Night Shift can read: set them with Edit.";
}


