import { canDisable, glyphOf, offOutputs, outputsOf, STEP_KINDS, subColor, subsOf, type Pipeline, type Step, type Trigger } from "./types.js";

/** What the canvas draws for a trigger or step. */
export interface Box {
  id: string;
  trigger: boolean;
  x: number;
  y: number;
  title: string;
  sub: string;
  outs: string[];
  /** The kind's icon (as in the Add panel) and its name, shown on hover. Markers have none. */
  glyph?: string;
  kind?: string;
  /** Turned off: items skip it or wait for you here. */
  disabled: boolean;
  /** True when it has exactly one output of its own, so items skip it. */
  skips?: boolean;
  /** Steps: what it does, shown when you hover over its head. */
  description?: string;
  /** A sub-pipeline's entry marker: lines to it show as tags, its one port leads on. */
  marker?: boolean;
  /** A marker's color and how many outputs are sent to it. */
  color?: string;
  sent?: number;
}

export function boxes(p: Pipeline): Box[] {
  const kindLabel = (k: string) => STEP_KINDS.find((x) => x.kind === k)?.label ?? k;
  const sub = (s: Step) =>
    s.kind === "decision"
      ? `Decide · ${s.method === "rule" ? "rule" : s.method === "code" ? "code" : s.method === "decider" ? "AI Decision Maker" : "AI"}`
      : s.kind === "build"
        ? `AI Work · ${s.mode === "agent" ? "agent" : "text"}`
        : s.kind === "action"
          ? `Action · ${s.function ?? (s.connector ? `${s.connector}/${s.tool ?? "?"}` : "?")}`
          : kindLabel(s.kind);
  const tsub = (t: Trigger) => (t.kind === "schedule" ? `Schedule${t.connector ? ` · ${t.connector}/${t.tool ?? "?"}` : ""}` : `Trigger · ${t.connector ?? "?"}`);
  const icon = (kind: string, trigger: boolean) => {
    const g = glyphOf(kind, trigger);
    return { glyph: g.glyph, kind: g.label };
  };
  return [
    ...p.triggers.map((t, i): Box => ({ id: t.id, trigger: true, x: t.x ?? 0, y: t.y ?? i * 120, title: t.name || t.id, sub: tsub(t), outs: [""], disabled: false, ...icon("", true) })),
    ...p.steps.map((s, i): Box => ({ id: s.id, trigger: false, x: s.x ?? 240 + (i % 4) * 240, y: s.y ?? Math.floor(i / 4) * 160, title: s.name, sub: sub(s), outs: outputsOf(s), disabled: !!s.disabled && canDisable(s), skips: offOutputs(s).length === 1, description: s.description?.trim() || undefined, ...icon(s.kind, false) })),
    ...subsOf(p).map((x, i): Box => {
      const n = p.edges.filter((e) => e.to === x.id).length;
      return { id: x.id, trigger: false, marker: true, x: x.x ?? 0, y: x.y ?? 400 + i * 140, title: x.name, sub: `Sub-pipeline · ${n ? `${n} sent here` : "nothing sent here"}`, outs: [""], disabled: false, color: subColor(p, x.id), sent: n };
    }),
  ];
}
