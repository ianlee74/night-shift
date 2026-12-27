import { useEffect } from "react";

/**
 * The one list of unsaved work: the pipeline canvas and every settings form add themselves while they
 * hold changes, and whatever would close them (moving to another page, switching project, a clicked
 * notification, closing the window, updating) asks `confirmLeave` first.
 */

/** What has unsaved changes, by key, as the dialog names it ("the pipeline Triage"). */
const dirty = new Map<string, string>();
const watchers = new Set<() => void>();
/** The question on screen: one at a time, however many things ask. */
let asking: { labels: string[]; answer(leave: boolean): void; promise: Promise<boolean> } | null = null;

const changed = () => {
  for (const f of [...watchers]) f();
};

/** The dialog and the window's close handler follow the list. */
export function watchUnsaved(f: () => void): () => void {
  watchers.add(f);
  return () => {
    watchers.delete(f);
  };
}

/** Adds, renames (with a label) or removes (null) an entry. Components use `useUnsaved`. */
export function setUnsaved(key: string, label: string | null) {
  if ((dirty.get(key) ?? null) === label) return;
  if (label === null) dirty.delete(key);
  else dirty.set(key, label);
  changed();
}

export const hasUnsaved = () => dirty.size > 0;
export const unsavedLabels = () => [...new Set(dirty.values())];

/**
 * Forgets an entry (or all of them) at once. For code that has just saved or deleted the thing and
 * then moves on in the same tick, before React has had a chance to clear its `dirty`.
 */
export function clearUnsaved(key?: string) {
  if (key === undefined) {
    if (!dirty.size) return;
    dirty.clear();
    changed();
  } else setUnsaved(key, null);
}

/** Registers unsaved work while `isDirty`, and takes it off the list when the component goes. */
export function useUnsaved(key: string, isDirty: boolean, label: string): void {
  useEffect(() => {
    setUnsaved(key, isDirty ? label : null);
  }, [key, isDirty, label]);
  useEffect(() => () => setUnsaved(key, null), [key]);
}

/** The question the dialog is to show now, or null. */
export const leaveQuestion = () => asking;

/**
 * Whether it's all right to leave: true at once when nothing is unsaved, otherwise after the owner
 * answers the "Leave without saving?" dialog. Asking again while it is open waits for the same answer.
 * With a key it asks only about that entry, for what closes no more than one part of a page.
 */
export function confirmLeave(key?: string): Promise<boolean> {
  if (key === undefined ? !dirty.size : !dirty.has(key)) return Promise.resolve(true);
  if (asking) return asking.promise;
  let done!: (v: boolean) => void;
  const promise = new Promise<boolean>((r) => (done = r));
  asking = {
    labels: key === undefined ? unsavedLabels() : [dirty.get(key)!],
    promise,
    answer(leave) {
      asking = null;
      done(leave);
      changed();
    },
  };
  changed();
  return promise;
}

/** Runs `go` now when nothing is unsaved (or the entry `key` isn't), or once the owner agrees to leave. */
export function leaving(go: () => void, key?: string) {
  if (key === undefined ? !dirty.size : !dirty.has(key)) return go();
  void confirmLeave(key).then((ok) => {
    if (ok) go();
  });
}
