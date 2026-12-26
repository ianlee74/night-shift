import type { CallResult } from "../../../shared/protocol.js";
import { mergeDescriptions } from "./merge-descriptions.js";
import type { Pipeline, Problem } from "./types.js";

/**
 * The canvas's draft: the saved pipeline it started from, the edits, what undo and redo go back to,
 * and saving without writing over somebody else's save. Pure, so it can be tested without a canvas.
 */

export interface DraftState {
  /** The saved pipeline; while there is a draft, the copy the draft started from. */
  saved: Pipeline | null;
  draft: Pipeline | null;
  past: Pipeline[];
  future: Pipeline[];
  /** The text box being typed in: keys close together are one step to undo. */
  typing: { path: string; at: number } | null;
  /** Saved by someone else while there was a draft, with changes the draft doesn't have. */
  theirs: Pipeline | null;
}

export type DraftAction =
  | { type: "loaded"; pipeline: Pipeline }
  | { type: "edit"; fn(p: Pipeline): Pipeline; at: number }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "discard" }
  /** A save worked: what was sent, and what the engine holds now. */
  | { type: "saved"; sent: Pipeline; stored: Pipeline }
  /** A save found this newer copy and saved nothing. */
  | { type: "conflict"; theirs: Pipeline }
  | { type: "load-theirs" }
  /** The next save goes over the newer copy the owner has just been shown. */
  | { type: "keep-mine" };

export const emptyDraft: DraftState = { saved: null, draft: null, past: [], future: [], typing: null, theirs: null };

const MOST_UNDO = 200;
const TYPING_MS = 1500;

/** Key order doesn't count, and a key set to undefined is a missing one. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => same(x[k], y[k]));
}

/** Start and Stop, Mark reviewed and the sample's version are set by their own commands, never by an edit. */
const own = ({ running, unreviewed, origin }: Pipeline) => ({ running, unreviewed, origin });
const edited = (p: Pipeline): Partial<Pipeline> => ({ ...p, running: undefined, unreviewed: undefined, origin: undefined });

/** Whether two copies hold the same design. */
export const sameDesign = (a: Pipeline, b: Pipeline) => same(edited(a), edited(b));

/** Whether `now` is `before` with nothing new in it but descriptions AI filled in. */
const onlyDescribed = (before: Pipeline, now: Pipeline) => sameDesign(mergeDescriptions(before, before, now), now);

export const isDirty = (s: DraftState) => !!s.draft && !!s.saved && !sameDesign(s.draft, s.saved);

/** The one text or number that differs between two values, as a path; null when it's more than one, or something else. */
export function changedText(a: unknown, b: unknown): string | null {
  const found: string[] = [];
  const walk = (x: unknown, y: unknown, path: string) => {
    if (found.length > 1 || Object.is(x, y)) return;
    if (x && y && typeof x === "object" && typeof y === "object" && Array.isArray(x) === Array.isArray(y)) {
      const o = x as Record<string, unknown>;
      const p = y as Record<string, unknown>;
      for (const k of new Set([...Object.keys(o), ...Object.keys(p)])) walk(o[k], p[k], `${path}/${k}`);
      return;
    }
    const text = (v: unknown) => v === undefined || typeof v === "string" || typeof v === "number";
    found.push(text(x) && text(y) ? path : "", ...(text(x) && text(y) ? [] : [""]));
  };
  walk(a, b, "");
  return found.length === 1 ? found[0]! : null;
}

/** A newer saved copy under a draft: AI's descriptions join the edits (and what undo goes back to). */
function rebase(s: DraftState, now: Pipeline): DraftState {
  const before = s.saved ?? now;
  const join = (p: Pipeline) => mergeDescriptions(p, before, now);
  return { ...s, saved: now, draft: s.draft && join(s.draft), past: s.past.map(join), future: s.future.map(join), theirs: null };
}

export function draftReducer(s: DraftState, a: DraftAction): DraftState {
  const now = s.draft ?? s.saved;
  switch (a.type) {
    case "loaded": {
      if (!s.saved || a.pipeline === s.saved) return { ...s, saved: a.pipeline };
      if (onlyDescribed(s.saved, a.pipeline)) return rebase(s, a.pipeline);
      if (!isDirty(s)) return { ...emptyDraft, saved: a.pipeline };
      // The other save is what this draft already has.
      if (sameDesign(s.draft!, a.pipeline)) return { ...s, saved: a.pipeline, draft: null, theirs: null };
      return { ...s, theirs: a.pipeline };
    }
    case "edit": {
      if (!now) return s;
      const next = a.fn(now);
      if (same(next, now)) return s;
      const path = changedText(now, next);
      const goesOn = path !== null && s.typing?.path === path && a.at - s.typing.at < TYPING_MS;
      return { ...s, draft: next, past: goesOn ? s.past : [...s.past, now].slice(-MOST_UNDO), future: [], typing: path === null ? null : { path, at: a.at } };
    }
    case "undo": {
      const to = s.past.at(-1);
      if (!to || !now) return s;
      return { ...s, draft: to, past: s.past.slice(0, -1), future: [now, ...s.future], typing: null };
    }
    case "redo": {
      const to = s.future[0];
      if (!to || !now) return s;
      return { ...s, draft: to, past: [...s.past, now], future: s.future.slice(1), typing: null };
    }
    case "discard":
    case "load-theirs":
      return { ...emptyDraft, saved: s.theirs ?? s.saved };
    case "saved":
      // Edits made while it was being saved stay, as edits to what is saved now.
      return { ...rebase(s, a.stored), ...(!s.draft || same(s.draft, a.sent) ? { draft: null } : {}), typing: null };
    case "conflict":
      return { ...s, theirs: a.theirs };
    case "keep-mine":
      return s.theirs ? { ...s, saved: s.theirs, theirs: null } : s;
  }
}

export type SaveResult =
  | { kind: "saved"; stored: Pipeline; stopped: boolean }
  | { kind: "conflict"; theirs: Pipeline }
  | { kind: "failed"; message: string };

type Caller = <T>(cmd: string, args: unknown) => Promise<CallResult<T>>;

/**
 * Saves a draft made from `base`, unless the saved pipeline has other changes since. The build number
 * is read before the pipeline, so it is never newer than the copy compared here, and the engine
 * refuses the save when a newer build has landed in between.
 */
export async function saveDraft(call: Caller, id: string, draft: Pipeline, base: Pipeline): Promise<SaveResult> {
  for (let tries = 0; ; tries++) {
    const live = await call<{ version?: { version: number } | null }>("pipeline.live", { id });
    if (!live.ok) return { kind: "failed", message: live.error.message };
    const now = await call<Pipeline>("pipeline.show", { id });
    if (!now.ok) return { kind: "failed", message: now.error.message };
    if (!onlyDescribed(base, now.result)) return { kind: "conflict", theirs: now.result };
    const config = { ...mergeDescriptions(draft, base, now.result), ...own(now.result) };
    const r = await call<{ pipeline?: Pipeline; problems: Problem[]; stopped: boolean }>("pipeline.put", { config, ...(live.result.version ? { base: live.result.version.version } : {}) });
    if (r.ok) return { kind: "saved", stored: r.result.pipeline ?? config, stopped: r.result.stopped };
    // Somebody saved in that moment: look again, and ask only when it changed the design.
    if (r.error.code !== "conflict" || tries >= 3) return { kind: "failed", message: r.error.message };
  }
}
