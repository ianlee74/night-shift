/**
 * Helpers for `{field}` placeholders in text boxes (pure; the same name rule as core/rules.ts).
 * Used by `FieldText` (the pick-a-field box) and `pages/pipeline/fields.ts` (which fields to offer).
 */

/** A field a step can read: its name, where it comes from and which group of the list it sits in. */
export interface FieldOffer {
  name: string;
  hint: string;
  group: "item" | "trigger" | "step" | "ask";
}

/** The heading of a group in the field list. */
export function groupLabel(g: FieldOffer["group"]): string {
  return g === "item" ? "Item" : g === "trigger" ? "From the trigger" : g === "ask" ? "The question" : "From earlier steps";
}

const NAME = /^[A-Za-z0-9_.]*$/;

/** The unclosed `{` before the caret (skipping `{{`), and what's typed after it. */
export function openToken(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const at = before.lastIndexOf("{");
  if (at < 0) return null;
  const query = before.slice(at + 1);
  if (!NAME.test(query)) return null;
  // a run of braces: "{{" is a literal brace, so an odd run opens a placeholder
  let run = 0;
  for (let i = at; i >= 0 && before[i] === "{"; i--) run++;
  if (run % 2 === 0) return null;
  return { start: at, query };
}

/** Puts `{name}` at the caret, replacing an open `{fragment` before it. */
export function insertField(value: string, caret: number, name: string): { value: string; caret: number } {
  const tok = openToken(value, caret);
  const start = tok ? tok.start : caret;
  const ins = `{${name}}`;
  return { value: value.slice(0, start) + ins + value.slice(caret), caret: start + ins.length };
}

const TPL = /\{\{|\}\}|\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\}/g;

/** The top-level field names a text reads (same as core `templateRefs`). */
export function refsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(TPL)) if (m[1]) out.add(m[1].split(".")[0]!);
  return [...out];
}
