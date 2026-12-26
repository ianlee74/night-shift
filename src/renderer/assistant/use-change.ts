import { useRef } from "react";
import { fingerprint, pipelineEditor, type PageId, type Params } from "../lib";
import { clearUnsaved, confirmLeave } from "../unsaved";
import { offerChange } from "../waiting-change";
import type { Action, ChangeOffer } from "./entries";
import { exec } from "./exec";

/** The buttons under an answer that put a change to a pipeline in its editor. */
export function useChange({ go, note, dock }: {
  go(page: PageId, params?: Params): void;
  note(text: string, tone?: "bad" | "ok", actions?: Action[]): void;
  /** Puts the panel beside the page. */
  dock(): void;
}) {
  /** The change last put in an editor: which pipeline, the fingerprint it was made from, and its own. */
  const lastApplied = useRef<{ pipeline: string; base: string; fp: string } | null>(null);

  /**
   * Puts a change the AI offered in its pipeline's editor as unsaved changes, opening the canvas
   * if it isn't open (and asking about unsaved work on the page that closes). Saves nothing. If the
   * pipeline has changed since the change was offered, it asks first, since the change would undo
   * what changed.
   */
  const applyChange = async (c: ChangeOffer) => {
    // Trying another option from the same answer replaces the one put in before; that isn't a change by the owner.
    const after = lastApplied.current;
    const ed = pipelineEditor();
    const here = ed?.pipeline === c.pipeline;
    if (!here && ed?.dirty()) return note("Another pipeline is open with unsaved changes. Save or discard them first, then click the change again.", "bad");
    // A canvas that is still loading takes the change when it has.
    const now = (here ? ed!.current() : null) ?? (await exec("pipeline.show", { id: c.pipeline }));
    if (!now) return note("That pipeline doesn't exist any more.", "bad");
    const fp = fingerprint(now);
    const fresh = fp === c.base || (after?.pipeline === c.pipeline && after.base === c.base && after.fp === fp);
    const changed = () => note(`The pipeline has changed since this was suggested, so "${c.label}" would undo those changes. Ask again, or put it in anyway.`, "bad", [{ label: "Put it in anyway", change: { ...c, force: true } }]);
    if (!c.force && !fresh) return changed();
    if (!here) {
      if (!(await confirmLeave())) return note(`"${c.label}" isn't in the editor: you stayed on this page.`);
      // They agreed to leave it, so opening the canvas doesn't ask again.
      clearUnsaved();
    }
    dock();
    const open = pipelineEditor();
    if (open?.pipeline === c.pipeline && open.current()) {
      // It may have loaded, or been edited, while this waited.
      if (fingerprint(open.current()) !== fp) return changed();
      open.apply(c.config);
    } else {
      const put = offerChange(c.pipeline, c.config, fp);
      if (open?.pipeline !== c.pipeline) go("pipelines", { id: c.pipeline, mode: "edit" });
      const how = await put;
      if (how === "changed") return changed();
      if (how === "closed") return note(`"${c.label}" isn't in the editor: the pipeline was closed before it had loaded.`, "bad");
    }
    lastApplied.current = { pipeline: c.pipeline, base: c.base, fp: fingerprint(c.config) };
    note(`Put "${c.label}" in the editor. It isn't saved: check it, then Save to keep it or Discard to drop it.`, "ok");
  };

  return { applyChange };
}
