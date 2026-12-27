import { stringify } from "yaml";
import { fieldLabel } from "../shared/field-words.js";
import type { UpgradeChoice, UpgradeCustomization, UpgradePick } from "../shared/upgrade.js";
import { PipelineConfig, stableJson, type Edge } from "./graph.js";
import { normalize } from "./validate.js";

/**
 * The three-way merge behind Upgrade: the sample as the pipeline was made from it (`base`), the
 * pipeline now (`cur`) and the sample's new version (`next`). What only the sample changed is taken.
 * Each place the owner changed is a choice: keep theirs or take the sample's. Pure: nothing is saved.
 */

type Obj = Record<string, unknown>;
type What = "trigger" | "step" | "sub-pipeline";
interface Box {
  what: What;
  box: Obj & { id: string; name?: string };
}
const LISTS = { trigger: "triggers", step: "steps", "sub-pipeline": "subpipelines" } as const;
const WHATS = Object.keys(LISTS) as What[];

/** Where a box is drawn, its description and the owner's customization note aren't changes to what it does (as for the drawing). */
const SKIP = new Set(["id", "x", "y", "description", "customizationNote"]);
/** The pipeline's own settings that an upgrade replaces. */
const SETTINGS = ["maxItems", "retries", "requirements"] as const;
/** Lists where each entry is a choice of its own; `empty` is what a left-out list means the same as. */
const ENTRIES: Record<string, { one: string; empty: boolean; name(v: unknown): string }> = {
  // Left out, a step gets the default tools, which isn't the same as none.
  tools: { one: "tool", empty: false, name: String },
  skills: { one: "skill", empty: true, name: String },
  grants: { one: "permission to read", empty: true, name: (v) => String((v as { connector?: unknown }).connector) },
};

const same = (a: unknown, b: unknown) => (a === undefined || b === undefined ? a === b : stableJson(a) === stableJson(b));
const text = (v: unknown): string | null => (v === undefined ? null : typeof v === "string" ? v : stringify(v).trimEnd());
const outKey = (e: Edge) => JSON.stringify([e.from, e.output ?? ""]);
const lineKey = (e: Edge) => JSON.stringify([e.from, e.output ?? "", e.to]);

const boxesOf = (p: PipelineConfig) => new Map<string, Box>(WHATS.flatMap((what) => ((p[LISTS[what]] ?? []) as Box["box"][]).map((box) => [box.id, { what, box }] as const)));
const fieldsOf = (...xs: (Obj | undefined)[]) => [...new Set(xs.flatMap((x) => Object.keys(x ?? {})))].filter((k) => !SKIP.has(k));

/** The lines by the output they leave from. */
function linesOf(p: PipelineConfig): Map<string, Edge[]> {
  const out = new Map<string, Edge[]>();
  for (const e of p.edges) out.set(outKey(e), [...(out.get(outKey(e)) ?? []), e]);
  return out;
}

/** A choice and what keeping the owner's side does to the new version. */
interface Unit {
  choice: UpgradeChoice;
  keep(m: Draft): void;
}
interface Draft {
  boxes: Map<string, Box>;
  lines: Map<string, Edge[]>;
  settings: Obj;
}

export interface UpgradeMerge {
  config: PipelineConfig;
  choices: UpgradeChoice[];
  /** What couldn't be kept, in words. */
  notes: string[];
}

/** The owner's customization notes on a pipeline's triggers and steps, for the upgrade review. */
export function customizationsOf(p: PipelineConfig): UpgradeCustomization[] {
  return [...p.triggers, ...p.steps].flatMap((x) => (x.customizationNote?.trim() ? [{ id: x.id, name: x.name || x.id, note: x.customizationNote.trim() }] : []));
}

/**
 * The owner's customization notes put on the upgraded pipeline, whatever they picked: a note is never
 * a choice and never lost without a word. One on a box that is gone is said in `notes`.
 */
function carryNotes(cur: PipelineConfig, config: PipelineConfig, notes: string[]): PipelineConfig {
  const mine = new Map([...cur.triggers, ...cur.steps].map((x) => [x.id, x.customizationNote]));
  const carry = <T extends { id: string; customizationNote?: string }>(list: T[]): T[] =>
    list.map((x) => {
      if (!mine.has(x.id) || mine.get(x.id) === x.customizationNote) return x;
      const { customizationNote: _n, ...rest } = x;
      const note = mine.get(x.id);
      return { ...rest, ...(note === undefined ? {} : { customizationNote: note }) } as T;
    });
  const triggers = carry(config.triggers);
  const steps = carry(config.steps);
  const left = new Set([...triggers, ...steps].map((x) => x.id));
  for (const c of customizationsOf(cur)) if (!left.has(c.id)) notes.push(`${c.name} isn't in the pipeline after the upgrade. Its customization note: ${c.note}`);
  const changed = triggers.some((x, i) => x !== config.triggers[i]) || steps.some((x, i) => x !== config.steps[i]);
  return changed ? { ...config, triggers, steps } : config;
}

/**
 * `base` undefined: it isn't known what the owner changed, so every difference between the pipeline
 * and the new version is a choice. `picks` are the owner's answers by choice id, `all` for the rest;
 * a choice without one is drawn as kept and has no `pick`.
 */
export function mergeUpgrade(base: PipelineConfig | undefined, cur: PipelineConfig, next: PipelineConfig, picks: Record<string, unknown> = {}): UpgradeMerge {
  const n = normalize(next);
  const c = normalize(PipelineConfig.parse(cur));
  const read = base && PipelineConfig.safeParse(base);
  const b = read?.success ? normalize(read.data) : n;
  const [B, C, N] = [boxesOf(b), boxesOf(c), boxesOf(n)];
  const [bl, cl, nl] = [linesOf(b), linesOf(c), linesOf(n)];
  const units: Unit[] = [];
  // Without a base, who made a difference isn't known: say where a thing is, not who added or removed it.
  const [ADDED, REMOVED] = read?.success ? ["added", "removed"] : ["only in the pipeline:", "only in the new version:"];
  const nameOf = (id: string) => (C.get(id) ?? N.get(id) ?? B.get(id))?.box.name || id;
  const add = (o: Omit<UpgradeChoice, "pick">, keep: Unit["keep"]) => units.push({ choice: o, keep });

  /** One setting that differs, of a box or of the pipeline. */
  const field = (id: string, name: string, boxes: string[], f: string, was: unknown, mine: unknown, theirs: unknown, target: (m: Draft) => Obj | undefined) => {
    if (same(mine, was) || same(mine, theirs)) return;
    const shown = { boxes, sampleChanged: !same(was, theirs), was: text(was), mine: text(mine), sample: text(theirs) };
    const set = (m: Draft, v: unknown) => {
      const o = target(m);
      if (!o) return;
      if (v === undefined) delete o[f];
      else o[f] = v;
    };
    const e = ENTRIES[f];
    const [x, y, z] = [was, mine, theirs].map((v) => (v === undefined && e?.empty ? [] : v));
    if (!e || !Array.isArray(x) || !Array.isArray(y) || !Array.isArray(z)) {
      add({ id: `${id}:${f}`, title: `${name}: ${fieldLabel(f)}`, ...shown }, (m) => set(m, mine));
      return;
    }
    const has = (list: unknown[], v: unknown) => list.some((o) => same(o, v));
    const now = (m: Draft) => (target(m)?.[f] as unknown[] | undefined) ?? [];
    for (const v of y) if (!has(x, v) && !has(z, v)) add({ id: `${id}:${f}:+${e.name(v)}`, title: `${name}: ${ADDED} ${e.one} ${e.name(v)}`, ...shown }, (m) => set(m, [...now(m), v]));
    for (const v of x) if (!has(y, v) && has(z, v)) add({ id: `${id}:${f}:-${e.name(v)}`, title: `${name}: ${REMOVED} ${e.one} ${e.name(v)}`, ...shown }, (m) => set(m, now(m).filter((o) => !same(o, v))));
  };

  // ── boxes: settings, and the ones only one side has ──
  /** Boxes the owner added or removed, and changed ones the new version removes. */
  const structural = new Map<string, "added" | "removed" | "dropped">();
  for (const [id, mine] of C) {
    const was = B.get(id);
    const theirs = N.get(id);
    if (!theirs) {
      if (!was) structural.set(id, "added");
      else if (fieldsOf(was.box, mine.box).some((f) => !same(was.box[f], mine.box[f]))) structural.set(id, "dropped");
      continue;
    }
    const key = `${mine.what}:${id}`;
    if (mine.what !== theirs.what || mine.box.kind !== theirs.box.kind) {
      if (was && was.what === mine.what && was.box.kind === mine.box.kind && fieldsOf(was.box, mine.box).every((f) => same(was.box[f], mine.box[f]))) continue;
      // Another kind of step: its settings only make sense together.
      add({ id: key, title: `${nameOf(id)}: the whole ${mine.what}`, boxes: [id], sampleChanged: !!was && !same(was.box, theirs.box), was: was ? text(was.box) : null, mine: text(mine.box), sample: text(theirs.box) }, (m) => void m.boxes.set(id, structuredClone(mine)));
      continue;
    }
    for (const f of fieldsOf(was?.box, mine.box, theirs.box)) field(key, nameOf(id), [id], f, was?.box[f], mine.box[f], theirs.box[f], (m) => m.boxes.get(id)?.box);
  }
  for (const id of B.keys()) if (!C.has(id) && N.has(id)) structural.set(id, "removed");

  // ── lines, decided with the added or removed boxes they belong to ──
  const group = new Map([...structural.keys()].map((id) => [id, id]));
  const rootOf = (id: string): string => (group.get(id) === id ? id : rootOf(group.get(id)!));
  const targets = (list: Edge[] | undefined) => (list ?? []).map(lineKey).sort();
  const describe = (list: Edge[] | undefined) => (list ?? []).map((e) => `${nameOf(e.from)}${e.output ? ` (${e.output})` : ""} → ${nameOf(e.to)}`).join("\n") || null;
  /** Outputs whose lines the owner changed, with what goes with which boxes. */
  const outs: { key: string; from: string; output?: string; root?: string }[] = [];
  for (const key of new Set([...bl.keys(), ...cl.keys()])) {
    const [was, mine, theirs] = [bl.get(key) ?? [], cl.get(key) ?? [], nl.get(key) ?? []];
    const { from, output } = (mine[0] ?? was[0])!;
    if (same(targets(mine), targets(theirs))) continue;
    const touched = [...new Set([...was, ...mine].filter((e) => !(was.some((x) => same(x, e)) && mine.some((x) => same(x, e))) || structural.get(e.from) === "dropped" || structural.get(e.to) === "dropped").flatMap((e) => [e.from, e.to]))].filter((id) => structural.has(id));
    // From a box that goes with the upgrade: its lines go too, unless they lead to a box that may stay (then it is said).
    if (!touched.length && (!N.has(from) || same(targets(was), targets(mine)))) continue;
    for (const id of touched) group.set(rootOf(id), rootOf(touched[0]!));
    outs.push({ key, from, output, root: touched[0] });
  }
  /** Keeps the owner's lines from one output: exactly theirs when they took one away, else theirs as well. */
  const keepLines = (m: Draft, key: string) => {
    const [was, mine, theirs] = [bl.get(key) ?? [], cl.get(key) ?? [], m.lines.get(key) ?? []];
    const rewired = was.some((e) => !mine.some((x) => same(x, e)));
    m.lines.set(key, rewired ? mine : [...theirs, ...mine.filter((e) => !theirs.some((x) => same(x, e)) && (!was.some((x) => same(x, e)) || structural.get(e.from) === "dropped" || structural.get(e.to) === "dropped"))]);
  };
  const sampleRewired = (key: string) => !same(targets(bl.get(key)), targets(nl.get(key)));

  for (const root of new Set([...structural.keys()].map(rootOf))) {
    const ids = [...structural.keys()].filter((id) => rootOf(id) === root);
    const mineOuts = outs.filter((o) => o.root && rootOf(o.root) === root);
    const list = (how: string) => ids.filter((id) => structural.get(id) === how);
    const said = (how: string, word: string) => {
      const xs = list(how);
      return xs.length ? `${word} ${xs.map((id) => `${(C.get(id) ?? B.get(id))!.what} ${nameOf(id)}`).join(", ")}` : "";
    };
    const changed = list("dropped").map((id) => `Changed in ${nameOf(id)}: ${fieldsOf(B.get(id)!.box, C.get(id)!.box).filter((f) => !same(B.get(id)!.box[f], C.get(id)!.box[f])).map(fieldLabel).join(", ")}`);
    const title = [said("added", ADDED), said("removed", REMOVED), said("dropped", "changed, but gone from the new version:")].filter(Boolean).join("; ");
    const wiring = (from: Map<string, Edge[]>) => describe(mineOuts.flatMap((o) => from.get(o.key) ?? []));
    add(
      {
        id: `box:${[...ids].sort()[0]}`,
        title: title[0]!.toUpperCase() + title.slice(1),
        boxes: ids,
        sampleChanged: list("dropped").length > 0 || list("removed").some((id) => !same(B.get(id)!.box, N.get(id)!.box)) || mineOuts.some((o) => N.has(o.from) && sampleRewired(o.key)),
        was: wiring(bl),
        mine: [...changed, wiring(cl) ?? ""].filter(Boolean).join("\n") || null,
        sample: wiring(nl),
      },
      (m) => {
        for (const id of ids) {
          if (structural.get(id) === "removed") m.boxes.delete(id);
          else m.boxes.set(id, structuredClone(C.get(id)!));
        }
        for (const o of mineOuts) keepLines(m, o.key);
      },
    );
  }
  for (const o of outs) {
    if (o.root) continue;
    add({ id: `line:${o.from}:${o.output ?? ""}`, title: `Where ${nameOf(o.from)}${o.output ? ` (${o.output})` : ""} goes`, boxes: [o.from], sampleChanged: sampleRewired(o.key), was: describe(bl.get(o.key)), mine: describe(cl.get(o.key)), sample: describe(nl.get(o.key)) }, (m) => keepLines(m, o.key));
  }

  for (const f of SETTINGS) field("pipeline", "Pipeline", [], f, b[f], c[f], n[f], (m) => m.settings);

  // ── the result ──
  const isPick = (v: unknown): v is UpgradePick => v === "mine" || v === "sample";
  for (const u of units) {
    const p = Object.hasOwn(picks, u.choice.id) ? picks[u.choice.id] : picks.all;
    if (isPick(p)) u.choice.pick = p;
  }
  const choices = units.map((u) => u.choice);
  const kept = units.filter((u) => u.choice.pick !== "sample");
  const notes: string[] = [];
  if (!kept.length) return { config: carryNotes(c, next, notes), choices, notes };

  const draft: Draft = { boxes: new Map([...N].map(([id, x]) => [id, structuredClone(x)])), lines: new Map(nl), settings: Object.fromEntries(SETTINGS.map((f) => [f, n[f]])) };
  for (const u of kept) u.keep(draft);
  const edges: Edge[] = [];
  for (const e of [...draft.lines.values()].flat()) {
    if (draft.boxes.has(e.from) && draft.boxes.has(e.to)) edges.push(e);
    else if (!bl.get(outKey(e))?.some((x) => same(x, e)) && !nl.get(outKey(e))?.some((x) => same(x, e))) {
      const gone = [e.from, e.to].find((id) => !draft.boxes.has(id))!;
      notes.push(`Your line ${describe([e])} can't be kept: ${nameOf(gone)} isn't in the pipeline after the upgrade.`);
    }
  }
  const boxes = (what: What) => [...draft.boxes.values()].filter((x) => x.what === what).map((x) => x.box);
  const { subpipelines: _s, maxItems: _m, retries: _r, requirements: _q, ...rest } = n;
  const subs = boxes("sub-pipeline");
  const settings = Object.fromEntries(Object.entries(draft.settings).filter(([, v]) => v !== undefined));
  const config = { ...rest, ...settings, triggers: boxes("trigger"), steps: boxes("step"), edges, ...(subs.length ? { subpipelines: subs } : {}) } as unknown as PipelineConfig;
  return { config: carryNotes(c, config, notes), choices, notes };
}
