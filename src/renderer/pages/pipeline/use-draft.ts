import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useCall } from "../../lib";
import { useUnsaved } from "../../unsaved";
import { draftReducer, emptyDraft, isDirty, saveDraft, type SaveResult } from "./draft-state";
import type { Pipeline } from "./types";

export const unsavedKey = (id: string) => `pipeline:${id}`;

/** The canvas's draft of a saved pipeline (draft-state.ts), kept in step with what the engine holds. */
export function usePipelineDraft(id: string) {
  const loaded = useCall<Pipeline>("pipeline.show", { id }, ["config.changed"]);
  const [s, dispatch] = useReducer(draftReducer, emptyDraft);
  const [saving, setSaving] = useState(false);
  /** The owner has yet to say what to do about a save made elsewhere. */
  const [asking, setAsking] = useState(false);
  const data = loaded.data;
  useEffect(() => {
    if (data) dispatch({ type: "loaded", pipeline: data });
  }, [data]);
  const dirty = isDirty(s);
  const p = s.draft ?? s.saved;
  useUnsaved(unsavedKey(id), dirty, `the pipeline ${p?.name ?? id}`);

  const state = useRef(s);
  state.current = s;
  const busy = useRef(false);
  /** `over`: the newer copy the owner chose to write over. */
  const save = useCallback(
    async (over?: Pipeline): Promise<SaveResult | null> => {
      const { draft, saved } = state.current;
      if (!draft || !saved || busy.current) return null;
      busy.current = true;
      setSaving(true);
      setAsking(false);
      try {
        const r = await saveDraft((cmd, args) => window.nightShift.call(cmd, args), id, draft, over ?? saved);
        if (r.kind === "saved") dispatch({ type: "saved", sent: draft, stored: r.stored });
        if (r.kind === "conflict") {
          dispatch({ type: "conflict", theirs: r.theirs });
          setAsking(true);
        }
        return r;
      } finally {
        busy.current = false;
        setSaving(false);
      }
    },
    [id],
  );

  return {
    /** The draft, or the saved pipeline when nothing is edited. */
    p,
    saved: s.saved,
    draft: s.draft,
    dirty,
    saving,
    theirs: s.theirs,
    asking: asking && !!s.theirs,
    canUndo: s.past.length > 0,
    canRedo: s.future.length > 0,
    error: loaded.error,
    reload: loaded.reload,
    edit: useCallback((fn: (p: Pipeline) => Pipeline) => dispatch({ type: "edit", fn, at: Date.now() }), []),
    undo: useCallback(() => dispatch({ type: "undo" }), []),
    redo: useCallback(() => dispatch({ type: "redo" }), []),
    discard: useCallback(() => dispatch({ type: "discard" }), []),
    keepEditing: useCallback(() => setAsking(false), []),
    loadTheirs: useCallback(() => (setAsking(false), dispatch({ type: "load-theirs" })), []),
    save: useCallback(() => save(), [save]),
    saveMine: useCallback(() => save(state.current.theirs ?? undefined), [save]),
  };
}
