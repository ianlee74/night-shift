import { jobLabel } from "../../../shared/plan.js";
import { fmtInterval } from "../../../shared/schedule.js";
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
  /** Triggers and steps: what it does, shown when you hover over its head. */
  description?: string;
  /** Triggers and steps: your customization note, behind an icon on the box. */
  note?: string;
  /** A sub-pipeline's entry marker: lines to it show as tags, its one port leads on. */
  marker?: boolean;
  /** A marker's color and how many outputs are sent to it. */
  color?: string;
  sent?: number;
}

/** Plain text for a trigger or step with no description of its own, written from its settings. */
export function tipOf(x: Trigger | Step, sub?: string): string {
  if (x.kind === "schedule" || x.kind === "connector" || x.kind === "ai") {
    const t = x as Trigger;
    if (t.kind === "schedule" || t.kind === "ai") {
      const when = t.at?.length
        ? `Runs at ${t.at.join(", ")}${t.days?.length ? ` on ${t.days.join(", ")}` : ""}${t.monthDays?.length ? ` on day ${t.monthDays.join(", ")}` : ""}${t.months?.length ? ` in ${t.months.join(", ")}` : ""}`
        : `Runs every ${fmtInterval(t.everySec ?? 300)}`;
      if (t.kind === "ai") {
        const text = (t.prompt ?? "").trim();
        return `${when}, asking AI for up to ${t.perRun ?? 5} items${text ? `: "${text.slice(0, 80)}${text.length > 80 ? "…" : ""}"` : ""}.`;
      }
      return `${when}${t.tool ? `, calling ${t.tool}${t.connector ? ` on ${t.connector}` : ""}` : ""}.`;
    }
    const q = t.query as { search?: unknown } | undefined;
    const search = typeof q?.search === "string" ? q.search.trim() : "";
    const watch = search ? `Watches ${t.connector ?? "its connection"} for items matching: ${search}.` : `Watches ${t.connector ?? "its connection"} for new items.`;
    return `${watch} Checks every ${fmtInterval(t.intervalSec ?? 300)}.`;
  }
  const s = x as Step;
  const help = STEP_KINDS.find((k) => k.kind === s.kind)?.help ?? "";
  return sub ? `${help} [${sub}]` : help;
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
  const tsub = (t: Trigger) => (t.kind === "ai" ? `AI trigger · ${t.model && t.model !== "auto" ? t.model : t.modelClass ? jobLabel(t.modelClass) : "auto"}` : t.kind === "schedule" ? `Schedule${t.connector ? ` · ${t.connector}/${t.tool ?? "?"}` : ""}` : `Trigger · ${t.connector ?? "?"}`);
  const icon = (kind: string, trigger: boolean) => {
    const g = glyphOf(kind, trigger);
    return { glyph: g.glyph, kind: g.label };
  };
  return [
    ...p.triggers.map((t, i): Box => ({ id: t.id, trigger: true, x: t.x ?? 0, y: t.y ?? i * 120, title: t.name || t.id, sub: tsub(t), outs: [""], disabled: false, description: t.description?.trim() || tipOf(t), note: t.customizationNote?.trim() || undefined, ...icon("", true) })),
    ...p.steps.map((s, i): Box => ({ id: s.id, trigger: false, x: s.x ?? 240 + (i % 4) * 240, y: s.y ?? Math.floor(i / 4) * 160, title: s.name, sub: sub(s), outs: outputsOf(s), disabled: !!s.disabled && canDisable(s), skips: offOutputs(s).length === 1, description: s.description?.trim() || tipOf(s, sub(s)), note: s.customizationNote?.trim() || undefined, ...icon(s.kind, false) })),
    ...subsOf(p).map((x, i): Box => {
      const n = p.edges.filter((e) => e.to === x.id).length;
      return { id: x.id, trigger: false, marker: true, x: x.x ?? 0, y: x.y ?? 400 + i * 140, title: x.name, sub: `Sub-pipeline · ${n ? `${n} sent here` : "nothing sent here"}`, outs: [""], disabled: false, color: subColor(p, x.id), sent: n };
    }),
  ];
}
