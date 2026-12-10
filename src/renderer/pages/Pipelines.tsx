import { useEffect, useMemo, useState } from "react";
import { Err, Field, Loading, Modal, type JsonSchema, type ModelsByProvider } from "../components";
import { askInAssistant, call, designInAssistant, useAction, useCall, useEditorHandle, useNav, useProject, useViewing } from "../lib";
import { PipelineRows } from "./home/PipelineRows";
import { ExportView, ImportBox } from "./pipeline/FileTab";
import { GraphCanvas, W, type Sel } from "./pipeline/GraphCanvas";
import { ToolPanel } from "./pipeline/AddTools";
import { Versions } from "./pipeline/Versions";
import { snap } from "./pipeline/geometry";
import { autoArrange } from "./pipeline/layout";
import { EdgeInspector, StepInspector, TriggerInspector, type InspectorCtx } from "./pipeline/Inspector";
import { ProjectChoiceField, projectFor, useProjectChoice, type ProjectChoice } from "./pipeline/parts";
import { freshId, outputsOf, STEP_KINDS, type Connector, type Edge, type FunctionInfo, type Live, type Pipeline, type Problem, type Step, type StepKind, type Trigger } from "./pipeline/types";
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
  if (open) return <Canvas key={open} id={open} onBack={() => setOpen(null)} />;
  return <List onOpen={setOpen} />;
}

// ───────────────────────── list and new ─────────────────────────

interface Example {
  id: string;
  title: string;
  description: string;
  yaml: string;
}

function List({ onOpen }: { onOpen(id: string): void }) {
  const into = useProjectChoice();
  const examples = useCall<Example[]>("example.list", {}, []);
  const [making, setMaking] = useState<"empty" | "import" | "copy" | null>(null);
  const [name, setName] = useState("");
  const act = useAction();
  const makeEmpty = async () => {
    const id =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 50) || "pipeline";
    const project = await projectFor(into.choice!);
    const p: Pipeline = { id, name: name || "New pipeline", running: false, triggers: [], steps: [], edges: [], retries: [60, 600], project };
    await call("pipeline.put", { config: p });
    return id;
  };
  const fromExample = async (x: Example) => {
    const r = await call<{ pipelines: { id: string }[] }>("pipeline.import", { yaml: x.yaml, project: await projectFor(into.choice!) });
    return r.pipelines[0]?.id;
  };
  const ready = !!into.choice;
  return (
    <div className="stack">
      <section className="card">
        <h2 style={{ marginTop: 0 }}>Pipelines</h2>
        <PipelineRows />
      </section>
      <section className="card" data-testid="pipeline-new">
        <h2>New pipeline</h2>
        <p className="dim" style={{ marginTop: 0 }}>
          A new pipeline arrives stopped. Lay it out on its canvas, run a test item from a trigger (it stops before every action), then Start it.
        </p>
        <div style={{ maxWidth: 360 }}>
          <ProjectChoiceField c={into} />
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button onClick={designInAssistant} data-testid="design-pipeline" title="Opens the Assistant in a new conversation, where you say what you want and it designs the pipeline with you">
            Design a pipeline…
          </button>
          <button onClick={() => setMaking("empty")} disabled={!ready} data-testid="new-empty">
            Start empty…
          </button>
          <button onClick={() => setMaking("import")} disabled={!ready}>
            Import a file…
          </button>
          <button onClick={() => setMaking("copy")} disabled={!ready} data-testid="new-copy" title="A copy of a pipeline from any project, in this one. It arrives stopped and opens in Edit">
            Copy a pipeline…
          </button>
        </div>
        <Err error={act.error} />
        <h3>Start from an example</h3>
        {examples.error && <Err error={examples.error} />}
        <ul className="plain">
          {(examples.data ?? []).map((x) => (
            <li key={x.id} style={{ marginBottom: 6 }}>
              <button className="link" disabled={act.busy || !ready} onClick={() => void act.run(() => fromExample(x)).then((id) => id && onOpen(id))} data-testid={`example-${x.id}`}>
                {x.title}
              </button>{" "}
              <span className="dim small">{x.description}</span>
            </li>
          ))}
        </ul>
        <p className="dim small">Examples name connections by id (slack, github). Make those in Settings → Connectors, or change the steps after it's made.</p>
      </section>
      {making === "empty" && (
        <Modal title="New pipeline" onClose={() => setMaking(null)}>
          <Field label="Name">
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} data-testid="new-name" />
          </Field>
          <div className="row">
            <span className="grow" />
            <button className="primary" disabled={act.busy} onClick={() => void act.run(makeEmpty).then((id) => id && (setMaking(null), onOpen(id)))} data-testid="new-make">
              Make it
            </button>
          </div>
          <Err error={act.error} />
        </Modal>
      )}
      {making === "copy" && (
        <Modal title="Copy a pipeline" onClose={() => setMaking(null)}>
          <CopyBox into={into.choice!} projects={into.projects} onClose={() => setMaking(null)} />
        </Modal>
      )}
      {making === "import" && (
        <Modal title="Import a pipeline file" onClose={() => setMaking(null)} wide>
          <ImportBox into={into.choice!} onMade={(id) => (setMaking(null), onOpen(id))} />
        </Modal>
      )}
    </div>
  );
}

/**
 * Copy a pipeline…: any pipeline, from any project, copied into the project picked on the card. The
 * copy arrives stopped and opens in Edit; a copy into another project is also reviewed by the
 * Assistant, in a new conversation, for what only fitted the project it came from.
 */
function CopyBox({ into, projects, onClose }: { into: ProjectChoice; projects: { id: string; name: string }[]; onClose(): void }) {
  const nav = useNav();
  const all = useCall<Pipeline[]>("pipeline.list", {}, ["config.changed"]);
  const [from, setFrom] = useState("");
  const [name, setName] = useState("");
  const act = useAction();
  const source = all.data?.find((p) => p.id === from);
  const projectName = (id?: string) => projects.find((x) => x.id === id)?.name ?? id ?? "no project";
  const groups = useMemo(() => {
    const by = new Map<string, Pipeline[]>();
    for (const p of [...(all.data ?? [])].sort((a, b) => a.name.localeCompare(b.name))) by.set(p.project ?? "", [...(by.get(p.project ?? "") ?? []), p]);
    return [...by.entries()].sort(([a], [b]) => projectName(a).localeCompare(projectName(b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all.data, projects]);
  const make = async () => {
    const project = await projectFor(into);
    const r = await call<{ id: string; name: string; problems: Problem[] }>("pipeline.copy", { id: from, project, ...(name.trim() ? { name: name.trim() } : {}) });
    onClose();
    nav.go("pipelines", { id: r.id, mode: "edit" });
    if (source && source.project !== project) {
      const target = await call<{ name: string; workspace?: { repos: { connector: string; repo: string }[]; connectors: string[] } }>("project.show", { id: project }).catch(() => null);
      const repos = target?.workspace ? target.workspace.repos.map((x) => `${x.repo} (${x.connector})`).join(", ") || "none" : "any (the project doesn't limit them)";
      const conns = target?.workspace ? [...new Set([...target.workspace.connectors, ...target.workspace.repos.map((x) => x.connector)])].join(", ") || "none" : "any (the project doesn't limit them)";
      askInAssistant({
        pipeline: r.id,
        text:
          `I copied the pipeline "${source.name}" (${source.id}) from the project ${projectName(source.project)} into the project ${target?.name ?? project}, as "${r.name}" (${r.id}). It's open in the editor and stopped. ` +
          `Review it for settings that only fitted ${projectName(source.project)}: connections, repos in trigger searches and step workspaces, folders, channels and anything else that names that project's things. ` +
          `${target?.name ?? project} can use these repos: ${repos}; and these connections: ${conns}. ` +
          `Say what has to change for it to work in ${target?.name ?? project} and offer the change; if nothing does, say so. Then ask me what else I'd like to change.`,
      });
    }
  };
  return (
    <div className="stack">
      <Field label="Pipeline to copy" help="Any pipeline, from any project. Its steps, triggers, lines and connections are copied; its items and history aren't.">
        <select
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
            setName("");
          }}
          data-testid="copy-from"
        >
          <option value="" disabled>
            Pick a pipeline
          </option>
          {groups.map(([project, ps]) => (
            <optgroup key={project} label={projectName(project || undefined)}>
              {ps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </Field>
      <Field label="Name" help="Left empty: the same name, or Copy of … when it stays in the same project.">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={source?.name ?? ""} data-testid="copy-name" />
      </Field>
      <p className="small dim">
        The copy arrives stopped and opens in Edit. Copied into another project, the Assistant opens in a new conversation and reviews it for settings that only fitted the project it came from.
      </p>
      <div className="row">
        <span className="grow" />
        <button className="primary" disabled={act.busy || !from} onClick={() => void act.run(make)} data-testid="copy-make">
          Copy it
        </button>
      </div>
      <Err error={act.error} />
    </div>
  );
}

// ───────────────────────── canvas ─────────────────────────

function useModules() {
  const mods = useCall<{ types: { kind: string; name: string; querySchema?: JsonSchema | null; itemData?: Record<string, string> | null; codeHost?: { repoHint: string } | null; wholeResults?: boolean; hideable?: boolean }[] }>("module.list", {}, []);
  const find = (type: string) => mods.data?.types.find((t) => t.kind === "connector" && t.name === type);
  return { querySchema: (type: string) => find(type)?.querySchema ?? null, itemData: (type: string) => find(type)?.itemData ?? null, codeHost: (type: string) => !!find(type)?.codeHost, wholeResults: (type: string) => !!find(type)?.wholeResults, hideable: (type: string) => !!find(type)?.hideable };
}

function Canvas({ id, onBack }: { id: string; onBack(): void }) {
  const saved = useCall<Pipeline>("pipeline.show", { id }, ["config.changed"]);
  const live = useCall<Live>("pipeline.live", { id }, ["work.changed", "branch.changed", "needs.changed", "config.changed", "app.ready", "trigger.checked", "app.paused"], 15_000);
  const connectors = useCall<Connector[]>("connector.list", {}, ["config.changed"]);
  const functions = useCall<FunctionInfo[]>("function.list", {}, ["config.changed"]);
  const models = useCall<ModelsByProvider>("models.list", {}, ["config.changed", "app.ready"]);
  const { querySchema, itemData, codeHost, wholeResults, hideable } = useModules();
  const nav = useNav();
  const [mode, setMode] = useState<"live" | "edit">(nav.params.mode === "edit" ? "edit" : "live");
  const [draft, setDraft] = useState<Pipeline | null>(null);
  const [sel, setSel] = useState<Sel>(null);
  useViewing({ pipeline: id, ...(sel?.kind === "step" ? { step: sel.id } : sel?.kind === "trigger" ? { trigger: sel.id } : {}) });
  const [checked, setChecked] = useState<Problem[] | null>(null);
  const [modal, setModal] = useState<"test" | "file" | "delete" | "versions" | null>(null);
  const act = useAction();

  /** The draft holds a change the Assistant made (until it's saved or discarded). */
  const [fromAssistant, setFromAssistant] = useState(false);
  const p = draft ?? saved.data;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved.data);
  // The Assistant sees what's here, unsaved changes included, and can put a change here unsaved.
  useEditorHandle({
    pipeline: id,
    current: () => p,
    dirty: () => dirty,
    apply: (config) => {
      setDraft(structuredClone(config) as Pipeline);
      setMode("edit");
      setSel(null);
      setFromAssistant(true);
    },
  });
  // Check the draft as it changes (the engine's own checker), so problems show while editing.
  useEffect(() => {
    if (!draft) return setChecked(null);
    const t = setTimeout(() => void call<Problem[]>("pipeline.check", { config: draft }).then(setChecked, () => {}), 300);
    return () => clearTimeout(t);
  }, [draft]);
  const problems = (draft ? checked : live.data?.problems) ?? [];
  const flagged = useMemo(() => new Set(problems.filter((x) => x.level === "error" && x.at).map((x) => x.at!)), [problems]);

  // Delete / Backspace removes the selected line (Edit mode, not while typing or in a dialog).
  useEffect(() => {
    if (mode !== "edit" || sel?.kind !== "edge" || modal || !p) return;
    const edge = sel.edge;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Delete" && ev.key !== "Backspace") return;
      if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const t = ev.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable], [role=dialog], [role=menu], dialog, .modal")) return;
      ev.preventDefault();
      setDraft({ ...structuredClone(p), edges: p.edges.filter((e) => !(e.from === edge.from && e.to === edge.to && (e.output ?? "") === (edge.output ?? ""))) });
      setSel(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, sel, modal, p]);

  if (saved.error) return <Err error={saved.error} />;
  if (!p) return <Loading />;
  const update = (fn: (x: Pipeline) => Pipeline) => setDraft(fn(structuredClone(p)));
  const setEdges = (edges: Edge[]) => update((x) => ({ ...x, edges }));
  const rename = (from: string, to: string) => {
    if (!to) return;
    update((x) => ({
      ...x,
      steps: x.steps.map((s) => (s.id === from ? { ...s, id: to } : s.session === from ? { ...s, session: to } : s)),
      triggers: x.triggers.map((t) => (t.id === from ? { ...t, id: to } : t)),
      edges: x.edges.map((e) => ({ ...e, from: e.from === from ? to : e.from, to: e.to === from ? to : e.to })),
    }));
    setSel((s) => (s && s.kind !== "edge" && s.id === from ? { ...s, id: to } : s));
  };
  // A new box goes under the others, beside the selected one when there is one, so it's in view.
  const free = () => {
    const at = sel && sel.kind !== "edge" ? [...p.steps, ...p.triggers].find((x) => x.id === sel.id) : undefined;
    const ys = [...p.steps.map((s) => (s.y ?? 0) + 30 + (outputsOf(s).length + 1) * 20), ...p.triggers.map((t) => (t.y ?? 0) + 60)];
    return { x: at ? (at.x ?? 0) + W + 40 : 240, y: Math.ceil(((ys.length ? Math.max(...ys) : 0) + 40) / 10) * 10 };
  };
  const addStep = (kind: StepKind, at?: { x: number; y: number }) => {
    const sid = freshId(p, kind === "ask" ? "ask-me" : kind);
    const base: Step = { id: sid, name: STEP_KINDS.find((k) => k.kind === kind)!.label, kind, ...(at ? { x: snap(at.x), y: snap(at.y) } : free()) };
    const extra: Partial<Step> =
      kind === "decision" ? { method: "ai", prompt: "{title}\n{body}\n\nWhich is it?", outputs: ["yes", "no"] } : kind === "build" ? { mode: "text", prompt: "Write …\n\n{title}\n{body}" } : kind === "ask" ? { question: "{title}: go on?", outputs: ["yes", "no"] } : kind === "action" ? { function: "reply-to-source", input: { text: "" } } : kind === "wait" ? { waitSec: 3600 } : {};
    update((x) => ({ ...x, steps: [...x.steps, { ...base, ...extra }] }));
    setSel({ kind: "step", id: sid });
  };
  const addTrigger = (at?: { x: number; y: number }) => {
    const tid = freshId(p, "trigger");
    update((x) => ({ ...x, triggers: [...x.triggers, { id: tid, name: "New trigger", kind: "connector", intervalSec: 300, ...(at ? { x: snap(at.x), y: snap(at.y) } : { x: 0, y: x.triggers.length ? Math.max(...x.triggers.map((t) => t.y ?? 0)) + 140 : 40 }) }] }));
    setSel({ kind: "trigger", id: tid });
  };
  const save = () =>
    act
      .run(() => call<{ problems: Problem[]; stopped: boolean }>("pipeline.put", { config: p }), (r) => (r.stopped ? "Saved. It has problems to fix, so it was stopped." : "Saved."))
      .then((r) => r && (setDraft(null), setFromAssistant(false), void saved.reload(), void live.reload()));
  const ctx: InspectorCtx = { pipeline: p, connectors: connectors.data ?? [], functions: functions.data ?? [], models: models.data ?? null, querySchema, itemData, codeHost, wholeResults, hideable, edit: mode === "edit", dirty, live: live.data, setEdges };
  const step = sel?.kind === "step" ? p.steps.find((s) => s.id === sel.id) : undefined;
  const trigger = sel?.kind === "trigger" ? p.triggers.find((t) => t.id === sel.id) : undefined;
  const errors = problems.filter((x) => x.level === "error");

  return (
    <div className="pc" data-testid="pipeline-canvas">
      <div className="pc-bar">
        <button className="ghost" onClick={onBack}>
          ← Pipelines
        </button>
        <h2>{p.name}</h2>
        <span className={live.data?.pausedBy === "pipeline" ? "warn small" : saved.data?.running ? "ok small" : "dim small"} data-testid="canvas-state">
          {live.data?.pausedBy === "pipeline" ? "⏸ Paused" : saved.data?.running ? "● Running" : "○ Stopped"}
        </span>
        {live.data?.version && (
          <span className="dim small" data-testid="canvas-version">
            v{live.data.version.label}
          </span>
        )}
        <span className="grow" />
        <div className="pc-seg" role="group" aria-label="Mode">
          <button className={mode === "live" ? "on" : ""} onClick={() => setMode("live")} disabled={dirty} title={dirty ? "Save or discard your changes first" : "Where items are now"} data-testid="mode-live">
            Live
          </button>
          <button className={mode === "edit" ? "on" : ""} onClick={() => setMode("edit")} data-testid="mode-edit">
            Edit
          </button>
        </div>
        {mode === "edit" && (
          <>
            <button className="primary" disabled={!dirty || act.busy} onClick={() => void save()} data-testid="save">
              Save
            </button>
            <button disabled={!dirty} onClick={() => (setDraft(null), setSel(null), setFromAssistant(false))} data-testid="discard">
              Discard
            </button>
          </>
        )}
        {mode === "live" &&
          (saved.data?.running ? (
            <button disabled={act.busy} onClick={() => void act.run(() => call("pipeline.stop", { id })).then(() => saved.reload())} data-testid="stop">
              Stop
            </button>
          ) : (
            <button className="primary" disabled={act.busy || errors.length > 0} title={errors.length ? "Fix its problems first" : "Watch its triggers and run its items"} onClick={() => void act.run(() => call("pipeline.start", { id })).then(() => saved.reload())} data-testid="start">
              Start
            </button>
          ))}
        {mode === "live" &&
          (live.data?.pausedBy === "pipeline" ? (
            <button disabled={act.busy} title="Resume: lift the pause so its triggers and steps run again." onClick={() => void act.run(() => call("pipeline.resume", { id })).then(() => live.reload())} data-testid="resume-pipeline">
              Resume
            </button>
          ) : (
            <button disabled={act.busy} title="Pause: nothing new starts in this pipeline, not even Start now. Running steps finish." onClick={() => void act.run(() => call("pipeline.pause", { id })).then(() => live.reload())} data-testid="pause-pipeline">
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
        <button onClick={() => setModal("versions")} data-testid="open-versions">
          Versions…
        </button>
        <button onClick={() => setModal("file")}>File…</button>
        <button className="ghost" onClick={() => setModal("delete")}>
          Delete…
        </button>
      </div>
      <Err error={act.error} />
      {act.done && <p className="ok small" style={{ margin: 0 }}>{act.done}</p>}
      {fromAssistant && dirty && (
        <p className="small warn-text" style={{ margin: 0 }} data-testid="assistant-change-note">
          The Assistant's change is in the editor but not saved. Check it, then Save to keep it or Discard to drop it.
        </p>
      )}
      <div className="pc-body">
        {mode === "edit" && (
          <ToolPanel
            onAdd={(kind) => (kind === "trigger" ? addTrigger() : addStep(kind))}
            canArrange={p.steps.length > 0 || p.triggers.length >= 2}
            arrangeTip="Lay every box out in columns, the way its lines run, with branches spread evenly and lines kept clear of the boxes. Discard undoes it."
            onArrange={() => {
              const pos = autoArrange(p);
              update((g) => ({ ...g, steps: g.steps.map((s) => ({ ...s, ...pos[s.id] })), triggers: g.triggers.map((t) => ({ ...t, ...pos[t.id] })) }));
            }}
          />
        )}
        <div className="pc-canvas">
          <GraphCanvas
            pipeline={p}
            mode={mode}
            sel={sel}
            onSelect={setSel}
            onMove={(nid, x, y) =>
              update((g) => ({ ...g, steps: g.steps.map((s) => (s.id === nid ? { ...s, x, y } : s)), triggers: g.triggers.map((t) => (t.id === nid ? { ...t, x, y } : t)) }))
            }
            onDropKind={(kind, at) => (kind === "trigger" ? addTrigger(at) : addStep(kind, at))}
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
                    <button className="link" onClick={() => setSel(p.steps.some((s) => s.id === x.at) ? { kind: "step", id: x.at! } : { kind: "trigger", id: x.at! })}>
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
        <aside className="pc-insp" aria-label="Inspector">
          {step ? (
            <StepInspector
              key={step.id}
              step={step}
              ctx={ctx}
              onChange={(s) => update((g) => ({ ...g, steps: g.steps.map((x) => (x.id === step.id ? s : x)) }))}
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
          ) : sel?.kind === "edge" ? (
            <EdgeInspector edge={sel.edge} ctx={ctx} onDelete={() => (setEdges(p.edges.filter((e) => !(e.from === sel.edge.from && e.to === sel.edge.to && (e.output ?? "") === (sel.edge.output ?? "")))), setSel(null))} />
          ) : (
            <PipelineInfo p={p} edit={mode === "edit"} onChange={(patch) => update((g) => ({ ...g, ...patch }))} />
          )}
        </aside>
      </div>
      {modal === "test" && <TestItem p={p} dirty={dirty} onClose={() => setModal(null)} onStarted={(wid) => (setModal(null), nav.go("work", { id: String(wid) }))} />}
      {modal === "versions" && <Versions id={id} name={p.name} dirty={dirty} onClose={() => (setModal(null), void live.reload(), void saved.reload())} />}
      {modal === "file" && (
        <Modal title={`${p.name} as a file`} onClose={() => setModal(null)} wide>
          <ExportView id={id} dirty={dirty} />
        </Modal>
      )}
      {modal === "delete" && (
        <Modal title={`Delete ${p.name}?`} onClose={() => setModal(null)}>
          <p>The pipeline is removed. Its items and their history stay in Work.</p>
          <div className="row">
            <span className="grow" />
            <button className="danger" disabled={act.busy} onClick={() => void act.run(() => call("pipeline.remove", { id })).then((r) => r && onBack())} data-testid="confirm-delete">
              Delete
            </button>
          </div>
        </Modal>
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
          <input
            className="mono"
            value={p.retries.join(", ")}
            onChange={(e) =>
              onChange({
                retries: e.target.value
                  .split(",")
                  .map((x) => Number(x.trim()))
                  .filter((x) => Number.isFinite(x) && x >= 0),
              })
            }
          />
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
    <Field label="Project" help="Every pipeline belongs to a project: its repos, folders and limits apply (Settings → Projects).">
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
