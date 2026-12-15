import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { parse } from "yaml";
import { Err, Field } from "../../components";
import { askInAssistant, call, cls, designInAssistant, useAction, useCall, useNav } from "../../lib";
import { AssistantIcon, BlankIcon, CopyIcon, ImportIcon, SampleIcon } from "../../icons";
import { StepBody, StepRail, WizardNav, WizardShell } from "../settings/wizard/Frame";
import { ImportFields, useImport } from "./FileTab";
import { GraphCanvas } from "./GraphCanvas";
import { heightOf, W } from "./geometry";
import { autoArrange } from "./layout";
import { ProjectChoiceField, projectFor, slugId, useProjectChoice } from "./parts";
import { needsAnswer, SamplePicker } from "./SamplePicker";
import { outputsOf, subsOf, type Pipeline, type Problem } from "./types";
import type { SampleAdded, SampleInfo } from "../../../shared/samples";
import type { Workspace } from "../../../shared/workspace";
import "./new-pipeline.css";

/**
 * Pipelines → New pipeline: a full-width wizard (Start, Details, Review) with a preview of what will
 * be made. Nothing is written until the last button, so closing it at any point leaves nothing behind.
 * Everything it makes arrives stopped.
 */

type Start = "assistant" | "example" | "empty" | "copy" | "import";

const STARTS: { id: Start; title: string; hint: string; icon: (p: { size?: number }) => ReactElement }[] = [
  { id: "assistant", icon: AssistantIcon, title: "Describe it to the Assistant", hint: "Say what you want, and the Assistant designs it with you." },
  { id: "example", icon: SampleIcon, title: "Start from a sample", hint: "Ready-made pipelines for common jobs. Each asks for what it needs." },
  { id: "empty", icon: BlankIcon, title: "Start empty", hint: "A blank canvas." },
  { id: "copy", icon: CopyIcon, title: "Copy a pipeline", hint: "From this or any project." },
  { id: "import", icon: ImportIcon, title: "Import a file", hint: "A pipeline file (YAML)." },
];

const STEPS = [
  { id: "start", label: "Start" },
  { id: "details", label: "Details" },
  { id: "review", label: "Review" },
];

/** The first pipeline in a pipeline file, drawn-ready (positions filled in), or null when it isn't one. */
export function drawable(text: string): Pipeline | null {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return null;
  }
  const first = (doc as { pipelines?: unknown[] } | null)?.pipelines?.[0] as Partial<Pipeline> | undefined;
  if (!first || typeof first !== "object") return null;
  return arranged({ id: "preview", name: "", running: false, retries: [], ...first, triggers: first.triggers ?? [], steps: first.steps ?? [], edges: first.edges ?? [] } as Pipeline);
}

/** Boxes without a place get one from the auto-arrange. */
function arranged(p: Pipeline): Pipeline {
  if (![...p.triggers, ...p.steps, ...subsOf(p)].some((b) => b.x === undefined || b.y === undefined)) return p;
  const at = autoArrange(p);
  return { ...p, triggers: p.triggers.map((t) => ({ ...t, ...(at[t.id] ?? {}) })), steps: p.steps.map((s) => ({ ...s, ...(at[s.id] ?? {}) })), ...(p.subpipelines ? { subpipelines: p.subpipelines.map((x) => ({ ...x, ...(at[x.id] ?? {}) })) } : {}) };
}

/** The canvas's size, for shrinking it to fit. */
function sizeOf(p: Pipeline) {
  const xs = [...p.triggers, ...p.steps, ...subsOf(p)].map((b) => (b.x ?? 0) + W);
  const ys = [...p.triggers.map((t) => (t.y ?? 0) + heightOf(1)), ...p.steps.map((s) => (s.y ?? 0) + heightOf(outputsOf(s).length)), ...subsOf(p).map((x) => (x.y ?? 0) + heightOf(1))];
  return { w: Math.max(800, ...xs) + 120, h: Math.max(400, ...ys) + 120 };
}

/** What will be made, drawn small. It shrinks to fit; labels hide when it's too small to read; it can be expanded or hidden. */
function Preview({ pipeline, empty, problems }: { pipeline: Pipeline | null; empty?: ReactNode; problems?: Problem[] }) {
  const [view, setView] = useState<"fit" | "wide" | "hidden">("fit");
  const box = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(420);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setAvail(el.clientWidth || 420);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth || 420));
    ro.observe(el);
    return () => ro.disconnect();
  }, [view, pipeline]);
  const size = pipeline ? sizeOf(pipeline) : { w: 800, h: 400 };
  const scale = Math.min(1, avail / size.w);
  return (
    <div className={cls("np-pv", view)} data-testid="new-preview">
      <div className="row">
        <h3 style={{ margin: 0 }}>Preview</h3>
        <span className="grow" />
        {pipeline && view !== "hidden" && (
          <button className="ghost" onClick={() => setView(view === "wide" ? "fit" : "wide")}>
            {view === "wide" ? "Shrink" : "Expand"}
          </button>
        )}
        <button className="ghost" onClick={() => setView(view === "hidden" ? "fit" : "hidden")}>
          {view === "hidden" ? "Show" : "Hide"}
        </button>
      </div>
      {view !== "hidden" &&
        (pipeline ? (
          <div ref={box} className={cls("np-pv-box", scale < 0.45 && "tiny")} style={{ height: size.h * scale }}>
            <div style={{ width: size.w, height: size.h, transform: `scale(${scale})`, transformOrigin: "0 0" }}>
              <GraphCanvas pipeline={pipeline} mode="live" sel={null} onSelect={() => {}} />
            </div>
          </div>
        ) : (
          <div ref={box} className="np-pv-empty dim">
            {empty ?? "Nothing to show yet."}
          </div>
        ))}
      {view !== "hidden" && pipeline && scale < 0.45 && <p className="dim small">Too small to read here: Expand it, or look it over on its canvas after it's made.</p>}
      {view !== "hidden" && !!problems?.length && (
        <ul className="small" data-testid="new-problems">
          {problems.map((m, i) => (
            <li key={i} className={m.level === "error" ? "bad" : "dim"}>
              {m.at ? `${m.at}: ` : ""}
              {m.message}
              {m.level === "error" ? " (it can't start until this is fixed)" : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What `pipeline.copy` answers to a dry run: the copy as it would be made, and its problems in the project. */
interface CopyDry {
  id: string;
  name: string;
  project: string;
  pipeline: Pipeline;
  problems: Problem[];
}

const ACCESS_NAME ={ read: "Read", branch: "Branch", push: "Push", pr: "Open PR", merge: "Merge" } as const;

/** One answer in the Review list, by its question's label. */
function Answer({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value || "—"}</dd>
    </>
  );
}

/** What adding the sample does to its project, in a sentence. */
function projectChangeText(change: NonNullable<SampleAdded["projectChange"]>, where: string, sample?: SampleInfo): string {
  const repos = change.repos.map((r) => {
    const access = sample?.inputs.find((i) => i.kind === "repo" && i.access)?.access;
    return `${r.repo}${access ? ` (${ACCESS_NAME[access]})` : ""}${r.path ? `, with its checkout ${r.path}` : ""}`;
  });
  const things = repos.length ? repos.join("; ") : change.connectors.join(", ");
  return change.boundary === "added" ? `Gives ${where} a boundary: what its pipelines use now, plus ${things}` : `Adds ${things} to ${where}`;
}

export function NewPipeline({ onClose, onOpen }: { onClose(): void; onOpen(id: string): void }) {
  const nav = useNav();
  const into = useProjectChoice();
  const examples = useCall<SampleInfo[]>("example.list", {}, []);
  const all = useCall<Pipeline[]>("pipeline.list", {}, ["config.changed"]);
  const act = useAction();
  const imp = useImport(into.choice);
  const [at, setAt] = useState(0);
  const [start, setStart] = useState<Start | null>(null);
  const [brief, setBrief] = useState("");
  const [exId, setExId] = useState("");
  const [name, setName] = useState("");
  const [from, setFrom] = useState("");
  const [copyName, setCopyName] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  /** What the last dry run of example.add said, and the answers it was for. */
  const [dry, setDry] = useState<{ key: string; r: SampleAdded } | null>(null);
  const project = useCall<{ name: string; workspace?: Workspace }>(into.choice && "id" in into.choice ? "project.show" : null, { id: into.choice && "id" in into.choice ? into.choice.id : "" }, ["config.changed"]);

  const example = examples.data?.find((x) => x.id === exId);
  const pickSample = (id: string) => {
    setExId(id);
    setDry(null);
    setAnswers(Object.fromEntries((examples.data?.find((x) => x.id === id)?.inputs ?? []).filter((i) => i.default !== undefined).map((i) => [i.id, i.default!])));
  };
  const answerKey = example && into.choice ? JSON.stringify([example.id, answers, into.choice]) : "";
  const source = all.data?.find((p) => p.id === from);
  const projectName = (id?: string) => into.projects.find((x) => x.id === id)?.name ?? id ?? "no project";
  const groups = useMemo(() => {
    const by = new Map<string, Pipeline[]>();
    for (const p of [...(all.data ?? [])].sort((a, b) => a.name.localeCompare(b.name))) by.set(p.project ?? "", [...(by.get(p.project ?? "") ?? []), p]);
    return [...by.entries()].sort(([a], [b]) => projectName(a).localeCompare(projectName(b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all.data, into.projects]);

  // A sample is added as a dry run 300 ms after its answers stop changing: it fills in the preview,
  // lists the pipeline's problems and says which answers are wrong. Nothing is made.
  useEffect(() => {
    if (!answerKey || start !== "example") return;
    let live = true;
    const timer = setTimeout(() => {
      call<SampleAdded>("example.add", { id: example!.id, answers, project: into.choice, dryRun: true })
        .then((r) => live && setDry({ key: answerKey, r }))
        .catch(() => {});
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answerKey, start]);
  const dryNow = dry && dry.key === answerKey ? dry.r : null;

  // A copy into an existing project is a dry run too: it draws the copy as it would be made (repos moved)
  // and lists what doesn't fit the project. A new project has no boundary, so there is nothing to check.
  const copyInto = into.choice && "id" in into.choice ? into.choice.id : "";
  const copyKey = start === "copy" && from && copyInto ? JSON.stringify([from, into.choice, copyName.trim()]) : "";
  const [copyDry, setCopyDry] = useState<{ key: string; r: CopyDry } | null>(null);
  useEffect(() => {
    if (!copyKey) return;
    let live = true;
    const timer = setTimeout(() => {
      call<CopyDry>("pipeline.copy", { id: from, project: copyInto, ...(copyName.trim() ? { name: copyName.trim() } : {}), dryRun: true })
        .then((r) => live && setCopyDry({ key: copyKey, r }))
        .catch(() => {});
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copyKey]);
  const copyDryNow = copyDry && copyDry.key === copyKey ? copyDry.r : null;
  const answerErrors = dryNow?.answerErrors ?? {};
  const allAnswered = !!example && example.inputs.every((i) => !needsAnswer(i) || !!answers[i.id]?.trim());

  const preview = useMemo(() => {
    if (start === "example") return dry && example ? drawable(dry.r.pipeline.yaml) : example ? drawable(example.yaml) : null;
    if (start === "copy") return copyDryNow ? arranged(copyDryNow.pipeline) : source ? arranged(source) : null;
    if (start === "import") return imp.yaml.trim() ? drawable(imp.yaml) : null;
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, example, source, imp.yaml, dry, copyDryNow]);
  // An imported file's problems are listed under its box; a sample's and a copy's come from their dry runs.
  const previewProblems: Problem[] = start === "example" ? (dryNow?.problems ?? []) : start === "copy" ? (copyDryNow?.problems ?? []) : [];
  const emptyNote =
    start === "assistant" ? "The Assistant will draw it with you." : start === "empty" ? "Add a trigger to start." : start === "import" && imp.yaml.trim() ? "This file can't be drawn here; checking it lists what it would make." : "Pick a starting point to see what it makes.";

  const finalName = start === "empty" ? name.trim() || "New pipeline" : start === "copy" ? copyName.trim() || (source ? source.name : "") : start === "example" ? (example?.title ?? "") : "";
  const sameProject = !!source && !!into.choice && "id" in into.choice && source.project === into.choice.id;
  const where = into.choice ? ("id" in into.choice ? projectName(into.choice.id) : into.choice.name) : "";

  const makeEmpty = async () => {
    const id = slugId(name);
    const project = await projectFor(into.choice!);
    const p: Pipeline = { id, name: name.trim() || "New pipeline", running: false, triggers: [], steps: [], edges: [], retries: [60, 600], project };
    await call("pipeline.put", { config: p });
    return id;
  };
  const makeExample = async () => {
    const r = await call<SampleAdded>("example.add", { id: example!.id, answers, project: into.choice });
    return r.pipeline.id;
  };
  /** Copy a pipeline: arrives stopped and opens in Edit; a copy into another project is reviewed by the Assistant. */
  const makeCopy = async () => {
    const project = await projectFor(into.choice!);
    const r = await call<{ id: string; name: string; problems: Problem[] }>("pipeline.copy", { id: from, project, ...(copyName.trim() ? { name: copyName.trim() } : {}) });
    onClose();
    nav.go("pipelines", { id: r.id, mode: "edit" });
    if (source && source.project !== project) {
      const target = await call<{ name: string; workspace?: { repos: { connector: string; repo: string }[]; connectors: string[] } }>("project.show", { id: project }).catch(() => null);
      const repos = target?.workspace ? target.workspace.repos.map((x) => `${x.repo} (${x.connector})`).join(", ") || "none" : "any (the project doesn't limit them)";
      const conns = target?.workspace ? [...new Set([...target.workspace.connectors, ...target.workspace.repos.map((x) => x.connector)])].join(", ") || "none" : "any (the project doesn't limit them)";
      const found = r.problems.length
        ? `The pipeline check found:\n${r.problems.map((x) => `- ${x.at ?? "pipeline"}: ${x.message} (${x.level})`).join("\n")}\n` +
          `Propose the changes for these first. Then look for anything else that only fitted ${projectName(source.project)}: channels, folders, and ids written in prompts. `
        : `The pipeline check found nothing outside the project. Look for anything that only fitted ${projectName(source.project)}: connections, repos, channels, folders, and ids written in prompts. `;
      askInAssistant({
        pipeline: r.id,
        text:
          `I copied the pipeline "${source.name}" (${source.id}) from the project ${projectName(source.project)} into the project ${target?.name ?? project}, as "${r.name}" (${r.id}). It's open in the editor and stopped. ` +
          found +
          `${target?.name ?? project} can use these repos: ${repos}; and these connections: ${conns}. ` +
          `Say what has to change for it to work in ${target?.name ?? project} and offer the change; if nothing does, say so. Then ask me what else I'd like to change.`,
      });
    }
  };
  const create = () => {
    if (start === "import") return void imp.make();
    if (start === "copy") return void act.run(makeCopy);
    void act.run(start === "example" ? makeExample : makeEmpty).then((id) => id && (onClose(), onOpen(id)));
  };
  const openAssistant = () => (onClose(), designInAssistant(brief.trim() || undefined));

  const ready = !!start && (start === "assistant" || !!into.choice);
  const detailsReady = start === "example" ? allAnswered && !!dryNow && Object.keys(answerErrors).length === 0 : start === "copy" ? !!from : start === "import" ? !!imp.yaml.trim() : !!start;

  // Where Next goes, and what it's called, at each step.
  const next = (() => {
    if (at === 0) return { label: "Next", disabled: !ready, go: () => setAt(1) };
    if (at === 1) {
      if (start === "assistant") return { label: "Open the Assistant", disabled: false, go: openAssistant };
      if (start === "import" && !imp.checked) return { label: "Check it", disabled: !detailsReady || imp.act.busy, go: () => void imp.check() };
      return { label: "Next", disabled: !detailsReady || (start === "import" && !imp.checked), go: () => setAt(2) };
    }
    return { label: start === "import" ? "Import, stopped" : "Create pipeline", disabled: !!imp.made, go: create };
  })();
  const busy = act.busy || imp.act.busy;
  const error = act.error;

  // Esc closes, Enter does what the main button does (but not inside a text box, where it's a new line or a choice).
  const keys = useRef({ close: onClose, next });
  keys.current = { close: onClose, next };
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") return keys.current.close();
      const t = e.target as HTMLElement;
      if (e.key === "Enter" && !["TEXTAREA", "SELECT", "BUTTON", "A"].includes(t.tagName) && !keys.current.next.disabled) keys.current.next.go();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const tiles = (
    <>
      <ProjectChoiceField c={into} />
      <h3 style={{ marginBottom: 6 }}>How do you want to start?</h3>
      <div className="gallery np-tiles" role="radiogroup" aria-label="Starting point">
        {STARTS.map((s) => (
          <button key={s.id} role="radio" aria-checked={start === s.id} className={cls("tile", start === s.id && "on")} onClick={() => setStart(s.id)} data-testid={`start-${s.id}`}>
            <span className="np-tile-icon"><s.icon size={40} /></span>
            <b>{s.title}</b>
            {s.id === "assistant" && <span className="badge ok">Recommended</span>}
            <span className="dim small">{s.hint}</span>
          </button>
        ))}
      </div>
    </>
  );

  const details = (() => {
    switch (start) {
      case "assistant":
        return (
          <Field label="What should it do?" help="Optional. The Assistant opens in a new conversation and starts from this; you can also just open it and talk.">
            <textarea autoFocus rows={5} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="When a GitHub issue gets the label bug, check it and …" data-testid="new-brief" />
          </Field>
        );
      case "example":
        return (
          <>
            <SamplePicker samples={examples.data ?? []} picked={exId} onPick={pickSample} answers={answers} setAnswer={(id, v) => setAnswers((a) => ({ ...a, [id]: v }))} errors={answerErrors} workspace={project.data?.workspace} onSetUp={() => (onClose(), nav.go("settings", { tab: "connectors" }))} />
            {examples.error && <Err error={examples.error} />}
          </>
        );
      case "empty":
        return (
          <Field label="Name" help={<span className="mono">id: {slugId(name)}</span>}>
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="New pipeline" data-testid="new-name" />
          </Field>
        );
      case "copy":
        return (
          <>
            <Field label="Pipeline to copy" help="Any pipeline, from any project. Its steps, triggers, lines and connections are copied; its items and history aren't.">
              <select
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setCopyName("");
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
              <input value={copyName} onChange={(e) => setCopyName(e.target.value)} placeholder={source?.name ?? ""} data-testid="copy-name" />
            </Field>
            <p className="small dim">
              The copy arrives stopped and opens in Edit. Anything that doesn't fit the project it goes in (connections, repos, access, AI accounts) is listed in the preview. Copied into another project, the Assistant also opens in a new conversation and reviews it.
            </p>
          </>
        );
      case "import":
        return <ImportFields s={imp} intro={false} />;
      default:
        return null;
    }
  })();

  const copyErrors = copyDryNow?.problems.filter((x) => x.level === "error").length ?? 0;
  const copyWarnings = (copyDryNow?.problems.length ?? 0) - copyErrors;
  const thenOpens =start === "copy" ? `opens in Edit${source && !sameProject ? ", and the Assistant reviews it" : ""}` : "opens on its canvas";
  const review = (
    <>
      <dl className="np-summary" data-testid="new-summary">
        <dt>Starting point</dt>
        <dd>{STARTS.find((s) => s.id === start)?.title}</dd>
        {start !== "import" && (
          <>
            <dt>Name</dt>
            <dd>{finalName}</dd>
          </>
        )}
        {start === "example" &&
          example?.inputs.map((i) => (
            <Answer key={i.id} label={i.label} value={answers[i.id] ?? ""} />
          ))}
        <dt>Project</dt>
        <dd>{where}</dd>
        {start === "example" && dryNow?.projectChange && (
          <>
            <dt>Project change</dt>
            <dd data-testid="new-project-change">{projectChangeText(dryNow.projectChange, where, example)}</dd>
          </>
        )}
        {start === "copy" && !!copyDryNow?.problems.length && (
          <>
            <dt>Problems in {where}</dt>
            <dd data-testid="new-copy-problems">
              {copyErrors} {copyErrors === 1 ? "error" : "errors"}, {copyWarnings} {copyWarnings === 1 ? "warning" : "warnings"}
              {copyErrors > 0 && "; it can't be started until the errors are fixed"}
            </dd>
          </>
        )}
        <dt>Arrives</dt>
        <dd>Stopped</dd>
        {start !== "import" && (
          <>
            <dt>Then</dt>
            <dd>{thenOpens}</dd>
          </>
        )}
      </dl>
      {start === "import" && <ImportFields s={imp} intro={false} onMade={(id) => (onClose(), onOpen(id))} />}
    </>
  );

  return (
    <WizardShell title="New pipeline" type="pipeline" crumb="Pipelines" icon={<span aria-hidden="true">⛓</span>} onClose={onClose} testId="new-pipeline-wizard">
      <StepRail steps={STEPS} at={at} onGo={setAt} />
      <StepBody>
        <div className="np-cols">
          <div className="np-main">
            {at === 0 && tiles}
            {at === 1 && details}
            {at === 2 && review}
            <Err error={error} />
          </div>
          {at > 0 && start !== "assistant" && <Preview pipeline={preview} empty={emptyNote} problems={previewProblems} />}
        </div>
      </StepBody>
      <WizardNav onBack={at > 0 ? () => setAt(at - 1) : undefined} onNext={next.go} nextLabel={next.label} nextDisabled={next.disabled} busy={busy} busyLabel={start === "import" && at === 1 ? "Checking…" : "Working…"} />
    </WizardShell>
  );
}
