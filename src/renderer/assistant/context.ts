/**
 * Which existing pipelines an Assistant conversation has been about, so a follow-up question (asked
 * from another page) and the designer started from it still get those pipelines in full. And which
 * versions a question names, so their differences are attached to it.
 */

/** What this reads from a conversation's entries: the answers and what each was sent with. */
export interface DiscussedEntry {
  kind: string;
  answer?: {
    attached?: { cmd: string; args?: unknown }[];
    editing?: { pipeline: string };
    item?: { pipeline: string };
  };
}

/** Read commands whose `id` names a pipeline. */
const BY_ID = new Set(["pipeline.show", "pipeline.live", "pipeline.analysis-data", "pipeline.version", "pipeline.diff"]);
/** Read commands whose `pipeline` names one. */
const BY_PIPELINE = new Set(["work.list", "runs.list"]);

/** The pipelines a conversation's answers were about, newest first, each once. */
export function discussedPipelines(entries: readonly DiscussedEntry[]): string[] {
  const out: string[] = [];
  const add = (id: unknown) => {
    if (typeof id === "string" && id && !out.includes(id)) out.push(id);
  };
  for (let i = entries.length - 1; i >= 0; i--) {
    const a = entries[i]!.kind === "ai" ? entries[i]!.answer : undefined;
    if (!a) continue;
    add(a.editing?.pipeline);
    add(a.item?.pipeline);
    for (const x of a.attached ?? []) {
      const args = (x.args ?? {}) as { id?: unknown; pipeline?: unknown };
      if (BY_ID.has(x.cmd)) add(args.id);
      else if (BY_PIPELINE.has(x.cmd)) add(args.pipeline);
    }
  }
  return out;
}

/** The pipelines named in some text, by id or by name (whole words, case ignored), in the order given. */
export function mentionedPipelines(text: string, list: readonly { id: string; name: string }[]): string[] {
  const t = text.toLowerCase();
  const has = (word: string) => {
    const w = word.trim().toLowerCase();
    if (w.length < 4) return false;
    let at = t.indexOf(w);
    while (at >= 0) {
      const before = at === 0 ? "" : t[at - 1]!;
      const after = t[at + w.length] ?? "";
      if (!/[\p{L}\p{N}_-]/u.test(before) && !/[\p{L}\p{N}_-]/u.test(after)) return true;
      at = t.indexOf(w, at + 1);
    }
    return false;
  };
  return list.filter((p) => has(p.id) || has(p.name)).map((p) => p.id);
}

/** Not part of a longer number, word or model id (1.2.17.4, claude-1.2.3, 1.2.3-beta), nor #12 or $1.20. */
const BEFORE = String.raw`(?<![\w.$#-])`;
const AFTER = String.raw`(?![\w-]|\.\d)`;
const LABEL = new RegExp(String.raw`${BEFORE}v?(\d+\.\d+\.\d+)${AFTER}`, "gi");
/** Where build numbers may follow: after "version" or "build" (or their plurals), or joined to "v". */
const BUILDS = new RegExp(String.raw`${BEFORE}(?:(?:versions?|builds?)(?![\w-])\s*:?\s*|(?=v\d))`, "gi");
const ITEM = new RegExp(String.raw`v?(\d+(?:\.\d+\.\d+)?)${AFTER}`, "iy");
const BETWEEN = /\s*(?:,\s*(?:and\s+|or\s+)?|(?:and|to|vs\.?|versus|with|or|through|&)\s+)/iy;
const APP_VERSION = /night[\s-]*shift(?:\s+version|\s+v)?\s*$/i;

/** The pipeline versions some text names, as typed (without the v), in order, each once. */
export function versionTokens(text: string): string[] {
  const found: { at: number; token: string }[] = [];
  const add = (at: number, token: string) => {
    if (!APP_VERSION.test(text.slice(0, at))) found.push({ at, token });
  };
  for (const m of text.matchAll(LABEL)) add(m.index, m[1]!);
  for (const m of text.matchAll(BUILDS)) {
    let at = m.index + m[0].length;
    for (;;) {
      ITEM.lastIndex = at;
      const item = ITEM.exec(text);
      if (!item) break;
      add(at, item[1]!);
      BETWEEN.lastIndex = ITEM.lastIndex;
      if (!BETWEEN.exec(text)) break;
      at = BETWEEN.lastIndex;
    }
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.token))];
}

/** One row of `pipeline.versions`. */
export interface VersionRow {
  version: number;
  label: string;
}

/** The tokens sorted into versions the pipeline has (oldest first, each once) and ones it doesn't. */
export function pickVersions(tokens: readonly string[], versions: readonly VersionRow[]): { known: VersionRow[]; unknown: string[] } {
  const known = new Map<number, VersionRow>();
  const unknown: string[] = [];
  for (const t of tokens) {
    const v = versions.find((x) => (t.includes(".") ? x.label === t : x.version === Number(t)));
    if (v) known.set(v.version, { version: v.version, label: v.label });
    else unknown.push(t);
  }
  return { known: [...known.values()].sort((a, b) => a.version - b.version), unknown };
}

/** At most this many versions of a pipeline are compared in one question. */
const MAX_COMPARED = 3;

export interface ComparisonInput {
  /** What versionTokens found. */
  tokens: readonly string[];
  /** The pipelines the question may mean, likeliest first, with their versions. */
  candidates: readonly { id: string; name: string; versions: readonly VersionRow[] }[];
  /** The pipeline in the editor, when one is sent with the question. */
  editor?: { pipeline: string; dirty: boolean };
  /** How many attachments are left of the question's limit. */
  room: number;
}

export interface Comparison {
  attach: { cmd: "pipeline.diff"; args: { id: string; from: string; to?: string }; optional: true }[];
  /** The version to compare the editor's draft with. */
  since?: string;
  /** What to tell the AI about it. */
  context: string;
}

/** What to attach for the versions a question names, and what to say about it. */
export function planComparison({ tokens, candidates, editor, room }: ComparisonInput): Comparison {
  const none: Comparison = { attach: [], context: "" };
  if (!tokens.length) return none;
  let best: { pipeline: ComparisonInput["candidates"][number]; known: VersionRow[]; unknown: string[] } | undefined;
  for (const pipeline of candidates) {
    const picked = pickVersions(tokens, pipeline.versions);
    if (!best || picked.known.length > best.known.length) best = { pipeline, ...picked };
  }
  if (!best) return none;
  const { pipeline, known, unknown } = best;
  const name = `"${pipeline.name}" (id ${pipeline.id})`;

  const said: string[] = [];
  if (unknown.length) {
    const have = [...pipeline.versions].sort((a, b) => a.version - b.version);
    const range = have.length ? `its versions run from ${have[0]!.label} to ${have.at(-1)!.label}` : "it has no saved versions";
    said.push(`${name} has no version ${unknown.join(" or ")}; ${range}.`);
  }

  const compared = known.slice(0, MAX_COMPARED);
  /** One version and nothing unknown: compared with what is saved now. */
  const only = compared.length === 1 && !unknown.length ? compared[0]!.label : undefined;
  const pairs: { from: string; to?: string }[] = only ? [{ from: only }] : compared.slice(1).map((v, i) => ({ from: compared[i]!.label, to: v.label }));
  const sent = pairs.slice(0, Math.max(0, room));
  const words = (p: { from: string; to?: string }) => `${p.from} to ${p.to ?? "the saved pipeline"}`;
  const since = only && editor?.dirty && editor.pipeline === pipeline.id ? only : undefined;

  if (sent.length) said.push(`Versions of ${name} are compared, attached as pipeline.diff: ${sent.map(words).join(", and ")}.`);
  if (since) said.push(`editor.changes-since compares the draft in the editor with ${since}.`);
  if (sent.length < pairs.length) said.push(`There was no room to compare ${pairs.slice(sent.length).map(words).join(" or ")} of ${name}.`);
  if (known.length > MAX_COMPARED) said.push(`Only ${MAX_COMPARED} versions are compared at a time: ${known.slice(MAX_COMPARED).map((v) => v.label).join(", ")} of ${name} wasn't compared.`);

  return {
    attach: sent.map((p) => ({ cmd: "pipeline.diff", args: { id: pipeline.id, ...p }, optional: true })),
    ...(since ? { since } : {}),
    context: said.join(" "),
  };
}
