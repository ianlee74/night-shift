import { useCallback, useState } from "react";
import { useUnsaved } from "./unsaved.js";

/**
 * One way to edit something that is saved elsewhere: a settings form keeps a draft of it, knows
 * whether the draft differs, and follows the saved copy when somebody else changes it (another
 * window of the app, the CLI, the Assistant, an import) without ever dropping what was typed.
 */

/** Whether two configs mean the same: key order doesn't count, and a key set to undefined is a missing one. */
export function sameConfig(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameConfig(x, b[i]));
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (!sameConfig(x[k], y[k])) return false;
  return true;
}

export interface DraftState<T> {
  /** The saved copy the draft started from. */
  base: T;
  draft: T;
  /** The last saved copy looked at, so a save's own answer isn't undone by the older copy still on screen. */
  seen: T;
  /** A saved copy that changed while the draft had edits: the owner chooses which to keep. */
  theirs: T | null;
}

export const startDraft = <T>(saved: T): DraftState<T> => ({ base: saved, draft: saved, seen: saved, theirs: null });

/** The saved copy as it is now: taken as it is while the draft is clean, kept aside as `theirs` when it has edits. */
export function followSaved<T>(s: DraftState<T>, saved: T): DraftState<T> {
  if (saved === s.seen) return s;
  if (saved === null || saved === undefined || sameConfig(saved, s.seen)) return s;
  if (s.base === null || s.base === undefined || sameConfig(s.draft, s.base) || sameConfig(s.draft, saved)) return startDraft(saved);
  if (sameConfig(saved, s.base)) return { ...s, seen: saved, theirs: null };
  return { ...s, seen: saved, theirs: saved };
}

/** After a save: `saved` is what the engine now holds. Edits made while it was being saved stay, as edits to that. */
export function acceptSaved<T>(s: DraftState<T>, sent: T, saved: T): DraftState<T> {
  const untouched = sameConfig(s.draft, sent);
  return { ...s, base: saved, draft: untouched ? saved : s.draft, theirs: null };
}

export interface Draft<T> {
  value: T;
  /** The saved copy the draft started from. */
  base: T;
  set(v: T | ((d: T) => T)): void;
  dirty: boolean;
  /** Somebody else saved a different copy while this one had edits. Don't save over it without asking. */
  conflict: boolean;
  /** Drops the edits: the saved copy as it is now. */
  revert(): void;
  /** Keeps the edits, to be saved over the other change. */
  keepMine(): void;
  /** Call with what was sent and what the engine holds now, once a save has worked. */
  accept(sent: T, saved?: T): void;
}

/** A draft of `saved` (null while it loads). `guard` names it in the "Leave without saving?" dialog. */
export function useDraft<T>(saved: T, guard: { key: string; label: string }): Draft<T> {
  const [state, setState] = useState<DraftState<T>>(() => startDraft(saved));
  // Follow the saved copy while rendering, so a clean form never shows an old value for a frame.
  const s = followSaved(state, saved);
  if (s !== state) setState(s);
  const dirty = !sameConfig(s.draft, s.base);
  useUnsaved(guard.key, dirty, guard.label);
  return {
    value: s.draft,
    base: s.base,
    dirty,
    conflict: s.theirs !== null && dirty,
    set: useCallback((v) => setState((x) => ({ ...x, draft: typeof v === "function" ? (v as (d: T) => T)(x.draft) : v })), []),
    revert: useCallback(() => setState((x) => startDraft(x.seen)), []),
    keepMine: useCallback(() => setState((x) => (x.theirs === null ? x : { ...x, base: x.theirs, theirs: null })), []),
    accept: useCallback((sent, now) => setState((x) => acceptSaved(x, sent, now === undefined ? sent : now)), []),
  };
}
