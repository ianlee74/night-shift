/**
 * Helpers for `{{field}}` placeholders in text boxes (pure; the same name rule as core/rules.ts).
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

const QUERY = /^\s*[A-Za-z0-9_.]*$/;

/** The unclosed `{{` before the caret (not an escaped `\{{`), and what's typed after it. */
export function openToken(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const at = before.lastIndexOf("{{");
  if (at < 0) return null;
  // `\{{` is a literal `{{`; `\\{{` is a backslash, then a field
  let slashes = 0;
  for (let i = at - 1; i >= 0 && before[i] === "\\"; i--) slashes++;
  if (slashes % 2) return null;
  const query = before.slice(at + 2);
  if (!QUERY.test(query)) return null;
  return { start: at, query: query.trim() };
}

/** Puts `{{name}}` at the caret, replacing an open `{{fragment` before it. */
export function insertField(value: string, caret: number, name: string): { value: string; caret: number } {
  const tok = openToken(value, caret);
  const start = tok ? tok.start : caret;
  const ins = `{{${name}}}`;
  return { value: value.slice(0, start) + ins + value.slice(caret), caret: start + ins.length };
}

const TPL = /\\\\(?=\{\{)|\\\{\{|\{\{\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\s*\}\}/g;

/** The top-level field names a text reads (same as core `templateRefs`). */
export function refsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(TPL)) if (m[1]) out.add(m[1].split(".")[0]!);
  return [...out];
}
