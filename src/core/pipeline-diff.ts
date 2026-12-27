import { BUILT_IN_OUTPUTS, PipelineConfig, Step, Subpipeline, Trigger, outputsOf, stableJson } from "./graph.js";
import { scrub } from "../shared/secrets-shape.js";
import { lineDiff } from "../shared/diff.js";

/**
 * What differs between two configs of a pipeline, with old and new values, for the Assistant to
 * explain (the `pipeline.diff` command and the editor's unsaved changes). Takes anything, a draft
 * that isn't valid included, and never throws. Secrets are removed and the result's JSON never
 * exceeds the limit. The upgrade dialog's marks are made elsewhere (renderer upgrade-diff.ts).
 */

export const MAX_DIFF_CHARS = 36_000; // under the Assistant's 40,000 per attachment

export interface SettingsFieldChange {
  field: string;
  before?: unknown;
  after?: unknown;
  /** A long text as a line diff, in place of before and after. */
  diff?: string;
  /** It differs only within a removed secret. */
  secret?: true;
}

export interface SettingsChange {
  change: "added" | "removed" | "changed";
  what: "trigger" | "step" | "sub-pipeline" | "line" | "pipeline";
  id?: string;
  name?: string;
  from?: string;
  output?: string;
  to?: string;
  /** added and removed boxes: their settings. */
  settings?: unknown;
  /** changed: one entry per field. */
  fields?: SettingsFieldChange[];
}

export interface SettingsDiff {
  /** same: nothing differs. ignored-only: only what `ignored` lists differs. */
  status: "same" | "ignored-only" | "changed";
  /** How many of each, over all changes, even when some are left out below. */
  counts: { added: number; removed: number; changed: number };
  changes: SettingsChange[];
  /** What differs but isn't reported, in words: "positions", "descriptions", … */
  ignored: string[];
  /** Set when values were shortened or changes left out; says which, in one sentence. */
  incomplete?: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const same = (a: unknown, b: unknown) => (a === undefined || b === undefined ? a === b : stableJson(a) === stableJson(b));
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

interface Side {
  triggers: Obj[];
  steps: Obj[];
  subpipelines: Obj[];
  edges: Obj[];
  /** The pipeline's own settings. */
  own: Obj;
}

function prepare(config: unknown): Side {
  const { triggers, steps, edges, subpipelines, running: _r, id: _i, ...own } = isObj(config) ? config : ({} as Obj);
  for (const [key, schema] of Object.entries(PipelineConfig.shape)) {
    if (["id", "running", "triggers", "steps", "edges", "subpipelines"].includes(key) || own[key] !== undefined) continue;
    const d = schema.safeParse(undefined);
    if (d.success && d.data !== undefined) own[key] = d.data;
  }
  // Saved as none at all when empty (see normalize).
  if (Array.isArray(own.requirements) && !own.requirements.length) delete own.requirements;
  return { triggers: objects(triggers), steps: objects(steps), subpipelines: objects(subpipelines), edges: objects(edges), own };
}

type Schema = { safeParse(v: unknown): { success: boolean; data?: unknown } };

/** Both sides of one box with defaults filled in, or both as they are when either isn't valid. */
function filled(schema: Schema, a: Obj | undefined, b: Obj | undefined): [Obj | undefined, Obj | undefined] {
  const x = a && schema.safeParse(a);
  const y = b && schema.safeParse(b);
  const ok = (!x || x.success) && (!y || y.success);
  const clean = (o: Obj | undefined) => {
    // "Turned off" is stored only when on (see normalize).
    if (!o || o.disabled !== false) return o;
    const { disabled: _d, ...rest } = o;
    return rest;
  };
  return [clean(ok && x ? (x.data as Obj) : a), clean(ok && y ? (y.data as Obj) : b)];
}

/** Boxes by id; a repeated id (a draft being edited) gets a numbered key. */
function byId(boxes: Obj[]): Map<string, Obj> {
  const out = new Map<string, Obj>();
  for (const box of boxes) {
    let key = String(box.id);
    for (let n = 2; out.has(key); n++) key = `${String(box.id)}#${n}`;
    out.set(key, box);
  }
  return out;
}

const reordered = (a: Iterable<string>, b: Iterable<string>) => {
  const x = [...a];
  const y = [...b];
  const inY = new Set(y);
  const inX = new Set(x);
  return x.filter((k) => inY.has(k)).join("\n") !== y.filter((k) => inX.has(k)).join("\n");
};

/** Follows plain objects into dotted names; arrays and other values are compared whole. */
function fieldChanges(a: Obj, b: Obj, prefix: string, out: SettingsFieldChange[]) {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const before = a[key];
    const after = b[key];
    if (same(before, after)) continue;
    const field = `${prefix}${key}`;
    if (isObj(before) && isObj(after)) fieldChanges(before, after, `${field}.`, out);
    else out.push({ field, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) });
  }
}

/** Each line by from, output and to; a left-out output stands for the step's only own one. */
function lines(side: Side): Map<string, { from: string; output?: string; to: string }> {
  const steps = byId(side.steps);
  const out = new Map<string, { from: string; output?: string; to: string }>();
  for (const e of side.edges) {
    const from = String(e.from);
    const to = String(e.to);
    let output = str(e.output);
    const s = steps.get(from);
    if (!output && s) {
      const copy = { ...s, rules: objects(s.rules), outputs: Array.isArray(s.outputs) ? s.outputs : [] } as unknown as Step;
      const own = outputsOf(copy).filter((o) => !(BUILT_IN_OUTPUTS as readonly string[]).includes(o));
      if (own.length === 1) output = own[0];
    }
    out.set(JSON.stringify([from, output ?? "", to]), { from, ...(output ? { output } : {}), to });
  }
  return out;
}

function compare(before: unknown, after: unknown): { changes: SettingsChange[]; ignored: string[] } {
  const a = prepare(before);
  const b = prepare(after);
  const changes: SettingsChange[] = [];
  const ignored = new Set<string>();

  /** Takes out what isn't reported, noting what of it differs. */
  const reported = (x: Obj, y: Obj): [Obj, Obj] => {
    if (!same(x.x, y.x) || !same(x.y, y.y)) ignored.add("positions");
    if (!same(x.description, y.description)) ignored.add("descriptions");
    if (!same(x.customizationNote, y.customizationNote)) ignored.add("customization notes");
    if (!same(x.origin, y.origin)) ignored.add("sample record");
    if (!same(x.unreviewed, y.unreviewed)) ignored.add("review mark");
    const strip = ({ x: _x, y: _y, description: _d, customizationNote: _n, origin: _o, unreviewed: _u, ...rest }: Obj) => rest;
    return [strip(x), strip(y)];
  };

  const boxes = [
    ["trigger", Trigger, a.triggers, b.triggers],
    ["step", Step, a.steps, b.steps],
    ["sub-pipeline", Subpipeline, a.subpipelines, b.subpipelines],
  ] as const;
  for (const [what, schema, was, is] of boxes) {
    const x = byId(was);
    const y = byId(is);
    if (reordered(x.keys(), y.keys())) ignored.add("order");
    for (const key of new Set([...x.keys(), ...y.keys()])) {
      const [p, q] = filled(schema as Schema, x.get(key), y.get(key));
      const box = (q ?? p)!;
      const named = { what, id: String(box.id), ...(str(box.name) ? { name: str(box.name) } : {}) };
      if (p && q) {
        const [l, r] = reported(p, q);
        const fields: SettingsFieldChange[] = [];
        fieldChanges(l, r, "", fields);
        if (fields.length) changes.push({ change: "changed", ...named, fields });
      } else {
        const { id: _i, name: _n, x: _x, y: _y, description: _d, customizationNote: _c, ...settings } = box;
        changes.push({ change: q ? "added" : "removed", ...named, settings });
      }
    }
  }

  const x = lines(a);
  const y = lines(b);
  if (reordered(x.keys(), y.keys())) ignored.add("order");
  for (const [key, line] of x) if (!y.has(key)) changes.push({ change: "removed", what: "line", ...line });
  for (const [key, line] of y) if (!x.has(key)) changes.push({ change: "added", what: "line", ...line });

  const [l, r] = reported(a.own, b.own);
  const fields: SettingsFieldChange[] = [];
  fieldChanges(l, r, "", fields);
  if (fields.length) changes.push({ change: "changed", what: "pipeline", fields });

  return { changes, ignored: [...ignored] };
}

// ── secrets ──

/** A whole private key, not only the header line that `scrub` knows it by. */
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const clean = (s: string) => scrub(s.replace(PRIVATE_KEY, "[secret]"));

function scrubbed(v: unknown): unknown {
  if (typeof v === "string") return clean(v);
  if (Array.isArray(v)) return v.map(scrubbed);
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), scrubbed(x)]));
  return v;
}

/** Scrubs every string. Whether a field differs was decided before, so a changed secret still shows. */
function scrubChange(c: SettingsChange): SettingsChange {
  const { fields, settings, ...head } = c;
  return {
    ...(scrubbed(head) as SettingsChange),
    ...(settings !== undefined ? { settings: scrubbed(settings) } : {}),
    ...(fields
      ? {
          fields: fields.map((f): SettingsFieldChange => {
            const out = scrubbed(f) as SettingsFieldChange;
            return same(out.before, out.after) ? { field: out.field, before: "[secret]", after: "[secret]", secret: true } : out;
          }),
        }
      : {}),
  };
}

// ── size ──

/** A changed text over this many characters and several lines becomes a line diff. */
const LONG_TEXT = 2_000;
const MAX_LINE_CELLS = 4_000_000;

function diffText(before: string, after: string): string {
  const rows = lineDiff(before, after);
  const keep = new Set<number>();
  rows.forEach((row, i) => {
    if (row.op === " ") return;
    for (let k = i - 2; k <= i + 2; k++) keep.add(k);
  });
  const out: string[] = [];
  let last = -1;
  rows.forEach((row, i) => {
    if (!keep.has(i)) return;
    if (i > last + 1) out.push("…");
    out.push(`${row.op} ${row.line}`);
    last = i;
  });
  if (last < rows.length - 1) out.push("…");
  return out.join("\n");
}

function asDiff(f: SettingsFieldChange): SettingsFieldChange {
  const { before, after, ...rest } = f;
  if (typeof before !== "string" || typeof after !== "string") return f;
  if (before.length <= LONG_TEXT && after.length <= LONG_TEXT) return f;
  if (!before.includes("\n") && !after.includes("\n")) return f;
  if (before.split("\n").length * after.split("\n").length > MAX_LINE_CELLS) return f;
  return { ...rest, diff: diffText(before, after) };
}

const text = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
const slice = (s: string, start: number, cap: number) => `${start > 0 ? "…" : ""}${s.slice(start, start + cap)}${start + cap < s.length ? "…" : ""}`;
/** A value kept as it is when short enough, else its text cut from `start`. */
const cut = (v: unknown, cap: number, start = 0): unknown => (v === undefined || text(v).length <= cap ? v : slice(text(v), start, cap));

/** Both sides are cut at the same place, shortly before they first differ, so each shows it. */
function cutField(f: SettingsFieldChange, was: SettingsFieldChange, cap: number): SettingsFieldChange {
  // A line diff that is short enough says more than two excerpts.
  if (f.diff !== undefined && f.diff.length <= cap) return f;
  const { before, after } = was;
  let start = 0;
  if (before !== undefined && after !== undefined) {
    const a = text(before);
    const b = text(after);
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    start = Math.max(0, i - Math.min(100, Math.floor(cap / 4)));
  }
  return {
    field: was.field,
    ...(before !== undefined ? { before: cut(before, cap, start) } : {}),
    ...(after !== undefined ? { after: cut(after, cap, start) } : {}),
    ...(was.secret ? { secret: true as const } : {}),
  };
}

export function diffSettings(before: unknown, after: unknown, maxChars = MAX_DIFF_CHARS): SettingsDiff {
  const found = compare(before, after);
  const changes = found.changes.map(scrubChange);
  const counts = { added: 0, removed: 0, changed: 0 };
  for (const c of changes) counts[c.change]++;
  const status = changes.length ? "changed" : found.ignored.length ? "ignored-only" : "same";
  const result = (list: SettingsChange[], incomplete?: string): SettingsDiff => ({ status, counts, changes: list, ignored: found.ignored, ...(incomplete ? { incomplete } : {}) });
  const fits = (d: SettingsDiff) => JSON.stringify(d).length <= maxChars;

  const whole = result(changes);
  if (fits(whole)) return whole;

  const diffed = changes.map((c) => (c.fields ? { ...c, fields: c.fields.map(asDiff) } : c));
  const lined = result(diffed);
  if (fits(lined)) return lined;

  for (const cap of [2_000, 500, 150]) {
    const short = result(
      diffed.map((c, i) => ({
        ...c,
        ...(isObj(c.settings) ? { settings: Object.fromEntries(Object.entries(c.settings).map(([k, v]) => [k, cut(v, cap)])) } : {}),
        ...(c.fields ? { fields: c.fields.map((f, j) => cutField(f, changes[i]!.fields![j]!, cap)) } : {}),
      })),
      `Long values are shortened to about ${cap} characters.`,
    );
    if (fits(short)) return short;
  }

  const bare = changes.map(({ settings: _s, fields, ...c }) => ({ ...c, ...(fields ? { fields: fields.map((f) => ({ field: f.field, ...(f.secret ? { secret: true as const } : {}) })) } : {}) }));
  const names = result(bare, "Only what changed is named; the values are left out.");
  if (fits(names)) return names;

  const note = (left: number) => `Only what changed is named, without values, and ${left} of ${bare.length} changes are left out.`;
  const kept: SettingsChange[] = [];
  // Room for the envelope with the longest the sentence can be.
  let size = JSON.stringify(result([], note(bare.length))).length;
  for (const c of bare) {
    const n = JSON.stringify(c).length + 1;
    if (size + n > maxChars) continue;
    size += n;
    kept.push(c);
  }
  return result(kept, note(bare.length - kept.length));
}
