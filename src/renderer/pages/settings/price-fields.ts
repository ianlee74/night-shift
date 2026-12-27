/**
 * A model's price as the boxes in its row hold it (text), and back: base rates, image, and the
 * long-context rates ("lc." keys). No React, so tests can use it.
 */

export const PRICE_KEYS = [
  { k: "input", label: "In" },
  { k: "output", label: "Out" },
  { k: "cacheRead", label: "Cache read" },
  { k: "cacheWrite", label: "Cache write" },
  { k: "image", label: "Image" },
] as const;
type PriceKey = (typeof PRICE_KEYS)[number]["k"];
export const LC_KEYS = [
  { k: "above", label: "Prompt over (tokens)" },
  { k: "input", label: "In" },
  { k: "output", label: "Out" },
  { k: "cacheRead", label: "Cache read" },
  { k: "cacheWrite", label: "Cache write" },
] as const;
type Price = Partial<Record<PriceKey, number>> & { longContext?: Partial<Record<(typeof LC_KEYS)[number]["k"], number>> };

const str = (v: number | undefined) => (v !== undefined ? String(v) : "");
const num = (s: string | undefined) => (s !== undefined && s !== "" && Number.isFinite(Number(s)) && Number(s) >= 0 ? Number(s) : undefined);

export function fieldsOf(p: Price | undefined): Record<string, string> {
  const f: Record<string, string> = {};
  for (const { k } of PRICE_KEYS) f[k] = str(p?.[k]);
  for (const { k } of LC_KEYS) f[`lc.${k}`] = str(p?.longContext?.[k]);
  return f;
}

/** The price the boxes say, or null when they say none. */
export function priceOf(f: Record<string, string>): Price | null {
  const p: Price = {};
  for (const { k } of PRICE_KEYS) if (num(f[k]) !== undefined) p[k] = num(f[k]);
  const above = num(f["lc.above"]);
  const rates = Object.fromEntries(LC_KEYS.filter(({ k }) => k !== "above" && num(f[`lc.${k}`]) !== undefined).map(({ k }) => [k, num(f[`lc.${k}`])!]));
  if (above && Object.keys(rates).length) p.longContext = { above, ...rates };
  return Object.keys(p).length ? p : null;
}
