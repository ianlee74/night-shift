import path from "node:path";
import type { Link } from "../sdk/index.js";
import { refStringMatches } from "../shared/reference.js";
import { CANCEL_STATE, isTest, REVERT_PUSHED, DELETE_SHARED } from "./engine-common.js";
import { revertPushed, remoteHead } from "./git-workspace.js";
import { scheduled, type PipelineConfig, flattenSubpipelines, ERROR, targets, type Step } from "./graph.js";
import type { WorkRow } from "./store.js";
import { normalize } from "./validate.js";
import type { Engine } from "./engine.js";

/** What is left to do of a cancel, kept with the item so a restart carries on with it. */
interface CancelTodo {
  again?: boolean;
  retry?: boolean;
  revert?: boolean;
  phase: "undo" | "when" | "after";
  /** Steps whose function has undone its work. */
  undone?: string[];
  /** The When cancelled steps still to run, the ones done, and the one being run. */
  queue?: string[];
  visited?: string[];
  at?: string;
}

function settled(steps: Promise<unknown>[]) {
  if (!steps.length) return Promise.resolve();
  return new Promise<void>((res) => {
    const t = setTimeout(res, 60_000);
    t.unref?.();
    Promise.allSettled(steps).then(() => (clearTimeout(t), res()));
  });
}

/** Cancelling an item: stopping its steps, undoing what it made, and its When cancelled steps. A restart carries on with it. One part of the engine (engine.ts), which it reaches as `e`. */
export class Cancels {
  /** The same items: their undo, to wait for. */
  private undoRuns = new Map<number, Promise<unknown>>();

  constructor(private readonly e: Engine) {}

  /**
   * Cancels the whole run: every branch stops, then what its actions made is undone, newest first,
   * then the pipeline's When cancelled steps run ({@link whenCancelled}). Afterwards:
   * - `retry`: its trigger may take the source in again at its next check (as a new item);
   * - `never`: this pipeline never takes the source in again, even if it leaves the search and comes back;
   * - `again`: it is run again at once ({@link runAgain});
   * - none: as before, it isn't taken in again while the source is unchanged.
   */
  cancel(id: number, o: { again?: boolean; retry?: boolean; never?: boolean; revert?: boolean } = {}) {
    const w = this.e.mustWork(id);
    if (w.stage === "done" || w.stage === "cancelled") throw new Error(`It's already ${w.stage}`);
    if ([o.again, o.retry, o.never].filter(Boolean).length > 1) throw new Error("Choose one of again, retry and never");
    if (o.again) {
      if (!this.e.store.getConfig("pipeline", w.pipeline)) throw new Error(`Its pipeline, ${w.pipeline}, was deleted, so it can't run again`);
      const hold = this.e.holdOf(this.e.store.getConfig("pipeline", w.pipeline));
      if (hold) throw new Error(this.e.holdMessage(hold));
    }
    const steps = this.stopLive(id);
    this.e.chatting.get(id)?.abort();
    const after = o.again ? ", then running it again" : o.retry ? "; it can be picked up again" : o.never ? `; ${this.e.store.getConfig("pipeline", w.pipeline)?.name ?? w.pipeline} won't take it again` : "";
    this.e.store.tx(() => {
      this.e.finish(id, "cancelled", "cancelled", `Cancelled by you. Undoing what was done for it${after}.`);
      this.e.store.clearBlocked(id);
      if (o.never) this.e.state(id, CANCEL_STATE).set("never", true);
      this.e.state(id, CANCEL_STATE).set("todo", { phase: "undo", again: !!o.again, retry: !!o.retry, revert: !!o.revert } satisfies CancelTodo);
    });
    this.carryOutCancel(id, steps);
  }

  /** Does what's left of a cancel, from the note kept with the item. Each part is ticked off as it ends, so a restart goes on where this stopped. */
  carryOutCancel(id: number, steps: Promise<unknown>[] = []) {
    const st = this.e.state(id, CANCEL_STATE);
    const todo = () => st.get<CancelTodo>("todo");
    const go = async (phase: CancelTodo["phase"], next: CancelTodo["phase"], run: (t: CancelTodo) => Promise<unknown>) => {
      const t = todo();
      if (this.e.stopping || t?.phase !== phase) return;
      await run(t);
      if (!this.e.stopping) st.set("todo", { ...todo()!, phase: next });
    };
    this.e.cancelling.add(id);
    const undone = settled(steps)
      .then(() => go("undo", "when", (t) => this.undoAll(id, false, !!t.revert)))
      .then(() => go("when", "after", () => this.whenCancelled(id)))
      .finally(() => this.e.cancelling.delete(id));
    // So an item that cancelled this one (it made its source) can wait for the undo to finish.
    this.undoRuns.set(
      id,
      undone.then(
        () => this.undoRuns.delete(id),
        () => this.undoRuns.delete(id),
      ),
    );
    this.e.track(
      undone
        .then(() => (this.e.stopping ? undefined : this.e.removeItemFolders(id)))
        .then(() => {
          const t = todo();
          if (this.e.stopping || t?.phase !== "after") return;
          this.e.store.tx(() => {
            st.del("todo");
            if (t.retry) this.letRetake(id);
            if (!t.again) return;
            try {
              this.e.runAgain(id);
            } catch (e) {
              this.e.store.event(id, "error", `Couldn't run it again: ${(e as Error).message}`);
            }
          });
        }),
    );
  }

  /** After a cancel with retry: its trigger's record of the source is dropped, so the next check takes it in as new work. */
  private letRetake(id: number) {
    const w = this.e.store.work(id);
    if (!w || !w.trigger) return;
    const p = this.e.store.getConfig("pipeline", w.pipeline);
    const t = p?.triggers.find((x) => x.id === w.trigger);
    if (!t || scheduled(t)) return;
    if (this.e.store.forgetSeen(w.pipeline, w.origin_connector, w.origin_ref, id)) this.e.store.event(id, "note", `${p!.name} can take ${w.origin_ref} in again at its next check, if it still matches.`);
  }

  /** Whether the item was cancelled with "never run it again here". */
  keptOut(workId: number | null | undefined): boolean {
    if (!workId) return false;
    const w = this.e.store.work(workId);
    return w?.stage === "cancelled" && !!this.e.state(workId, CANCEL_STATE).get<boolean>("never");
  }

  /** The pipeline's When cancelled sub-pipeline, if it has one (the pipeline as it is now). */
  private whenCancelledOf(pipeline: string): { g: PipelineConfig; first: string[]; name: string } | undefined {
    const raw = this.e.store.getConfig("pipeline", pipeline);
    if (!raw) return undefined;
    const drawn = normalize(raw);
    const sp = drawn.subpipelines?.find((x) => x.when === "cancelled");
    if (!sp) return undefined;
    const first = drawn.edges.filter((e) => e.from === sp.id).map((e) => e.to);
    return first.length ? { g: flattenSubpipelines(drawn), first, name: sp.name } : undefined;
  }

  /** The steps a cancel would run from the pipeline's When cancelled sub-pipeline, in order (for the Cancel dialog). */
  whenCancelledPlan(id: number): { name: string; steps: { id: string; name: string }[] } | null {
    const wc = this.whenCancelledOf(this.e.mustWork(id).pipeline);
    if (!wc) return null;
    const seen = new Set<string>();
    const out: { id: string; name: string }[] = [];
    const walk = (ids: string[]) => {
      for (const sid of ids) {
        if (seen.has(sid)) continue;
        seen.add(sid);
        const s = wc.g.steps.find((x) => x.id === sid);
        if (!s || s.kind !== "action") continue;
        out.push({ id: s.id, name: s.name });
        walk([...new Set(wc.g.edges.filter((e) => e.from === sid && e.output !== ERROR).map((e) => e.to))]);
      }
    };
    walk(wc.first);
    return { name: wc.name, steps: out };
  }

  /**
   * Runs the pipeline's When cancelled steps after the undo: action steps only, one at a time,
   * following each step's output (an error ends that path). What they
   * make isn't undone. Each run is on the item's timeline.
   */
  private async whenCancelled(id: number) {
    const w = this.e.store.work(id);
    if (!w) return;
    const wc = this.whenCancelledOf(w.pipeline);
    if (!wc) return;
    // A test item writes nowhere unless you let each action go, and there's no one to ask here.
    if (isTest(w)) return void this.e.store.event(id, "note", `${wc.name}: not run, because this is a test item.`);
    const st = this.e.state(id, CANCEL_STATE);
    const left = st.get<CancelTodo>("todo");
    const visited = new Set<string>(left?.visited);
    const queue = [...(left?.queue ?? wc.first)];
    const note = (at?: string) => {
      const t = st.get<CancelTodo>("todo");
      if (t && !this.e.stopping) st.set("todo", { ...t, visited: [...visited], queue: [...queue], at } satisfies CancelTodo);
    };
    if (left?.at) {
      // Never done twice: whether it happened isn't known, and there is no one to ask after a cancel.
      const name = wc.g.steps.find((x) => x.id === left.at)?.name ?? left.at;
      this.e.store.event(id, "error", `${wc.name}: ${name} was interrupted by a restart, so it may or may not have happened. It isn't run again; check it yourself.`);
      note();
    }
    this.e.afterCancel.add(id);
    try {
      while (queue.length) {
        if (this.e.stopping) return;
        const sid = queue.shift()!;
        if (visited.has(sid)) continue;
        visited.add(sid);
        note(sid);
        const step = wc.g.steps.find((x) => x.id === sid);
        if (!step) continue;
        if (step.kind !== "action") {
          this.e.store.event(id, "error", `${wc.name}: ${step.name} isn't an action, so it doesn't run after a cancel.`);
          continue;
        }
        const bid = this.e.runs.addBranch(id, step.id, "cancelled:", "done");
        const b = this.e.runs.branch(bid)!;
        const sr = this.e.runs.startStep({ workId: id, branchId: bid, pipeline: w.pipeline, step: step.id, kind: step.kind, attempt: 1, version: w.graph_version, input: { fields: this.e.itemFields(w), whenCancelled: true } });
        let output: string;
        try {
          const out = await this.e.execute(w, b, step, wc.g, sr, new AbortController().signal);
          output = out.kind === "output" ? out.output : "done";
          this.e.runs.endStep(sr, { status: "ok", output, result: "result" in out ? out.result : undefined });
          this.e.store.event(id, "step", `${wc.name}: ${step.name} → ${output}`);
        } catch (e) {
          output = ERROR;
          this.e.runs.endStep(sr, { status: "error", output: ERROR, error: (e as Error).message });
          this.e.store.event(id, "error", `${wc.name}: ${step.name} failed: ${(e as Error).message}`);
        }
        // An error ends the path: it's on the timeline, and there is no one to ask after a cancel.
        if (output !== ERROR) for (const to of targets(wc.g, step.id, output)) queue.push(to);
        note();
      }
    } finally {
      this.e.afterCancel.delete(id);
    }
  }

  /** Aborts the item's running steps and clears their tokens (a late result is ignored). Returns the steps to wait for. */
  stopLive(id: number): Promise<unknown>[] {
    const steps: Promise<unknown>[] = [];
    for (const [bid, r] of this.e.running) {
      if (r.workId !== id) continue;
      r.abort.abort();
      if (r.step) steps.push(r.step);
      this.e.runs.setBranch(bid, { token: null });
    }
    return steps;
  }

  /** What cancelling would undo, and what it can't. */
  undoPlan(id: number) {
    const w = this.e.mustWork(id);
    const links = this.e.store.view(w).links;
    return {
      /** Its pipeline was deleted: what's listed is still undone, but items other pipelines took in from what it made can't be found. */
      pipelineGone: !this.e.store.getConfig("pipeline", w.pipeline),
      undo: links.filter((l) => l.created && l.undo && !l.undo.optional && !l.undone).map((l) => ({ role: l.role, ref: l.ref, url: l.url, summary: l.undo!.summary })),
      manual: links.filter((l) => l.created && !l.undo).map((l) => ({ role: l.role, ref: l.ref, url: l.url, title: l.title })),
      /** Undone only when you ask (cancel with revert): commits it pushed to a branch it shares with other items. */
      optional: links.filter((l) => l.created && l.undo?.optional && !l.undone).map((l) => ({ role: l.role, ref: l.ref, url: l.url, summary: l.undo!.summary })),
      ...this.madePlan(id, links),
      /** The pipeline's When cancelled steps, run after the undo. */
      whenCancelled: this.whenCancelledPlan(id),
    };
  }

  /**
   * The project's items that came from something this item made (an issue it opened, picked up by
   * another pipeline) and that cancelling it would reach: open ones are cancelled with it, done ones
   * are kept.
   */
  private madePlan(id: number, links: Link[]) {
    const w = this.e.mustWork(id);
    const cascade: { id: number; pipeline: string; title: string; ref: string }[] = [];
    const kept: { id: number; pipeline: string; title: string; ref: string }[] = [];
    for (const l of links) {
      if (!l.made || !l.undo || l.undo.optional || l.undone) continue;
      for (const x of this.itemsFrom(w, l.ref)) (x.stage === "done" ? kept : x.stage === "cancelled" ? [] : cascade).push({ id: x.id, pipeline: x.pipeline, title: x.title, ref: l.ref });
    }
    return { cascade, kept };
  }

  /** The other items of this item's project whose source is `ref` (case ignored), in any of its pipelines. */
  private itemsFrom(w: WorkRow, ref: string): WorkRow[] {
    const project = this.e.projectOf(w.pipeline)?.id;
    if (!project) return [];
    return this.e.store
      .listWork({ ref, limit: 500 })
      .filter((x) => x.id !== w.id && this.e.store.getConfig("pipeline", x.pipeline)?.project === project && refStringMatches(x.origin_ref, undefined, ref.toLowerCase()));
  }

  /**
   * After something this item made was undone (its issue closed): cancels the project's open items
   * that came from it, each with its own undo (so it goes on down the chain), and waits until their
   * undo has finished. Done items are kept, and said so.
   */
  private async cancelMadeFrom(w: WorkRow, l: Link) {
    if (!this.e.projectOf(w.pipeline)) {
      if (!this.e.store.getConfig("pipeline", w.pipeline)) this.e.store.event(w.id, "undo", `Didn't look for items that came from ${l.ref}: its pipeline, ${w.pipeline}, was deleted and its project isn't known. Cancel them yourself if there are any.`);
      return;
    }
    const waits: Promise<unknown>[] = [];
    for (const x of this.itemsFrom(w, l.ref)) {
      if (x.stage === "done") {
        this.e.store.event(w.id, "undo", `Kept #${x.id} (${x.pipeline}), from ${l.ref}: it's done`);
        continue;
      }
      if (x.stage === "cancelled") continue;
      try {
        this.cancel(x.id);
        this.e.store.event(x.id, "log", `Cancelled by #${w.id}, which made ${l.ref} and was cancelled`);
        this.e.store.event(w.id, "undo", `Cancelled #${x.id} (${x.pipeline}), from ${l.ref}`);
        const run = this.undoRuns.get(x.id);
        if (run) waits.push(run);
      } catch (e) {
        this.e.store.event(w.id, "error", `Couldn't cancel #${x.id}, from ${l.ref}: ${(e as Error).message}`);
      }
    }
    await Promise.all(waits);
  }

  async undoAgain(id: number) {
    const w = this.e.mustWork(id);
    if (w.stage !== "cancelled") throw new Error(`#${id} isn't cancelled`);
    if (this.e.cancelling.has(id) || this.e.undoing.has(id)) throw new Error(`What was done for #${id} is still being undone; wait for that to finish`);
    const before = this.undoPlan(id).undo.length;
    await this.undoAll(id, true, false);
    const left = this.undoPlan(id).undo.length;
    return { undone: before - left, left };
  }

  private async undoAll(id: number, linksOnly = false, optional = false) {
    this.e.undoing.add(id);
    try {
      await this.undoAllNow(id, linksOnly, optional);
    } finally {
      this.e.undoing.delete(id);
    }
  }

  private async undoAllNow(id: number, linksOnly: boolean, optional = false) {
    const w = this.e.store.work(id)!;
    if (!linksOnly) {
      // Steps of every version the item ran on (newest version wins), so a step a later version removed is still undone.
      const versions = (this.e.d.db.prepare("SELECT DISTINCT graph_version AS v FROM step_runs WHERE work_id = ? AND graph_version IS NOT NULL").all(id) as { v: number }[]).map((r) => r.v);
      if (w.graph_version != null && !versions.includes(w.graph_version)) versions.push(w.graph_version);
      versions.sort((a, b) => b - a);
      const seen = new Set<string>();
      const all: Step[] = [];
      const missing: number[] = [];
      for (const v of versions) {
        const raw = this.e.runs.graphAt(w.pipeline, v);
        if (!raw) {
          missing.push(v);
          continue;
        }
        const steps: Step[] = [];
        for (const s of normalize(raw).steps) if (!seen.has(s.id)) (seen.add(s.id), steps.push(s));
        all.push(...steps.reverse());
      }
      if (missing.length) {
        // Without the version's graph there's no telling which of its steps had a function with an undo.
        const ran = Object.keys(this.e.runs.visits(w)).filter((sid) => !seen.has(sid));
        this.e.store.event(
          id,
          "error",
          `Couldn't undo the steps' own work: version ${missing.join(", ")} of ${w.pipeline} ${missing.length === 1 ? "is" : "are"} no longer kept${ran.length ? ` (steps ${ran.join(", ")})` : ""}. Check what they did and reverse it yourself.`,
        );
      }
      for (const s of all) {
        const fn = s.function ? this.e.d.registry.functions.get(s.function) : s.code?.module ? this.e.d.registry.functions.get(s.code.module) : undefined;
        if (!fn?.undo || !this.e.runs.visits(w)[s.id]) continue;
        const st = this.e.state(id, CANCEL_STATE);
        if (this.e.stopping) return;
        if (st.get<CancelTodo>("todo")?.undone?.includes(s.id)) continue;
        try {
          const b = this.e.runs.branches(id).find((x) => x.step === s.id)!;
          const name = (s.function ?? s.code?.module)!;
          const lines = this.e.d.registry.sandboxed.has(name)
            ? ((await this.e.inSandbox(w, b, s, 0, new AbortController().signal, name, "undo")) as string[])
            : await fn.undo(this.e.fnCtx(w, b, s, 0, new AbortController().signal, fn));
          for (const l of lines) this.e.store.event(id, "undo", `${s.name}: ${l}`);
          const t = st.get<CancelTodo>("todo");
          if (t) st.set("todo", { ...t, undone: [...(t.undone ?? []), s.id] } satisfies CancelTodo);
        } catch (e) {
          if (this.e.stopping) return;
          this.e.store.event(id, "error", `${s.name} couldn't undo its work: ${(e as Error).message}`);
        }
      }
    }
    const links = this.e.store.view(this.e.store.work(id)!).links;
    for (let i = links.length - 1; i >= 0; i--) {
      const l = links[i]!;
      if (!l.created || l.undone) continue;
      if (this.e.stopping) return;
      if (!l.undo) {
        if (!linksOnly) this.e.store.event(id, "undo", `Not undone (no way to reverse it): ${l.role === "write" ? "" : `${l.role ?? "link"} `}${l.title ?? l.ref}${l.url ? ` ${l.url}` : ""}`);
        continue;
      }
      if (l.undo.optional && !optional) {
        if (!linksOnly) this.e.store.event(id, "undo", `Kept (you didn't choose Revert my commits): ${l.title ?? l.ref}`);
        continue;
      }
      try {
        const did = await this.runUndo(id, w.pipeline, l);
        this.e.store.tx(() => {
          this.e.store.markUndone(id, i);
          if (did) this.e.store.event(id, "undo", `Undone: ${l.undo!.summary}`);
        });
      } catch (e) {
        // Closing the app cut it off: the next start does it again.
        if (this.e.stopping) return;
        this.e.store.event(id, "error", `Couldn't undo "${l.undo.summary}": ${(e as Error).message}`);
        continue;
      }
      // Closed first, so no trigger takes it in again while its items are cancelled.
      if (l.made) await this.cancelMadeFrom(w, l);
    }
  }

  /** Runs one recorded undo: a connector tool, or one Night Shift does itself (branches it pushed). False: there was nothing to do, or it was kept on purpose (said on the timeline). */
  private async runUndo(id: number, pipeline: string, l: Link): Promise<boolean> {
    const u = l.undo!;
    if (u.tool === REVERT_PUSHED) {
      const x = u.input as { branch: string; base: string; checkout: string; from: string | null; to: string };
      const r = await revertPushed({ checkout: x.checkout, root: path.join(this.e.d.home, "workspaces", String(id)), branch: x.branch, defaultBranch: x.base, from: x.from, to: x.to });
      this.e.store.event(id, "undo", `Reverted ${r.reverted} commit${r.reverted === 1 ? "" : "s"} on ${x.branch}`);
      return r.reverted > 0;
    } else if (u.tool === DELETE_SHARED) {
      const x = u.input as { repo: string; branch: string; checkout: string; head: string };
      const kept = (at: string) => (this.e.store.event(id, "undo", `Kept ${x.branch}: others pushed to it after this item (it's at ${at.slice(0, 12)}). Delete it yourself if you mean to.`), false);
      // The checkout may be gone or out of reach: the code host checks the commit too.
      const now = await remoteHead(x.checkout, x.branch).catch(() => undefined);
      if (now === null) return (this.e.store.event(id, "undo", `${x.branch} is already gone from ${x.repo}`), false);
      if (now && now !== x.head) return kept(now);
      const r = (await this.e.gateway.callAsOwner(l.connector, "delete_branch", { repo: x.repo, branch: x.branch, sha: x.head }, id, pipeline)) as { deleted?: string | null; head?: string } | null;
      if (r?.deleted === null) return kept(r.head ?? "another commit");
    } else await this.e.gateway.callAsOwner(l.connector, u.tool, u.input, id, pipeline);
    return true;
  }

  /** Records something an action made. When the item was already cancelled (a late write), it's undone at once (an optional undo never is). */
  recordCreated(workId: number, link: Link) {
    // What a When cancelled step makes is meant to stay.
    if (this.e.afterCancel.has(workId)) link = { ...link, undo: undefined };
    const late = link.undo && !link.undo.optional && this.e.store.work(workId)?.stage === "cancelled";
    const index = this.e.store.addLink(workId, late ? { ...link, undone: true } : link);
    if (link.created) this.e.store.event(workId, "created", `Made ${link.role ?? "something"}: ${link.title ?? link.ref}`, { connector: link.connector, ref: link.ref, url: link.url });
    if (!late || index === undefined) return;
    const u = link.undo!;
    this.e.track(
      this.runUndo(workId, this.e.store.work(workId)?.pipeline ?? "", link)
        .then((did) => did && this.e.store.event(workId, "undo", `Undone (it landed after the cancel): ${u.summary}`))
        .catch((e) => this.e.store.event(workId, "error", `Couldn't undo "${u.summary}": ${(e as Error).message}`)),
    );
  }
}
