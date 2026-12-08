import type { ModelInfo, Price } from "../sdk/index.js";

/**
 * Model prices read from the vendors' published price pages, for the provider modules' model
 * lists. The vendors' model endpoints carry no prices, so Refresh reads these pages instead.
 *
 * A reader returns nothing rather than a number it isn't sure of: a row it can't read is left out,
 * and a page it can't read at all gives `null`, so the provider falls back to its own copy (and the
 * core keeps the last prices it read).
 */

export const ANTHROPIC_PRICES_URL = "https://platform.claude.com/docs/en/about-claude/pricing.md";
export const TYPESAFE_MODELS_URL = "https://docs.typesafe.ai/go/models.md";

type PageFetch = (url: string) => Promise<string>;

const defaultFetch: PageFetch = async (url) => {
  // NIGHT_SHIFT_NO_PRICE_PAGES=1 (end-to-end tests, offline setups): never reach the web.
  if (process.env.NIGHT_SHIFT_NO_PRICE_PAGES) throw new Error("price pages are turned off (NIGHT_SHIFT_NO_PRICE_PAGES)");
  const r = await fetch(url, { signal: AbortSignal.timeout(8_000), headers: { accept: "text/markdown, text/plain" } });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.text();
};
let pageFetch: PageFetch = defaultFetch;

/** Recent reads, shared by every provider (two Claude accounts read the same page): 10 minutes, a failure 1. */
const recent = new Map<string, { at: number; text: Promise<string | null> }>();

/** For tests: where price pages come from (none: the web). Forgets recent reads. */
export function setPriceFetch(f?: PageFetch) {
  pageFetch = f ?? defaultFetch;
  recent.clear();
}

/** A page's text, or null when it can't be read (the reason goes to `log`). */
export async function readPage(url: string, log?: (msg: string) => void): Promise<string | null> {
  const hit = recent.get(url);
  if (hit && Date.now() - hit.at < 60_000) return hit.text;
  if (hit && Date.now() - hit.at < 600_000 && (await hit.text) !== null) return hit.text;
  const text = pageFetch(url).catch((e: Error) => {
    log?.(`couldn't read the price page ${url}: ${e.message}`);
    return null;
  });
  recent.set(url, { at: Date.now(), text });
  return text;
}

/** The cells of each row of the first Markdown table after `heading` (a line starting with it). */
export function tableAfter(md: string, heading: RegExp): string[][] {
  const lines = md.split(/\r?\n/);
  const at = lines.findIndex((l) => heading.test(l));
  if (at < 0) return [];
  const rows: string[][] = [];
  let started = false;
  for (const raw of lines.slice(at + 1)) {
    const l = raw.trim();
    if (!l.startsWith("|")) {
      if (started) break;
      if (/^#{1,6}\s/.test(l)) break;
      continue;
    }
    started = true;
    const cells = l
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c) || c === "")) continue;
    rows.push(cells);
  }
  return rows;
}

/** Text without links, footnote marks, code ticks or escapes. */
const plain = (s: string) =>
  s
    .replace(/<sup>.*?<\/sup>/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`/g, "")
    .replace(/\\(.)/g, "$1")
    .trim();

/** "$0.125 / MTok" → 0.125; anything else → undefined. */
export function dollarsPerMTok(cell: string): number | undefined {
  const m = /^\$\s*([\d,]*\.?\d+)\s*\/\s*MTok$/i.exec(plain(cell));
  if (!m) return undefined;
  const n = Number(m[1]!.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** One model on Anthropic's price page. */
export interface ClaudePrice {
  /** e.g. "Claude Opus 5.5". */
  name: string;
  /** e.g. "claude-opus-5-5". */
  id: string;
  /** e.g. "opus". */
  family: string;
  /** e.g. [5, 5]. */
  version: number[];
  price: Price;
}

/** "Claude Opus 5.5" → its id, family and version; null for a name that isn't of that form. */
export function claudeIdOf(name: string): { id: string; family: string; version: number[] } | null {
  const m = /^Claude ([A-Za-z]+) (\d+(?:\.\d+)?)$/.exec(name.trim());
  if (!m) return null;
  const family = m[1]!.toLowerCase();
  const version = m[2]!.split(".").map(Number);
  return { id: `claude-${family}-${version.join("-")}`, family, version };
}

/**
 * The "Model pricing" table of Anthropic's price page. Retired models are left out. A model priced
 * by prompt length (two rows: "for prompts up to N tokens" and "over N tokens") gets the higher
 * prices as `longContext`. Cache writes are the 5-minute cache's price.
 */
export function parseAnthropicPrices(md: string): ClaudePrice[] {
  const rows = tableAfter(md, /^##\s+Model pricing\s*$/);
  const head = rows[0]?.map((c) => c.toLowerCase()) ?? [];
  const col = (re: RegExp) => head.findIndex((c) => re.test(c));
  const ci = { input: col(/^base input/), write: col(/^5m cache write/), read: col(/^cache hits/), output: col(/^output/) };
  if (head[0] !== "model" || Object.values(ci).some((i) => i < 0)) return [];
  const out = new Map<string, ClaudePrice>();
  for (const r of rows.slice(1)) {
    const cell = plain(r[0] ?? "");
    if (/retired/i.test(cell)) continue;
    const tier = /\(for prompts (up to|over) ([\d,]+) tokens\)/i.exec(cell);
    const name = cell.replace(/\s*\(.*\)\s*$/, "").trim();
    const ids = claudeIdOf(name);
    if (!ids) continue;
    const p = { input: dollarsPerMTok(r[ci.input] ?? ""), cacheWrite: dollarsPerMTok(r[ci.write] ?? ""), cacheRead: dollarsPerMTok(r[ci.read] ?? ""), output: dollarsPerMTok(r[ci.output] ?? "") };
    if (Object.values(p).some((v) => v === undefined)) continue;
    const price = p as Required<typeof p>;
    if (tier?.[1]?.toLowerCase() === "over") {
      const base = out.get(ids.id);
      if (base) base.price.longContext = { above: Number(tier[2]!.replace(/,/g, "")), ...price };
      continue;
    }
    if (!out.has(ids.id)) out.set(ids.id, { name, ...ids, price: { ...price } });
  }
  return [...out.values()];
}

/** Newest first: by version number, highest first. */
export const byVersionDesc = (a: { version: number[] }, b: { version: number[] }) => {
  for (let i = 0; i < Math.max(a.version.length, b.version.length); i++) {
    const d = (b.version[i] ?? 0) - (a.version[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

/** Anthropic's prices from its page, or null when the page can't be read or has no table we know. */
export async function readAnthropicPrices(log?: (msg: string) => void): Promise<ClaudePrice[] | null> {
  const md = await readPage(ANTHROPIC_PRICES_URL, log);
  if (md === null) return null;
  const rows = parseAnthropicPrices(md);
  if (!rows.length) {
    log?.(`Anthropic's price page has no price table Night Shift can read`);
    return null;
  }
  return rows;
}

/**
 * Night Shift's own copy of Anthropic's prices (read 2026-12-08), for when its page can't be read:
 * the current models only. A refresh that reads the page replaces it.
 */
export const ANTHROPIC_PRICES_COPY: ClaudePrice[] = (
  [
    ["Claude Fable 5.2", { input: 8, cacheWrite: 10, cacheRead: 0.2, output: 40 }],
    ["Claude Opus 5.5", { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 }],
    ["Claude Opus 5", { input: 5, cacheWrite: 6.25, cacheRead: 0.5, output: 25 }],
    ["Claude Opus 4.8", { input: 5, cacheWrite: 6.25, cacheRead: 0.5, output: 25 }],
    ["Claude Sonnet 5.5", { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 }],
    ["Claude Sonnet 5", { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 }],
    ["Claude Sonnet 4.6", { input: 3, cacheWrite: 3.75, cacheRead: 0.3, output: 15 }],
    ["Claude Haiku 5.5", { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5, longContext: { above: 100_000, input: 0.5, cacheWrite: 0.625, cacheRead: 0.05, output: 2.5 } }],
    ["Claude Haiku 4.5", { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 }],
  ] as [string, Price][]
).map(([name, price]) => ({ name, ...claudeIdOf(name)!, price }));

/** TypeSafe's models: versioned ids with prices, and which version each alias points to. */
export interface TypeSafeModels {
  versions: { id: string; title?: string; price?: Price }[];
  aliases: Record<string, string>;
}

/**
 * TypeSafe's models page: the "Current models" table (one column per model, with "Model ID" and
 * "Price (per Btok / per Mtok)" rows) and the "Aliases" table. Output tokens are free when the page
 * says so.
 */
export function parseTypeSafeModels(md: string): TypeSafeModels {
  const cur = tableAfter(md, /^##\s+Current models\s*$/);
  const head = cur[0] ?? [];
  const row = (re: RegExp) => cur.slice(1).find((r) => re.test(plain(r[0] ?? "")));
  const ids = row(/^Model ID$/i);
  const prices = row(/^Price\b/i);
  const freeOutput = /Output tokens are free/i.test(md);
  // Which of "per Btok / per Mtok" each value is, from the row's label.
  const units = prices ? [...plain(prices[0]!).matchAll(/per (Btok|Mtok)/gi)].map((m) => m[1]!.toLowerCase()) : [];
  const versions: TypeSafeModels["versions"] = [];
  for (let i = 1; ids && i < ids.length; i++) {
    const id = plain(ids[i] ?? "");
    if (!/^[\w.-]+$/.test(id)) continue;
    let input: number | undefined;
    const parts = prices ? plain(prices[i] ?? "").split("/").map((s) => s.trim()) : [];
    if (parts.length === units.length) {
      const k = units.indexOf("mtok");
      const b = units.indexOf("btok");
      const num = (s: string | undefined) => {
        const m = /^\$\s*([\d,]*\.?\d+)$/.exec(s ?? "");
        return m ? Number(m[1]!.replace(/,/g, "")) : undefined;
      };
      input = k >= 0 ? num(parts[k]) : b >= 0 && num(parts[b]) !== undefined ? num(parts[b])! / 1000 : undefined;
    }
    versions.push({ id, ...(head[i] ? { title: plain(head[i]!) } : {}), ...(input !== undefined ? { price: { input, ...(freeOutput ? { output: 0 } : {}) } } : {}) });
  }
  const aliases: Record<string, string> = {};
  const al = tableAfter(md, /^##\s+Aliases\s*$/);
  const ah = al[0]?.map((c) => plain(c).toLowerCase()) ?? [];
  const ai = ah.indexOf("alias");
  const pi = ah.indexOf("points to");
  if (ai >= 0 && pi >= 0)
    for (const r of al.slice(1)) {
      const a = plain(r[ai] ?? "");
      const to = plain(r[pi] ?? "");
      if (/^[\w.-]+$/.test(a) && /^[\w.-]+$/.test(to)) aliases[a] = to;
    }
  return { versions, aliases };
}

/** TypeSafe's models from its page, or null when the page can't be read or has no models table. */
export async function readTypeSafeModels(log?: (msg: string) => void): Promise<TypeSafeModels | null> {
  const md = await readPage(TYPESAFE_MODELS_URL, log);
  if (md === null) return null;
  const m = parseTypeSafeModels(md);
  if (!m.versions.length || !m.versions.some((v) => v.price)) {
    log?.(`TypeSafe's models page has no price table Night Shift can read`);
    return null;
  }
  return m;
}

/** Night Shift's own copy of TypeSafe's models page (read 2026-12-08), for when it can't be read. */
export const TYPESAFE_MODELS_COPY: TypeSafeModels = {
  versions: [
    { id: "jev-1.14.0", title: "Jev 1.14", price: { input: 0.042, output: 0 } },
    { id: "jev-1.13.0", title: "Jev 1.13", price: { input: 0.042, output: 0 } },
  ],
  aliases: { "jev-latest": "jev-1.14.0", "jev-preview": "jev-1.14.0" },
};

/**
 * Prices from Anthropic's price page on listed Claude models: matched by display name ("Claude
 * Opus 5.5"), else by id without a date suffix (`claude-haiku-4-5-20251001` → `claude-haiku-4-5`).
 */
export function withClaudePrices(models: ModelInfo[], rows: ClaudePrice[], from: "vendor" | "built-in"): ModelInfo[] {
  const byName = new Map(rows.map((r) => [r.name.toLowerCase(), r]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return models.map((m) => {
    const hit = (m.title && byName.get(m.title.toLowerCase())) || byId.get(m.id.replace(/-\d{8}$/, ""));
    const family = (m.title && claudeIdOf(m.title)?.family) || hit?.family;
    return { ...m, ...(family ? { family } : {}), ...(hit ? { price: hit.price, priceFrom: from } : {}) };
  });
}
