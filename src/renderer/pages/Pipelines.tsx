import { useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog, Err, Field, Loading, Modal, type JsonSchema, type ModelsByProvider } from "../components";
import { copyIds, fragmentOf, fragmentText, pasteFragment, readFragment } from "./pipeline/clipboard";
import { askInAssistant, call, copy, useAction, useCall, useEditorHandle, useNav, useProject, useViewing } from "../lib";
import { pipelineProjectLabel } from "../project-avatar";
import { PipelineRows } from "./home/PipelineRows";
import { ExportView } from "./pipeline/FileTab";
import { clearUnsaved, leaving } from "../unsaved";
import { ConflictDialog, InspectorEdge, MoreMenu, useCanvasRoom } from "./pipeline/CanvasFrame";
import { NARROW } from "./pipeline/canvas-view";
import { latest } from "./pipeline/latest";
import { readDelays, writeDelays } from "./pipeline/raw-text";
import { RawInput } from "./pipeline/RawInput";
import { renameBox } from "./pipeline/refs";
import { unsavedKey, usePipelineDraft } from "./pipeline/use-draft";
import { NewPipeline } from "./pipeline/NewPipeline";
import { GraphCanvas, W, type Sel } from "./pipeline/GraphCanvas";
import { LiveSummary } from "./pipeline/LiveSummary";
import { drainLabel, drainTitle } from "./pipeline/drain";
import { ToolPanel } from "./pipeline/AddTools";
import { DocsButton } from "./pipeline/SampleDocs";
import type { SampleDocsInfo } from "../../shared/samples";
import { Versions } from "./pipeline/Versions";
import { UpgradeDialog } from "./pipeline/UpgradeDialog";
import { noticeBlocked, noticeText, setLabel, type LatestInfo, type SampleUpdate } from "./pipeline/sample-update";
import { Setup, missingNotice, type RequirementsResult } from "./pipeline/Setup";
import { checkOnOpen } from "./pipeline/setup-notice";
import { snap } from "./pipeline/geometry";
import { autoArrange } from "./pipeline/layout";
import { boxes } from "./pipeline/boxes";
import { applyMoves, selIds, selOf, withoutBoxes } from "./pipeline/selection";
import { EdgeInspector, StepInspector, SubInspector, TriggerInspector, type InspectorCtx } from "./pipeline/Inspector";
import { freshId, nextSubColor, outputsOf, subsOf, withoutSub, STEP_KINDS, type Connector, type Edge, type FunctionInfo, type Live, type Pipeline, type Problem, type Step, type StepKind, type Trigger } from "./pipeline/types";
import "./pipeline/graph.css";

/**
 * Pipelines: the list (one row each, as on Home) and making a new one; a pipeline opens on its
 * canvas. Live shows where items are now; Edit changes the graph as a draft that Save checks and
 * stores (a pipeline with errors is saved but can't run). New and imported pipelines arrive stopped.
 */

export type { Pipeline } from "./pipeline/types";

export function Pipelines() {
  const nav = useNav();
  const [open, setOpen] = useState<string | null>(nav.params.id ?? null);
  // Home's first run links here with `new`: the wizard opens once. It lives here, not in the list,
  // so coming back from a canvas shows the list again.
  const [making, setMaking] = useState(!!nav.params.new && !nav.params.id);
  // A pipeline just made (a sample, an import) is checked for what it needs set up when it opens.
  const [fresh, setFresh] = useState<string | null>(null);
  // New from latest: New pipeline at a sample's setup page, prefilled from the pipeline it replaces.
  const [latest, setLatest] = useState<LatestInfo | null>(null);
  if (latest)
    return (
      <NewPipeline
        latest={latest}
        onClose={() => setLatest(null)}
        onOpen={(id) => (setLatest(null), setFresh(id), setOpen(id))}
      />
    );
  if (open) return <Canvas key={open} id={open} check={fresh === open} onBack={() => setOpen(null)} onNewLatest={setLatest} />;
  return <List onOpen={setOpen} onMade={setFresh} making={making} setMaking={setMaking} />;
}

// ───────────────────────── list and new ─────────────────────────

function List({ onOpen, onMade, making, setMaking }: { onOpen(id: string): void; onMade(id: string): void; making: boolean; setMaking(v: boolean): void }) {
  if (making)
    return (
      <NewPipeline
        onClose={() => setMaking(false)}
        onOpen={(id) => (onMade(id), onOpen(id))}
      />
    );
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Pipelines</h2>
          <span className="grow" />
          <button className="primary" onClick={() => setMaking(true)} data-testid="pipeline-new-open">
            New pipeline
          </button>
        </div>
        <PipelineRows bulk />
      </section>
    </div>
  );
}

// ───────────────────────── canvas ─────────────────────────

/** The notice under the canvas's top bar when a newer version of the pipeline's sample is out. */
function SampleUpdateNotice({ u, setIds, blocked, onReview, onSet, onNew, onDismiss }: { u: SampleUpdate; setIds: string[]; blocked?: string; onReview(): void; onSet(): void; onNew(): void; onDismiss(): void }) {
  const set = setLabel(u, setIds);
  return (
    <p className="pc-notice" data-testid="sample-update">
      <span aria-hidden>ⓘ</span>
      <span>{noticeText(u)}</span>
      {u.upgrade && (
        <button className="small" disabled={!!blocked} title={blocked} onClick={onReview} data-testid="review-upgrade">
          Review upgrade…
        </button>
      )}
      <button className="small" disabled={!!blocked} title={blocked} onClick={onNew} data-testid="new-from-latest">
        New from latest…
      </button>
      {set && (
        <button className="small" disabled={!!blocked} title={blocked} onClick={onSet} data-testid="upgrade-set">
          {set}
        </button>
      )}
      <button className="small" disabled={!!blocked} title={blocked} onClick={onDismiss} data-testid="dismiss-update">
        Dismiss
      </button>
    </p>
  );
}

function useModules() {
  const mods = useCall<{ types: { kind: string; name: string; querySchema?: JsonSchema | null; itemData?: Record<string, string> | null; codeHost?: { repoHint: string } | null; wholeResults?: boolean; trustGate?: boolean; hideable?: boolean; answerable?: boolean }[] }>("module.list", {}, []);
  const find = (type: string) => mods.data?.types.find((t) => t.kind === "connector" && t.name === type);
  return { querySchema: (type: string) => find(type)?.querySchema ?? null, itemData: (type: string) => find(type)?.itemData ?? null, codeHost: (type: string) => !!find(type)?.codeHost, wholeResults: (type: string) => !!find(type)?.wholeResults, trustGate: (type: string) => !!find(type)?.trustGate, hideable: (type: string) => !!find(type)?.hideable, answerable: (type: string) => !!find(type)?.answerable };
}

/** What kind of box an id is in this pipeline. */
const kindOf = (p: Pipeline) => (x: string): "step" | "trigger" | "sub" => (p.steps.some((s) => s.id === x) ? "step" : p.triggers.some((t) => t.id === x) ? "trigger" : "sub");

const isMac = typeof navigator !== "undefined" && /Mac/.test(`${navigator.platform} ${navigator.userAgent}`);

function Canvas({ id, onBack, check, onNewLatest }: { id: string; onBack(): void; check?: boolean; onNewLatest(l: LatestInfo): void }) {
  const d = usePipelineDraft(id);
  const { p, saved, draft, dirty, edit: update } = d;
  const sampleUpdate = useCall<{ update: SampleUpdate | null; setIds: string[]; left: string[] }>("pipeline.update-status", { id }, ["config.changed"]);
  /** The pipelines in the upgrade dialog (this one, or the whole set). */
  const [upgrading, setUpgrading] = useState<{ ids: string[]; left: string[] } | null>(null);
  const live = useCall<Live>("pipeline.live", { id }, ["work.changed", "branch.changed", "needs.changed", "config.changed", "app.ready", "trigger.checked", "app.paused"], 15_000);
  const docs = useCall<SampleDocsInfo | null>("pipeline.docs", { id }, ["config.changed"]);
  const connectors = useCall<Connector[]>("connector.list", {}, ["config.changed"]);
  const functions = useCall<FunctionInfo[]>("function.list", {}, ["config.changed"]);
  const models = useCall<ModelsByProvider>("models.list", {}, ["config.changed", "app.ready"]);
  const { querySchema, itemData, codeHost, wholeResults, trustGate, hideable, answerable } = useModules();
  const nav = useNav();
  const scope = useProject();
  const [mode, setMode] = useState<"live" | "edit">(nav.params.mode === "edit" ? "edit" : "live");
  const [sel, setSel] = useState<Sel>(null);
  useViewing({ pipeline: id, ...(sel?.kind === "step" ? { step: sel.id } : sel?.kind === "trigger" ? { trigger: sel.id } : {}) });
  const [checked, setChecked] = useState<Problem[] | null>(null);
  const [modal, setModal] = useState<"test" | "file" | "delete" | "versions" | "setup" | "discard" | null>(null);
  /** The boxes the Delete key is about to take out, until that's confirmed. */
  const [removing, setRemoving] = useState<string[] | null>(null);
  const room = useCanvasRoom((page) => (mode === "edit" ? (page < NARROW ? 56 : 202) : 0));
  const inspector = useRef<HTMLElement>(null);
  const act = useAction();
  const del = useAction();
  /** After Start and after an import: what the pipeline needs that its code host doesn't have. It never blocks. */
  const [notice, setNotice] = useState<string | null>(null);
  const checkNeeds = () =>
    call<RequirementsResult>("pipeline.requirements", { id }).then(
      (r) => setNotice(missingNotice(r.items)),
      () => {},
    );
  // Once, when the pipeline has loaded: a just-made one, or one still Not reviewed, is checked on every open.
  const checkedOnOpen = useRef(false);
  useEffect(() => {
    if (checkedOnOpen.current || !saved) return;
    checkedOnOpen.current = true;
    if (checkOnOpen({ check, unreviewed: saved.unreviewed })) void checkNeeds();
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The draft holds a change the Assistant made (until it's saved or discarded). */
  const [fromAssistant, setFromAssistant] = useState(false);
  // The Assistant sees what's here, unsaved changes included, and can put a change here unsaved.
  useEditorHandle({
    pipeline: id,
    current: () => p,
    dirty: () => dirty,
    apply: (config) => {
      update(() => structuredClone(config) as Pipeline);
      setMode("edit");
      setSel(null);
      setFromAssistant(true);
    },
  });
  // Nothing in the editor (any more) is the Assistant's: it changed nothing, or was undone or saved.
  useEffect(() => {
    if (!dirty) setFromAssistant(false);
  }, [dirty, fromAssistant]);
  // Check the draft as it changes (the engine's own checker), so problems show while editing.
  const checks = useRef(latest<Problem[]>()).current;
  useEffect(() => {
    if (!draft) return setChecked(null);
    const t = setTimeout(() => void checks.ask(call<Problem[]>("pipeline.check", { config: draft }), setChecked, (e) => setChecked([{ level: "warning", message: `Couldn't check these changes: ${e.message}` }])), 300);
    return () => (clearTimeout(t), checks.drop());
  }, [draft, checks]);
  const problems = (draft ? checked : live.data?.problems) ?? [];
  const flagged = useMemo(() => new Set(problems.filter((x) => x.level === "error" && x.at).map((x) => x.at!)), [problems]);

  // Edit mode's keys, when not typing or in a dialog: Delete (or Backspace) takes out the selected line, or
  // asks about the selected boxes; Ctrl/⌘+Z undoes, and Ctrl+Y or Ctrl/⌘+Shift+Z does it again.
  useEffect(() => {
    if (mode !== "edit" || modal || removing || upgrading || d.asking || !p) return;
    const onKey = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement | null;
      if (ev.defaultPrevented || ev.altKey || t?.closest?.("input, textarea, select, [contenteditable], [role=dialog], [role=menu], dialog, .modal")) return;
      const key = ev.key.toLowerCase();
      if (ev.ctrlKey || ev.metaKey) {
        const redo = (key === "z" && ev.shiftKey) || (key === "y" && !ev.shiftKey && !isMac);
        if (!redo && key !== "z") return;
        ev.preventDefault();
        return redo ? d.redo() : d.undo();
      }
      if (key !== "delete" && key !== "backspace") return;
      // The box the keyboard is on, unless it's part of the selection: then all of that.
      const on = t?.closest?.<HTMLElement>("[data-node]");
      const box = on?.matches(":focus-visible") ? on.dataset.node : undefined;
      const ids = box && !selIds(sel).includes(box) ? [box] : selIds(sel);
      if (ids.length) {
        ev.preventDefault();
        setRemoving(ids);
      } else if (sel?.kind === "edge") {
        ev.preventDefault();
        const { edge } = sel;
        update((g) => ({ ...g, edges: g.edges.filter((e) => !(e.from === edge.from && e.to === edge.to && (e.output ?? "") === (edge.output ?? ""))) }));
        setSel(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, sel, modal, removing, upgrading, d.asking, p]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ctrl/⌘ + C, X and V copy, cut and paste the selected boxes (Edit mode, not while typing or in a dialog).
  useEffect(() => {
    if (mode !== "edit" || modal || upgrading || !p) return;
    const skip = (ev: ClipboardEvent) => {
      if (ev.defaultPrevented || !ev.clipboardData) return true;
      const t = ev.target as HTMLElement | null;
      return !!t?.closest?.("input, textarea, select, [contenteditable], [role=dialog], [role=menu], dialog, .modal");
    };
    const take = (ev: ClipboardEvent, cut: boolean) => {
      if (skip(ev)) return;
      const ids = copyIds(p, selIds(sel));
      if (!ids.length || (typeof getSelection === "function" && getSelection() && !getSelection()!.isCollapsed)) return;
      ev.preventDefault();
      ev.clipboardData!.setData("text/plain", fragmentText(fragmentOf(p, ids)));
      const n = ids.length;
      if (cut) {
        update((g) => withoutBoxes(g, ids));
        setSel(null);
        act.setDone(`Cut ${n} ${n === 1 ? "box" : "boxes"}. Paste puts them back, and so does Undo.`);
      } else act.setDone(`Copied ${n} ${n === 1 ? "box" : "boxes"}.`);
    };
    const onCopy = (ev: ClipboardEvent) => take(ev, false);
    const onCut = (ev: ClipboardEvent) => take(ev, true);
    const onPaste = (ev: ClipboardEvent) => {
      if (skip(ev)) return;
      const f = readFragment(ev.clipboardData!.getData("text/plain"));
      if (!f) return;
      ev.preventDefault();
      if (f === "bad") return act.setError("That isn't a pipeline piece Night Shift can paste.");
      const r = pasteFragment(p, f);
      update(() => r.pipeline);
      setSel(selOf(r.ids, kindOf(r.pipeline)));
      const n = r.ids.length;
      act.setDone(`Pasted ${n} ${n === 1 ? "box" : "boxes"}.`);
      requestAnimationFrame(() => document.querySelector(`[data-testid="node-${r.ids[0]}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" }));
    };
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
    };
  }, [mode, sel, modal, upgrading, p]); // eslint-disable-line react-hooks/exhaustive-deps

  // Boxes that disappear from the pipeline (deleted, or an Assistant change) leave the selection.
  useEffect(() => {
    if (p && sel?.kind === "edge" && !p.edges.some((e) => e.from === sel.edge.from && e.to === sel.edge.to && (e.output ?? "") === (sel.edge.output ?? ""))) return setSel(null);
    if (!p || (sel?.kind !== "boxes" && sel?.kind !== "step" && sel?.kind !== "trigger" && sel?.kind !== "sub")) return;
    const here = new Set([...p.triggers.map((t) => t.id), ...p.steps.map((s) => s.id), ...subsOf(p).map((x) => x.id)]);
    const ids = selIds(sel);
    if (ids.every((x) => here.has(x))) return;
    setSel(selOf(ids.filter((x) => here.has(x)), kindOf(p)));
  }, [p, sel]);

  if (!p)
    return d.error ? (
      <div className="stack" data-testid="canvas-error">
        <div className="row">
          <button className="ghost" onClick={onBack}>
            ← Pipelines
          </button>
          <button onClick={() => void d.reload()}>Try again</button>
        </div>
        <Err error={d.error} />
      </div>
    ) : (
      <Loading />
    );
  const setEdges = (edges: Edge[]) => update((x) => ({ ...x, edges }));
  /** The Copy / Cut buttons: the same text as the keys, written with the clipboard API. */
  const copyBoxes = async (sids: string[], cut: boolean) => {
    const ids = copyIds(p, sids);
    if (!(await copy(fragmentText(fragmentOf(p, ids))))) return act.setError("Couldn't reach the clipboard.");
    const n = ids.length;
    if (cut) {
      update((g) => withoutBoxes(g, copyIds(g, sids)));
      setSel(null);
      act.setDone(`Cut ${n} ${n === 1 ? "box" : "boxes"}. Paste puts them back, and so does Undo.`);
    } else act.setDone(`Copied ${n} ${n === 1 ? "box" : "boxes"}.`);
  };
  const rename = (from: string, to: string) => {
    if (renameBox(p, from, to) === p) return;
    update((x) => renameBox(x, from, to));
    setSel((s) => (s && s.kind !== "edge" && s.kind !== "boxes" && s.id === from ? { ...s, id: to } : s));
  };
  // A new box goes under the others, beside the selected one when there is one, so it's in view.
  const free = () => {
    const at = sel && sel.kind !== "edge" && sel.kind !== "boxes" ?[...p.steps, ...p.triggers].find((x) => x.id === sel.id) : undefined;
    const ys = [...p.steps.map((s) => (s.y ?? 0) + 30 + (outputsOf(s).length + 1) * 20), ...p.triggers.map((t) => (t.y ?? 0) + 60), ...subsOf(p).map((x) => (x.y ?? 0) + 60)];
    return { x: at ? (at.x ?? 0) + W + 40 : 240, y: Math.ceil(((ys.length ? Math.max(...ys) : 0) + 40) / 10) * 10 };
  };
  const addStep = (kind: StepKind, at?: { x: number; y: number }) => {
    const sid = freshId(p, kind === "ask" ? "ask-me" : kind);
    const base: Step = { id: sid, name: STEP_KINDS.find((k) => k.kind === kind)!.label, kind, ...(at ? { x: snap(at.x), y: snap(at.y) } : free()) };
    const extra: Partial<Step> =
      kind === "decision" ? { method: "ai", prompt: "{{title}}\n{{body}}\n\nWhich is it?", outputs: ["yes", "no"] } : kind === "build" ? { mode: "text", prompt: "Write …\n\n{{title}}\n{{body}}" } : kind === "ask" ? { question: "{{title}}: go on?", outputs: ["yes", "no"] } : kind === "action" ? { function: "reply-to-source", input: { text: "" } } : kind === "wait" ? { waitSec: 3600 } : {};
    update((x) => ({ ...x, steps: [...x.steps, { ...base, ...extra }] }));
    setSel({ kind: "step", id: sid });
  };
  /** A new sub-pipeline, named "Sub-pipeline" (numbered when taken); `from` is sent to it. */
  const addSub = (at?: { x: number; y: number }, from?: { from: string; output?: string }) => {
    const sid = freshId(p, "sub");
    const taken = new Set(subsOf(p).map((x) => x.name.toLowerCase()));
    let name = "Sub-pipeline";
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `Sub-pipeline ${i}`;
    const pos = at ? { x: snap(at.x), y: snap(at.y) } : free();
    update((x) => ({ ...x, subpipelines: [...subsOf(x), { id: sid, name, color: nextSubColor(x), ...pos }], edges: from ? [...x.edges, { ...from, to: sid }] : x.edges }));
    setSel({ kind: "sub", id: sid });
  };
  const addTrigger = (at?: { x: number; y: number }) => {
    const tid = freshId(p, "trigger");
    update((x) => ({ ...x, triggers: [...x.triggers, { id: tid, name: "New trigger", kind: "connector", intervalSec: 300, ...(at ? { x: snap(at.x), y: snap(at.y) } : { x: 0, y: x.triggers.length ? Math.max(...x.triggers.map((t) => t.y ?? 0)) + 140 : 40 }) }] }));
    setSel({ kind: "trigger", id: tid });
  };
  const save = async (mine = false) => {
    const r = await act.run(async () => {
      const x = await (mine ? d.saveMine() : d.save());
      if (x?.kind === "failed") throw new Error(x.message);
      return x;
    });
    if (r?.kind !== "saved") return;
    act.setDone(r.stopped ? "Saved. It has problems to fix, so it was stopped." : "Saved.");
    setFromAssistant(false);
    void d.reload();
    void live.reload();
  };
  /** From the keyboard or the outline: select a box and go to its settings. */
  const openBox = (s: Sel) => {
    setSel(s);
    requestAnimationFrame(() => inspector.current?.focus());
  };
  const ctx: InspectorCtx = { pipeline: p, connectors: connectors.data ?? [], functions: functions.data ?? [], models: models.data ?? null, querySchema, itemData, codeHost, wholeResults, trustGate, hideable, answerable, edit: mode === "edit", dirty, live: live.data, setEdges };
  const step = sel?.kind === "step" ? p.steps.find((s) => s.id === sel.id) : undefined;
  const trigger = sel?.kind === "trigger" ? p.triggers.find((t) => t.id === sel.id) : undefined;
  const subp = sel?.kind === "sub" ? subsOf(p).find((x) => x.id === sel.id) : undefined;
  const errors = problems.filter((x) => x.level === "error");

  return (
    <div className="pc" data-testid="pipeline-canvas">
      <div className="pc-bar">
        <button className="ghost" onClick={() => leaving(onBack)}>
          ← Pipelines
        </button>
        <h2>{p.name}</h2>
        {pipelineProjectLabel(p.project, scope.projects, scope.icons)}
        <span className={saved?.running ? "ok small" : "dim small"} data-testid="canvas-state">
          {saved?.running ? "● Running" : "○ Stopped"}
        </span>
        {saved?.unreviewed && (
          <>
            <span className="badge warn" title="Added from a sample or copied. Go through every step before you start it." data-testid="not-reviewed">
              Not reviewed
            </span>
            <button className="small" disabled={act.busy || dirty} title={dirty ? "Save or discard your changes first" : live.data?.pausedForReview ? "You've been through every step: stop showing Not reviewed, and resume it (the upgrade paused it)" : "You've been through every step: stop showing Not reviewed, so it can be started"} onClick={() => void act.run(() => call("pipeline.mark-reviewed", { id })).then(() => d.reload())} data-testid="mark-reviewed">
              Mark reviewed
            </button>
          </>
        )}
        {live.data?.version && (
          <span className="dim small" data-testid="canvas-version">
            v{live.data.version.label}
          </span>
        )}
        <span className="grow" />
        <div className="pc-seg" role="group" aria-label="Mode">
          <button className={mode === "live" ? "on" : ""} onClick={() => (setMode("live"), setSel(null))} disabled={dirty} title={dirty ? "Save or discard your changes first" : "Where items are now"} data-testid="mode-live">
            Live
          </button>
          <button className={mode === "edit" ? "on" : ""} onClick={() => setMode("edit")} data-testid="mode-edit">
            Edit
          </button>
        </div>
        {mode === "edit" && (
          <>
            <button disabled={!d.canUndo} onClick={d.undo} aria-label="Undo" title={`Undo (${isMac ? "⌘Z" : "Ctrl+Z"})`} data-testid="undo">
              ↶
            </button>
            <button disabled={!d.canRedo} onClick={d.redo} aria-label="Redo" title={`Redo (${isMac ? "⇧⌘Z" : "Ctrl+Y"})`} data-testid="redo">
              ↷
            </button>
            <button className="primary" disabled={!dirty || act.busy || d.saving} onClick={() => void save()} data-testid="save">
              Save
            </button>
            <button disabled={!dirty || d.saving} onClick={() => setModal("discard")} data-testid="discard">
              Discard
            </button>
          </>
        )}
        {mode === "live" &&
          (saved?.running ? (
            <button disabled={act.busy} onClick={() => void act.run(() => call("pipeline.stop", { id })).then(() => d.reload())} data-testid="stop">
              Stop
            </button>
          ) : (
            <button className="primary" disabled={act.busy || errors.length > 0 || !!saved?.unreviewed} title={saved?.unreviewed ? "Go through every step, then press Mark reviewed: a pipeline that isn't reviewed can't start." : errors.length ? "Fix its problems first" : "Watch its triggers and run its items"} onClick={() => void act.run(() => call("pipeline.start", { id })).then((r) => (void d.reload(), r && void checkNeeds()))} data-testid="start">
              Start
            </button>
          ))}
        {mode === "live" &&
          (live.data?.pausedBy === "pipeline" ? (
            <>
              <button className="pause on" disabled={act.busy || !!saved?.unreviewed} title={saved?.unreviewed ? (live.data.pausedForReview ? "Paused until it is reviewed: go through every step, then press Mark reviewed, which resumes it." : "Go through every step and press Mark reviewed before you resume it.") : "Resume: check its triggers and take in new work again."} onClick={() => void act.run(() => call("pipeline.resume", { id })).then(() => live.reload())} data-testid="resume-pipeline">
                Resume
              </button>
              {live.data.pausedForReview && (
                <span className="small warn-text" title="The upgrade paused it. Mark reviewed resumes it." data-testid="paused-for-review">
                  Paused until reviewed
                </span>
              )}
              {live.data.summary &&
                (() => {
                  const d = drainLabel(live.data.summary.active, live.data.summary.needsYou);
                  return (
                    <span className={d.empty ? "small ok-text" : "small dim"} title={drainTitle(live.data.summary.active, live.data.summary.needsYou)} data-testid="pipeline-drain">
                      {d.text}
                    </span>
                  );
                })()}
            </>
          ) : (
            <button disabled={act.busy || !saved?.running} title={saved?.running ? "Pause: take in nothing new. Items already in it run through to the end. To hold them too, use Stop." : "Start it first: a stopped pipeline has nothing to pause."} onClick={() => void act.run(() => call("pipeline.pause", { id })).then(() => live.reload())} data-testid="pause-pipeline">
              Pause
            </button>
          ))}
        <button onClick={() => setModal("test")} disabled={!p.triggers.length} title="Run a test item from a trigger; it stops before every action" data-testid="open-test">
          Test item…
        </button>
        <button
          onClick={() => askInAssistant({ pipeline: id, text: "/ai-analysis" })}
          disabled={dirty}
          title={dirty ? "Save or discard your changes first: the analysis is of the saved pipeline" : "Opens the Assistant in a new conversation to analyse this pipeline's runs and suggest cheaper or faster settings (one AI call)"}
          data-testid="ai-analysis"
        >
          AI Analysis
        </button>
        {docs.data && <DocsButton {...docs.data} />}
        <MoreMenu
          items={[
            { label: "Setup…", title: "What this pipeline needs set up on its code host (labels, issue types), and whether it's there", testId: "open-setup", onPick: () => setModal("setup") },
            { label: "Versions…", title: "Every saved version: look at one, compare them, go back to one", testId: "open-versions", onPick: () => setModal("versions") },
            { label: "File…", title: "The pipeline as a file, to copy or save", testId: "open-file", onPick: () => setModal("file") },
            { label: "Delete…", danger: true, testId: "open-delete", onPick: () => (del.setError(null), setModal("delete")) },
          ]}
        />
      </div>
      {mode === "live" && live.data?.summary && <LiveSummary id={id} s={live.data.summary} />}
      {notice && (
        <p className="pc-notice" data-testid="setup-notice">
          <span aria-hidden>⚠</span>
          <span>{notice}</span>
          <button className="link" onClick={() => setModal("setup")}>
            Setup…
          </button>
          <span className="dim">·</span>
          <button className="link" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </p>
      )}
      {sampleUpdate.data?.update && (
        <SampleUpdateNotice
          u={sampleUpdate.data.update}
          setIds={sampleUpdate.data.setIds}
          blocked={noticeBlocked({ dirty, busy: act.busy })}
          onReview={() => setUpgrading({ ids: [id], left: [] })}
          onSet={() => setUpgrading({ ids: [id, ...sampleUpdate.data!.setIds], left: sampleUpdate.data!.left })}
          onNew={() => onNewLatest({ pipelineId: id, name: p.name, running: !!saved?.running, project: p.project, sampleId: sampleUpdate.data!.update!.sample, title: sampleUpdate.data!.update!.title, to: sampleUpdate.data!.update!.to, answers: saved?.origin?.answers ?? {} })}
          onDismiss={() => void act.run(() => call("pipeline.dismiss-update", { id }), "Hidden until a newer version of the sample comes out.").then(() => sampleUpdate.reload())}
        />
      )}
      {upgrading && (
        <UpgradeDialog
          ids={upgrading.ids}
          left={upgrading.left}
          onClose={() => setUpgrading(null)}
          onDone={(message) => {
            setUpgrading(null);
            act.setDone(message);
            void d.reload();
            void live.reload();
            void sampleUpdate.reload();
          }}
          onNewInstead={() => {
            const u = sampleUpdate.data?.update;
            setUpgrading(null);
            if (u) onNewLatest({ pipelineId: id, name: p.name, running: !!saved?.running, project: p.project, sampleId: u.sample, title: u.title, to: u.to, answers: saved?.origin?.answers ?? {} });
          }}
        />
      )}
      <Err error={act.error ?? d.error} />
      {d.theirs && !d.asking && (
        <p className="small warn-text" role="status" style={{ margin: 0 }} data-testid="changed-elsewhere">
          This pipeline was saved somewhere else while you were editing it. Your changes are still here; Save asks which to keep.
        </p>
      )}
      {act.done &&<p className="ok small" style={{ margin: 0 }}>{act.done}</p>}
      {fromAssistant && dirty && (
        <p className="small warn-text" style={{ margin: 0 }} data-testid="assistant-change-note">
          The Assistant's change is in the editor but not saved. Check it, then Save to keep it or Discard to drop it.
        </p>
      )}
      <div className="pc-body" ref={room.ref}>
        {mode === "edit" && (
          <ToolPanel
            onAdd={(kind) => (kind === "trigger" ? addTrigger() : kind === "subpipeline" ? addSub() : addStep(kind))}
            narrow={room.page > 0 && room.page < NARROW}
            canArrange={p.steps.length > 0 || p.triggers.length >= 2}
            arrangeTip="Lay every box out in columns, the way its lines run, with branches spread evenly, lines kept clear of the boxes and each sub-pipeline in a band of its own below. Undo puts them back."
            onArrange={() => {
              const pos = autoArrange(p);
              update((g) => ({ ...g, steps: g.steps.map((s) => ({ ...s, ...pos[s.id] })), triggers: g.triggers.map((t) => ({ ...t, ...pos[t.id] })), ...(g.subpipelines ? { subpipelines: g.subpipelines.map((x) => ({ ...x, ...pos[x.id] })) } : {}) }));
            }}
          />
        )}
        <div className="pc-canvas">
          <GraphCanvas
            pipeline={p}
            mode={mode}
            sel={sel}
            onSelect={setSel}
            onOpen={openBox}
            onMoveMany={(moves) => update((g) => applyMoves(g, moves))}
            onDropKind={(kind, at) => (kind === "trigger" ? addTrigger(at) : kind === "subpipeline" ? addSub(at) : addStep(kind, at))}
            onNewSub={(from, at) => addSub(at, from)}
            onConnect={(e) => !p.edges.some((x) => x.from === e.from && (x.output ?? "") === (e.output ?? "") && x.to === e.to) && setEdges([...p.edges, e])}
            live={mode === "live" ? live.data?.live : undefined}
            lines={mode === "live" ? live.data?.lines : undefined}
            liveItems={mode === "live" ? live.data?.items : undefined}
            flagged={flagged}
            clocks={live.data?.triggers ? { triggers: live.data.triggers, running: live.data.running, paused: live.data.paused } : undefined}
          />
          {problems.length > 0 && (
            <ul className="pc-problems" data-testid="problems">
              {problems.map((x, i) => (
                <li key={i} className={x.level}>
                  {x.level === "error" ? "✗" : "!"}{" "}
                  {x.at ? (
                    <button className="link" onClick={() => setSel(p.steps.some((s) => s.id === x.at) ? { kind: "step", id: x.at! } : subsOf(p).some((s) => s.id === x.at) ? { kind: "sub", id: x.at! } : { kind: "trigger", id: x.at! })}>
                      {x.at}
                    </button>
                  ) : null}
                  {x.at ? ": " : ""}
                  {x.message}
                </li>
              ))}
            </ul>
          )}
        </div>
        <InspectorEdge width={room.width} onWidth={room.ask} />
        <aside className="pc-insp" aria-label="Inspector" ref={inspector} tabIndex={-1} style={{ width: room.width }}>
          {step ? (
            <StepInspector
              key={step.id}
              step={step}
              ctx={ctx}
              onChange={(s, edges) => update((g) => ({ ...g, steps: g.steps.map((x) => (x.id === step.id ? s : x)), ...(edges ? { edges } : {}) }))}
              onRename={(to) => rename(step.id, to)}
              onDelete={() => (update((g) => ({ ...g, steps: g.steps.filter((x) => x.id !== step.id), edges: g.edges.filter((e) => e.from !== step.id && e.to !== step.id) })), setSel(null))}
              onRelease={() => void act.run(() => call("work.release", { pipeline: id, step: step.id }), "Released.").then(() => live.reload())}
            />
          ) : trigger ? (
            <TriggerInspector
              key={trigger.id}
              trigger={trigger}
              ctx={ctx}
              onChange={(t) => update((g) => ({ ...g, triggers: g.triggers.map((x) => (x.id === trigger.id ? t : x)) }))}
              onRename={(to) => rename(trigger.id, to)}
              onDelete={() => (update((g) => ({ ...g, triggers: g.triggers.filter((x) => x.id !== trigger.id), edges: g.edges.filter((e) => e.from !== trigger.id) })), setSel(null))}
              onTest={() => setModal("test")}
            />
          ) : subp ? (
            <SubInspector
              key={subp.id}
              sub={subp}
              ctx={ctx}
              onChange={(x) => update((g) => ({ ...g, subpipelines: subsOf(g).map((s) => (s.id === x.id ? x : s)) }))}
              onDelete={() => (update((g) => withoutSub(g, subp.id)), setSel(null))}
            />
          ) : sel?.kind === "edge" ? (
            <EdgeInspector edge={sel.edge} ctx={ctx} onDelete={() => (setEdges(p.edges.filter((e) => !(e.from === sel.edge.from && e.to === sel.edge.to && (e.output ?? "") === (sel.edge.output ?? "")))), setSel(null))} />
          ) : sel?.kind === "boxes" ? (
            <div className="stack" data-testid="multi-inspector">
              <h3 style={{ margin: 0 }}>{sel.ids.length} boxes selected</h3>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {boxes(p)
                  .filter((b) => sel.ids.includes(b.id))
                  .map((b) => (
                    <li key={b.id}>{b.title}</li>
                  ))}
              </ul>
              <p className="dim small" style={{ margin: 0 }}>
                Drag any of them to move them all. Shift-click a box to add or take it out. {isMac ? "⌘C copies them and ⌘V pastes" : "Ctrl+C copies them and Ctrl+V pastes"}, here or in another pipeline.
              </p>
              {mode === "edit" && (
                <button title="Copy them, with the lines between them, to paste here or in another pipeline (Ctrl+V)" onClick={() => void copyBoxes(sel.ids, false)} data-testid="copy-boxes">
                  Copy {sel.ids.length} boxes
                </button>
              )}
              {mode === "edit" && (
                <button title="Copy them, then take them out of the draft" onClick={() => void copyBoxes(sel.ids, true)} data-testid="cut-boxes">
                  Cut {sel.ids.length} boxes
                </button>
              )}
              {mode === "edit" && (
                <button className="danger" onClick={() => (update((g) => withoutBoxes(g, sel.ids)), setSel(null))} data-testid="delete-boxes">
                  Delete {sel.ids.length} boxes
                </button>
              )}
            </div>
          ) : (
            <PipelineInfo p={p} edit={mode === "edit"} onChange={(patch) => update((g) => ({ ...g, ...patch }))} />
          )}
        </aside>
      </div>
      {modal === "test" && <TestItem p={p} dirty={dirty} onClose={() => setModal(null)} onStarted={(wid) => (setModal(null), nav.go("work", { id: String(wid) }))} />}
      {modal === "setup" && <Setup p={p} id={id} dirty={dirty} onClose={() => (setModal(null), void checkNeeds())} />}
      {modal === "versions" &&<Versions id={id} name={p.name} dirty={dirty} onClose={() => (setModal(null), void live.reload(), void d.reload())} />}
      {modal === "file" && (
        <Modal title={`${p.name} as a file`} onClose={() => setModal(null)} wide>
          <ExportView id={id} dirty={dirty} />
        </Modal>
      )}
      {modal === "delete" && (
        <Modal title={`Delete ${p.name}?`} onClose={() => setModal(null)}>
          <p>The pipeline is removed. Its items and their history stay in Work.</p>
          <Err error={del.error} />
          <div className="row">
            <span className="grow" />
            <button onClick={() => setModal(null)}>Cancel</button>
            <button className="danger" disabled={del.busy} onClick={() => void del.attempt(() => call("pipeline.remove", { id })).then((r) => r.ok && (clearUnsaved(unsavedKey(id)), onBack()))} data-testid="confirm-delete">
              Delete
            </button>
          </div>
        </Modal>
      )}
      {modal === "discard" && (
        <ConfirmDialog
          title="Discard your changes?"
          confirm="Discard"
          keep="Keep editing"
          testId="confirm-discard"
          onClose={() => setModal(null)}
          onConfirm={() => {
            d.discard();
            setModal(null);
            setSel(null);
            setFromAssistant(false);
          }}
        >
          <p>Everything you changed in {p.name} since it was last saved goes, and Undo can't bring it back.</p>
        </ConfirmDialog>
      )}
      {removing && (
        <ConfirmDialog
          title={removing.length === 1 ? `Delete ${boxes(p).find((b) => b.id === removing[0])?.title ?? "this box"}?` : `Delete ${removing.length} boxes?`}
          confirm="Delete"
          testId="confirm-delete-boxes"
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            update((g) => withoutBoxes(g, removing));
            setRemoving(null);
            setSel(null);
          }}
        >
          <p>{removing.length === 1 ? "It goes" : "They go"} with the lines to and from {removing.length === 1 ? "it" : "them"}. Undo brings {removing.length === 1 ? "it" : "them"} back.</p>
        </ConfirmDialog>
      )}
      {d.asking && d.theirs && saved && (
        <ConflictDialog
          base={saved}
          theirs={d.theirs}
          busy={d.saving}
          onKeep={d.keepEditing}
          onLoad={() => {
            d.loadTheirs();
            setSel(null);
            setFromAssistant(false);
          }}
          onSave={() => void save(true)}
        />
      )}
    </div>
  );
}

function PipelineInfo({ p, edit, onChange }: { p: Pipeline; edit: boolean; onChange(patch: Partial<Pipeline>): void }) {
  return (
    <div data-testid="pipeline-info">
      <h3>{p.name}</h3>
      <p className="dim small">Select a box or a line to see it. {edit ? "Add steps from the Add panel on the left: click a kind, or drag it onto the canvas. Drag a box to move it; drag from an output's dot onto a step to wire it." : "Switch to Edit to change the pipeline."}</p>
      <fieldset disabled={!edit} style={{ border: 0, padding: 0, margin: 0 }}>
        <Field label="Name">
          <input value={p.name} onChange={(e) => onChange({ name: e.target.value })} />
        </Field>
        <Field label="Description">
          <textarea value={p.description ?? ""} onChange={(e) => onChange({ description: e.target.value || undefined })} style={{ minHeight: 60 }} />
        </Field>
        <ProjectPick value={p.project} onChange={(project) => onChange({ project })} />
        <Field label="Most items at once" help="Triggers take in more when there's space. Items waiting on you don't count. Left empty: no limit.">
          <input
            type="number"
            className="mono"
            min={1}
            step={1}
            value={p.maxItems ?? ""}
            placeholder="No limit"
            onChange={(e) => onChange({ maxItems: e.target.value ? Math.max(1, Math.floor(Number(e.target.value))) : undefined })}
            data-testid="max-items"
          />
        </Field>
        <Field label="Retries (seconds before each)" help="A failing step tries again after these delays, then takes its error output.">
          <RawInput className="mono" value={p.retries} read={readDelays} write={writeDelays} onChange={(retries) => onChange({ retries })} data-testid="pipeline-retries" />
        </Field>
      </fieldset>
      <p className="dim small mono">id: {p.id}</p>
    </div>
  );
}

function TestItem({ p, dirty, onClose, onStarted }: { p: Pipeline; dirty: boolean; onClose(): void; onStarted(id: number): void }) {
  const [trigger, setTrigger] = useState<Trigger["id"]>(p.triggers[0]?.id ?? "");
  const [title, setTitle] = useState("Test: ");
  const [body, setBody] = useState("");
  const act = useAction();
  return (
    <Modal title="Run a test item" onClose={onClose}>
      <p className="dim small">It runs even while the pipeline is stopped, and stops before every action until you let it go on (on its Work page, or with the step's Release in Live).</p>
      {dirty && <p className="warn-text small">It runs the saved pipeline, not your unsaved changes.</p>}
      <Field label="From trigger">
        <select value={trigger} onChange={(e) => setTrigger(e.target.value)}>
          {p.triggers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name || t.id}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Title">
        <input value={title} onChange={(e) => setTitle(e.target.value)} data-testid="test-title" />
      </Field>
      <Field label="Body">
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} data-testid="test-body" />
      </Field>
      <Err error={act.error} />
      <div className="row">
        <span className="grow" />
        <button className="primary" disabled={act.busy || !title.trim()} onClick={() => void act.run(() => call<{ id: number }>("pipeline.test-item", { id: p.id, trigger, title, body })).then((r) => r && onStarted(r.id))} data-testid="run-test">
          Run it
        </button>
      </div>
    </Modal>
  );
}


function ProjectPick({ value, onChange }: { value?: string; onChange(v: string | undefined): void }) {
  const project = useProject();
  return (
    <Field label="Project" help="Every pipeline belongs to a project: its repos, folders and limits apply (Projects → Settings).">
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
        {!value && (
          <option value="" disabled>
            Pick a project
          </option>
        )}
        {project.projects.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </select>
    </Field>
  );
}
