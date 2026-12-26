import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Err, Field } from "../../components";
import { askInAssistant, call, cls, designInAssistant, useAction, useCall, useNav, useProject } from "../../lib";
import { AssistantIcon, BlankIcon, CopyIcon, ImportIcon, SampleIcon } from "../../icons";
import { projectAvatarFace } from "../../project-avatar";
import { StepBody, StepRail, WizardNav, WizardShell } from "../settings/wizard/Frame";
import { ImportFields, useImport } from "./FileTab";
import { readDrawing } from "./drawable";
import { createEmpty, dropAnswers, leaveAnswers, leftAnswers, likelyId, oneAtATime, type WizardAnswers } from "./new-draft";
import { projectFor, useProjectChoice, type ProjectChoice } from "./parts";
import { arranged, drawable, Preview } from "./preview";
import { allAnswered, answersFor, asked, autofill, joinAnswers, planPages, questionKey, setOwn, setShared, splitAnswers, usersOf, type CartAnswers } from "./sample-cart";
import type { LatestInfo } from "./sample-update";
import { SampleChooser, useNeeds, type Picked } from "./SampleChooser";
import { SampleSetup, type RepoChoices } from "./SampleSetup";
import type { Pipeline, Problem } from "./types";
import type { SampleAdded, SampleGroup, SampleInfo, SampleInput } from "../../../shared/samples";
import type { Workspace } from "../../../shared/workspace";
import "./new-pipeline.css";

export { drawable } from "./preview";

/**
 * Pipelines → New pipeline: a full-width wizard. First the project it goes in, then how to start.
 * From samples: Choose (put any number in the cart), Set up (their questions, each asked once) and
 * Review. Otherwise: Details and Review. Nothing is written until the last button, so closing it at
 * any point makes nothing; the answers are kept, and offered when it is opened again. Everything it
 * makes arrives stopped.
 */

type Start = "assistant" | "example" | "empty" | "copy" | "import";

const STARTS: { id: Start; title: string; hint: string; icon: (p: { size?: number }) => ReactElement }[] = [
  { id: "assistant", icon: AssistantIcon, title: "Describe it to the Assistant", hint: "Say what you want, and the Assistant designs it with you." },
  { id: "example", icon: SampleIcon, title: "Start from a sample", hint: "Ready-made pipelines for common jobs. Pick one or several." },
  { id: "empty", icon: BlankIcon, title: "Start empty", hint: "A blank canvas." },
  { id: "copy", icon: CopyIcon, title: "Copy a pipeline", hint: "From this or any project." },
  { id: "import", icon: ImportIcon, title: "Import a file", hint: "A pipeline file (YAML)." },
];

type StepId = "project" | "start" | "choose" | "setup" | "details" | "review";
const LABEL: Record<StepId, string> = { project: "Project", start: "Start", choose: "Choose", setup: "Set up", details: "Details", review: "Review" };
const stepsFor = (start: Start | null): StepId[] => (start === "example" ? ["project", "start", "choose", "setup", "review"] : start === "assistant" ? ["project", "start", "details"] : ["project", "start", "details", "review"]);

/** What `pipeline.copy` answers to a dry run: the copy as it would be made, and its problems in the project. */
interface CopyDry {
  id: string;
  name: string;
  project: string;
  pipeline: Pipeline;
  problems: Problem[];
}

const ACCESS_NAME = { read: "Read", branch: "Branch", push: "Push", pr: "Open PR", merge: "Merge" } as const;

/** What adding the sample does to its project, in a sentence. */
function projectChangeText(change: NonNullable<SampleAdded["projectChange"]>, where: string, sample?: SampleInfo): string {
  const repos = change.repos.map((r) => {
    const access = sample?.inputs.find((i) => i.kind === "repo" && i.access)?.access;
    return `${r.repo}${access ? ` (${ACCESS_NAME[access]})` : ""}${r.path ? `, with its checkout ${r.path}` : ""}`;
  });
  const things = repos.length ? repos.join("; ") : change.connectors.join(", ");
  return change.boundary === "added" ? `Gives ${where} a boundary: what its pipelines use now, plus ${things}` : `Adds ${things} to ${where}`;
}

/** A sample's steps to review: how many, and how many are AI or Ask me. */
function stepCount(s: SampleInfo) {
  const p = drawable(s.yaml);
  const steps = p?.steps ?? [];
  return { all: steps.length, ai: steps.filter((x) => x.kind === "build" || (x.kind === "decision" && (x.method === "ai" || x.method === "decider"))).length, ask: steps.filter((x) => x.kind === "ask").length };
}

/** What a pipeline can change outside Night Shift: its actions by name, and code its agents change in a worktree. */
function changesOf(yaml: string): string {
  const p = drawable(yaml);
  if (!p) return "";
  const asks = new Set(p.steps.filter((x) => x.kind === "ask").map((x) => x.id));
  const actions = p.steps.filter((x) => x.kind === "action");
  const code = p.steps.some((x) => x.kind === "build" && x.mode === "agent" && x.workspace?.type === "git");
  const parts = [...(code ? ["Changes code on a branch of its own"] : []), ...new Set(actions.map((x) => x.name))];
  if (!parts.length) return "Nothing outside Night Shift";
  const held = actions.length > 0 && actions.every((a) => p.edges.some((e) => e.to === a.id && asks.has(e.from)));
  return `${parts.join("; ")}${held ? ", after you say yes" : ""}`;
}

/** Step 1: the project, by icon and name, or a new one by name. */
function ProjectStep({ into, fresh, setFresh }: { into: ReturnType<typeof useProjectChoice>; fresh: boolean; setFresh(v: boolean): void }) {
  const scope = useProject();
  if (!into.loaded) return null;
  const newOne = (
    <input value={into.name} onChange={(e) => into.setName(e.target.value)} placeholder="Name of a new project" aria-label="Name of a new project" data-testid="new-project-name" />
  );
  return (
    <>
      <h3 style={{ margin: 0 }}>Which project is it for?</h3>
      <p className="dim" style={{ margin: 0 }}>
        The new pipelines go in this project, and their setup questions are filled in from it.
      </p>
      {into.none ? (
        <Field label="Project" help="Every pipeline belongs to a project. This makes one; give it repos, folders and limits later in Projects → Settings.">
          {newOne}
        </Field>
      ) : (
        <div className="np-projects" role="radiogroup" aria-label="Project" data-testid="new-project">
          {into.projects.map((p) => (
            <label key={p.id} className={cls("np-project", !fresh && into.id === p.id && "on")} data-testid={`new-project-${p.id}`}>
              <input type="radio" name="np-project" checked={!fresh && into.id === p.id} onChange={() => (setFresh(false), into.setId(p.id))} />
              <span className="proj-avatar np-av" aria-hidden="true">
                {projectAvatarFace({ id: p.id, name: p.name, icons: scope.icons })}
              </span>
              <b>{p.name}</b>
            </label>
          ))}
          <label className={cls("np-project", "np-project-new", fresh && "on")} data-testid="new-project-fresh">
            <input type="radio" name="np-project" checked={fresh} onChange={() => setFresh(true)} />
            <span className="proj-avatar np-av" aria-hidden="true">
              +
            </span>
            <span className="np-project-name">
              <b>A new project</b>
              {fresh && newOne}
            </span>
          </label>
        </div>
      )}
    </>
  );
}

export function NewPipeline({ onClose, onOpen, latest }: { onClose(): void; onOpen(id: string): void; latest?: LatestInfo }) {
  const nav = useNav();
  const scope = useProject();
  const into = useProjectChoice({ changeable: true });
  // New from latest: the old pipeline's project is chosen, and the wizard starts at the sample's setup page.
  useEffect(() => {
    if (latest?.project && into.loaded) into.setId(latest.project);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [into.loaded]);
  /** New from latest, made: the new pipeline's id, while the old one is still running. */
  const [stopOld, setStopOld] = useState<{ id: string; stopped: boolean } | null>(null);
  /** A new project by name, though there are projects to pick from. */
  const [fresh, setFresh] = useState(false);
  const choice: ProjectChoice | null = fresh ? (into.name.trim() ? { name: into.name.trim() } : null) : into.choice;
  const examples = useCall<SampleInfo[]>("example.list", {}, []);
  const groups = useCall<SampleGroup[]>("example.groups", {}, []);
  const all = useCall<Pipeline[]>("pipeline.list", {}, ["config.changed"]);
  const act = useAction();
  const imp = useImport(choice);
  const [at, setAt] = useState(latest ? 3 : 0);
  const [start, setStart] = useState<Start | null>(latest ? "example" : null);
  const [brief, setBrief] = useState("");
  const [name, setName] = useState("");
  const [from, setFrom] = useState("");
  const [copyName, setCopyName] = useState("");
  /** The chosen project's id; "" for a new one. */
  const projectId = choice && "id" in choice ? choice.id : "";
  const project = useCall<{ id: string; name: string; workspace?: Workspace }>(projectId ? "project.show" : null, { id: projectId }, ["config.changed"]);
  // useCall keeps the last project's answer until the next one's arrives: that one's boundary never counts for this one.
  const workspace = projectId && project.data?.id === projectId ? project.data.workspace : undefined;

  const steps = stepsFor(start);
  const step = steps[at]!;

  // ── samples: the cart, its questions and their dry runs ──
  const [cart, setCart] = useState<string[]>(latest ? [latest.sampleId] : []);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [answers, setAnswers] = useState<CartAnswers>({ shared: {}, own: {} });
  // New from latest: the old pipeline's answers go where Set up reads them, once the sample is known:
  // each question asked of everyone in the shared answers, the ones with a default in the sample's own.
  const seeded = useRef(false);
  useEffect(() => {
    const s = latest && examples.data?.find((x) => x.id === latest.sampleId);
    if (!latest || !s || seeded.current) return;
    seeded.current = true;
    const shared: Record<string, string> = {};
    const own: Record<string, string> = {};
    for (const i of s.inputs) {
      const v = latest.answers[i.id];
      if (v === undefined) continue;
      if (asked(i)) shared[questionKey(s, i)] = v;
      else own[i.id] = v;
    }
    setAnswers({ shared, own: { [s.id]: own } });
  }, [examples.data]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Set up's pages answered sample by sample, by the page's first sample. */
  const [split, setSplit] = useState<Record<string, boolean>>({});
  const [page, setPage] = useState(0);
  /** The last dry run of example.add for each sample, and the answers it was for. */
  const [dry, setDry] = useState<Record<string, { key: string; r: SampleAdded }>>({});
  /** Dry runs that failed, by the answers they were for. Try again asks once more. */
  const [dryFailed, setDryFailed] = useState<Record<string, string>>({});
  const [dryAgain, setDryAgain] = useState(0);
  const [made, setMade] = useState<string[]>([]);
  const cartSamples = useMemo(() => (examples.data ?? []).filter((s) => cart.includes(s.id)), [examples.data, cart]);
  const pages = useMemo(() => planPages(cartSamples), [cartSamples]);
  const users = useMemo(() => usersOf(cartSamples), [cartSamples]);
  const onPage = step === "setup" ? (pages[page]?.samples ?? []) : step === "review" ? cart : [];
  const keyOf = (s: SampleInfo) => JSON.stringify([s.id, answersFor(s, answers), choice]);
  const dryOf = (s: SampleInfo) => (dry[s.id]?.key === keyOf(s) ? dry[s.id]!.r : null);
  const toggle = (id: string) => setCart((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  useEffect(() => setPage((p) => Math.min(p, Math.max(0, pages.length - 1))), [pages.length]);

  // Set up fills in connections, repos and checkouts from the project, and works them out again when
  // the project, the connections or an answer they follow changes. The user's answers are left alone.
  const needs = useNeeds();
  const asksRepo = cartSamples.some((s) => s.inputs.some((i) => asked(i) && (i.kind === "repo" || i.kind === "checkout")));
  const choices = useCall<RepoChoices>(step === "setup" && asksRepo ? "project.repo-choices" : null, {}, ["config.changed"]);
  const fitting = (i: SampleInput) => needs.connections.filter((c) => needs.fits(i, c)).map((c) => c.id);
  const fittingKey = JSON.stringify(cartSamples.map((s) => s.inputs.filter((i) => i.kind === "connection").map(fitting)));
  useEffect(() => {
    if (step !== "setup" || !needs.loaded || !into.loaded) return;
    const checkout = (repo: string) => {
      const key = repo.toLowerCase();
      return choices.data?.known[key]?.path ?? choices.data?.connections.flatMap((c) => c.repos).find((r) => r.path && r.repo.toLowerCase() === key)?.path;
    };
    setAnswers((a) => autofill(cartSamples, a, { project: projectId, workspace, connections: fitting, checkout }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, answers, cartSamples, projectId, workspace, needs.loaded, into.loaded, fittingKey, choices.data]);

  // Each sample on the page is added as a dry run 300 ms after its answers stop changing: it fills in
  // the preview, lists the pipeline's problems and says which answers are wrong. Nothing is made.
  const wanted = onPage
    .map((id) => cartSamples.find((s) => s.id === id))
    .filter((s): s is SampleInfo => !!s && allAnswered(s, answers) && !!choice)
    .map((s) => ({ s, key: keyOf(s) }));
  const wantedKey = JSON.stringify(wanted.map((w) => w.key));
  useEffect(() => {
    const todo = wanted.filter((w) => dry[w.s.id]?.key !== w.key);
    if (!todo.length) return;
    let live = true;
    const timer = setTimeout(() => {
      for (const { s, key } of todo)
        call<SampleAdded>("example.add", { id: s.id, answers: answersFor(s, answers), project: "id" in choice! ? choice.id : choice, dryRun: true })
          .then((r) => live && (setDry((d) => ({ ...d, [s.id]: { key, r } })), setDryFailed(({ [key]: _, ...rest }) => rest)))
          .catch((e: Error) => live && setDryFailed((f) => ({ ...f, [key]: `${s.title}: ${e.message}` })));
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey, dryAgain]);
  const dryNow: Record<string, SampleAdded | null> = Object.fromEntries(cartSamples.map((s) => [s.id, dryOf(s)]));
  const ready = (s: SampleInfo) => allAnswered(s, answers) && !!dryOf(s) && Object.keys(dryOf(s)!.answerErrors).length === 0;

  // ── answers kept when it's closed early ──
  const finished = useRef(false);
  /** It made what it was for: there's nothing to come back to. */
  const finish = () => {
    finished.current = true;
    dropAnswers();
  };
  const now = useRef<WizardAnswers | null>(null);
  now.current = { at, page, start, project: { id: into.id, name: into.name, fresh }, brief, name, from, copyName, yaml: imp.yaml, cart, answers, split };
  useEffect(
    () => () => {
      // New from latest starts from the old pipeline's answers, which are still there.
      if (!finished.current && !latest) leaveAnswers(now.current!);
    },
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [before, setBefore] = useState(() => (latest ? null : leftAnswers()));
  const goOn = (a: WizardAnswers) => {
    setBefore(null);
    setStart(a.start);
    setFresh(a.project.fresh);
    into.setId(a.project.id);
    into.setName(a.project.name);
    setBrief(a.brief);
    setName(a.name);
    setFrom(a.from);
    setCopyName(a.copyName);
    if (a.yaml) imp.edit(a.yaml);
    setCart(a.cart);
    setAnswers(a.answers);
    setSplit(a.split);
    setPage(a.page);
    // A file has to be checked again, so not past where that's done.
    setAt(a.start === "import" ? Math.min(a.at, 2) : a.at);
  };

  // ── copy ──
  const copyInto = choice && "id" in choice ? choice.id : "";
  const copyKey = start === "copy" && from && copyInto ? JSON.stringify([from, choice, copyName.trim()]) : "";
  const [copyDry, setCopyDry] = useState<{ key: string; r: CopyDry } | null>(null);
  useEffect(() => {
    if (!copyKey) return;
    let live = true;
    const timer = setTimeout(() => {
      call<CopyDry>("pipeline.copy", { id: from, project: copyInto, ...(copyName.trim() ? { name: copyName.trim() } : {}), dryRun: true })
        .then((r) => live && (setCopyDry({ key: copyKey, r }), setDryFailed(({ [copyKey]: _, ...rest }) => rest)))
        .catch((e: Error) => live && setDryFailed((f) => ({ ...f, [copyKey]: e.message })));
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copyKey, dryAgain]);
  const copyDryNow = copyDry && copyDry.key === copyKey ? copyDry.r : null;
  const source = all.data?.find((p) => p.id === from);
  const unchecked = [...wanted.map((w) => w.key), copyKey].flatMap((k) => (k && dryFailed[k] ? [dryFailed[k]!] : []));
  const projectName = (id?: string) => into.projects.find((x) => x.id === id)?.name ?? id ?? "no project";
  const groupsByProject = useMemo(() => {
    const by = new Map<string, Pipeline[]>();
    for (const p of [...(all.data ?? [])].sort((a, b) => a.name.localeCompare(b.name))) by.set(p.project ?? "", [...(by.get(p.project ?? "") ?? []), p]);
    return [...by.entries()].sort(([a], [b]) => projectName(a).localeCompare(projectName(b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all.data, into.projects]);

  const preview = useMemo(() => {
    if (start === "copy") return copyDryNow ? arranged(copyDryNow.pipeline) : source ? arranged(source) : null;
    return null;
  }, [start, source, copyDryNow]);
  const drawing = useMemo(() => (start === "import" && imp.yaml.trim() ? readDrawing(imp.yaml) : null), [start, imp.yaml]);
  const previewProblems: Problem[] = start === "copy" ? (copyDryNow?.problems ?? []) : [];
  const emptyNote = start === "empty" ? "Add a trigger to start." : drawing?.problem ? drawing.problem : "Pick a starting point to see what it makes.";

  const finalName = start === "empty" ? name.trim() || "New pipeline" : start === "copy" ? copyName.trim() || (source ? source.name : "") : "";
  const sameProject = !!source && !!choice && "id" in choice && source.project === choice.id;
  const where = choice ? ("id" in choice ? projectName(choice.id) : choice.name) : "";

  /** The project the new pipelines go in, made if it's new; the app switches to it when it's looking at another. */
  const target = async () => {
    const id = await projectFor(choice!);
    if (scope.id && scope.id !== id) scope.set(id);
    return id;
  };
  const makeEmpty = async () => {
    return createEmpty(call, name, await target());
  };
  /** Adds the cart's samples one after another; what's made leaves the cart, so a retry adds only the rest. */
  const makeSamples = async () => {
    let first = made[0];
    const project = await target();
    for (const s of cartSamples) {
      const r = await call<SampleAdded>("example.add", { id: s.id, answers: answersFor(s, answers), project });
      first ??= r.pipeline.id;
      setMade((m) => [...m, r.pipeline.id]);
      setCart((c) => c.filter((x) => x !== s.id));
    }
    return first;
  };
  /** Copy a pipeline: arrives stopped and opens in Edit; a copy into another project is reviewed by the Assistant. */
  const makeCopy = async () => {
    const project = await target();
    const r = await call<{ id: string; name: string; problems: Problem[] }>("pipeline.copy", { id: from, project, ...(copyName.trim() ? { name: copyName.trim() } : {}) });
    finish();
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
  const only = useRef(oneAtATime()).current;
  const create = () =>
    void only(async () => {
      if (start === "import") return void ((await imp.make()) && finish());
      if (start === "copy") return void (await act.run(makeCopy));
      const id = await act.run(start === "example" ? makeSamples : makeEmpty);
      if (!id) return;
      finish();
      // New from latest: the old pipeline is never touched, but if it still runs the result offers to stop it.
      if (latest?.running) return setStopOld({ id, stopped: false });
      onClose();
      onOpen(id);
    });
  /** The Assistant designs in the project being looked at, so that becomes the chosen one first. */
  const openAssistant = () =>
    void only(() =>
      act.run(async () => {
        const id = await projectFor(choice!);
        if (scope.id !== id) scope.set(id); // the Assistant designs in the project being looked at
        finish();
        onClose();
        designInAssistant(brief.trim() || undefined);
      }),
    );

  // Where Next goes, and what it's called, at each step.
  const here = (pages[page]?.samples ?? []).map((id) => cartSamples.find((s) => s.id === id)).filter((s): s is SampleInfo => !!s);
  const detailsReady = start === "copy" ? !!from : start === "import" ? !!imp.yaml.trim() : !!start;
  const next = (() => {
    const go = () => setAt(at + 1);
    switch (step) {
      case "project":
        return { label: "Next", disabled: !choice, go };
      case "start":
        return { label: "Next", disabled: !start, go };
      case "choose":
        return { label: cart.length ? `Next: set up ${cart.length} ${cart.length === 1 ? "pipeline" : "pipelines"}` : "Next", disabled: !cart.length, go: () => (setPage(0), go()) };
      case "setup": {
        const last = page >= pages.length - 1;
        const following = pages[page + 1]?.samples.map((id) => cartSamples.find((s) => s.id === id)?.title ?? id).join(" + ");
        return { label: last ? "Next: review" : `Next: ${following}`, disabled: !here.length || !here.every(ready), go: () => (last ? go() : setPage(page + 1)) };
      }
      case "details":
        if (start === "assistant") return { label: "Open the Assistant", disabled: !choice, go: openAssistant };
        if (start === "import" && !imp.checked) return { label: "Check it", disabled: !detailsReady || imp.act.busy, go: () => void imp.check() };
        return { label: "Next", disabled: !detailsReady || (start === "import" && !imp.checked), go };
      default:
        if (start === "example") return { label: `Create ${cart.length} ${cart.length === 1 ? "pipeline" : "pipelines"}, stopped`, disabled: !cart.length || !cartSamples.every(ready), go: create };
        return { label: start === "import" ? "Import, stopped" : "Create pipeline", disabled: !!imp.made, go: create };
    }
  })();
  const back = step === "setup" && page > 0 ? () => setPage(page - 1) : at > 0 ? () => (steps[at - 1] === "setup" && setPage(Math.max(0, pages.length - 1)), setAt(at - 1)) : undefined;
  const busy = act.busy || imp.act.busy;
  const error = act.error;

  // Esc closes, Enter does what the main button does (but not inside a text box, where it's a new line or a choice).
  const keys = useRef({ close: onClose, next, busy });
  keys.current = { close: onClose, next, busy };
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      // A dialog over the wizard (a sample's Documentation) has the keys to itself.
      if (document.querySelector(".overlay .modal")) return;
      if (e.defaultPrevented) return;
      if (e.key === "Escape") return keys.current.close();
      const t = e.target as HTMLElement;
      if (e.key === "Enter" && !e.repeat && !keys.current.busy && !["TEXTAREA", "SELECT", "BUTTON", "A"].includes(t.tagName) && (t as HTMLInputElement).type !== "search" && !keys.current.next.disabled) keys.current.next.go();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const tiles = (
    <>
      <h3 style={{ margin: 0 }}>How do you want to start?</h3>
      <p className="dim small" style={{ margin: 0 }}>
        In <b>{where}</b>.
      </p>
      <div className="gallery np-tiles" role="radiogroup" aria-label="Starting point">
        {STARTS.map((s) => (
          <button key={s.id} role="radio" aria-checked={start === s.id} className={cls("tile", start === s.id && "on")} onClick={() => setStart(s.id)} data-testid={`start-${s.id}`}>
            <span className="np-tile-icon">
              <s.icon size={40} />
            </span>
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
          <Field label="What should it do?" help={`Optional. The Assistant opens in a new conversation, in ${where}, and starts from this; you can also just open it and talk.`}>
            <textarea autoFocus rows={5} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="When a GitHub issue gets the label bug, check it and …" data-testid="new-brief" />
          </Field>
        );
      case "empty":
        return (
          <Field label="Name" help={<span className="mono">id: {likelyId(name, (all.data ?? []).map((p) => p.id))}</span>}>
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
                {groupsByProject.map(([project, ps]) => (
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
  const thenOpens = start === "copy" ? `opens in Edit${source && !sameProject ? ", and the Assistant reviews it" : ""}` : "opens on its canvas";
  const reviewWarning = (
    <section className="np-warn" aria-label="Review every step" data-testid="new-review-warning">
      <h3>Review every step before you start {start === "example" && cart.length > 1 ? "them" : "it"}</h3>
      <p>
        Once started, a pipeline acts for you in the places you connected: it can read, change, send and post things there. {start === "example" ? "A sample is a starting point, not a finished pipeline. " : ""}Before you start
        {start === "example" && cart.length > 1 ? " each one" : " it"}, open it and go through <b>every step</b>: what it watches for, what the AI is told to do, and what it changes or sends.
      </p>
      <p className="small">
        {start === "example" && cart.length > 1 ? "They arrive" : "It arrives"} <b>stopped</b> and {start === "example" && cart.length > 1 ? "stay" : "stays"} stopped until you start {start === "example" && cart.length > 1 ? "them" : "it"} yourself.
      </p>
    </section>
  );
  const whereName = where;
  const sampleReview = (
    <>
      {reviewWarning}
      <h3 style={{ margin: 0 }}>What will be made in {whereName}</h3>
      <table className="np-review" data-testid="new-summary">
        <thead>
          <tr>
            <th>Pipeline</th>
            <th>Steps to review</th>
            <th>What it can change</th>
          </tr>
        </thead>
        <tbody>
          {cartSamples.map((s) => {
            const n = stepCount(s);
            const d = dryOf(s);
            const got = answersFor(s, answers);
            const errors = d?.problems.filter((x) => x.level === "error").length ?? 0;
            const extra = [n.ai && `${n.ai} AI`, n.ask && `${n.ask} Ask me`].filter(Boolean).join(", ");
            const where = s.inputs.filter((i) => asked(i) && i.kind !== "checkout" && got[i.id]).map((i) => got[i.id]);
            return (
              <tr key={s.id} data-testid={`review-${s.id}`}>
                <td>
                  <b>{s.title}</b>
                  {where.length > 0 && <div className="small dim">{where.join(" · ")}</div>}
                  {d?.projectChange && (
                    <div className="small dim" data-testid={`review-change-${s.id}`}>
                      {projectChangeText(d.projectChange, whereName, s)}
                    </div>
                  )}
                  {errors > 0 && <div className="small warn-text">{errors} {errors === 1 ? "problem" : "problems"} to fix before it can start</div>}
                </td>
                <td>
                  {n.all}
                  {extra && <span className="dim small"> ({extra})</span>}
                </td>
                <td className="small" data-testid={`review-changes-${s.id}`}>
                  {changesOf(d?.pipeline.yaml ?? s.yaml)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {made.length > 0 && (
        <p className="small" data-testid="new-made">
          Already made: {made.join(", ")}. {cart.length ? "Create adds the rest." : ""}
        </p>
      )}
      <p className="small dim">
        Then {cartSamples[0]?.title ?? "the first one"} opens on its canvas. Each new pipeline shows <span className="badge warn">Not reviewed</span> in Pipelines and on its canvas until you press <b>Mark reviewed</b> there. It can't be started until you do.
      </p>
    </>
  );
  const review =
    start === "example" ? (
      sampleReview
    ) : (
      <>
        {reviewWarning}
        <dl className="np-summary" data-testid="new-summary">
          <dt>Starting point</dt>
          <dd>{STARTS.find((s) => s.id === start)?.title}</dd>
          {start !== "import" && (
            <>
              <dt>Name</dt>
              <dd>{finalName}</dd>
            </>
          )}
          <dt>Project</dt>
          <dd>{where}</dd>
          {start === "copy" && !!copyDryNow?.problems.length && (
            <>
              <dt>Problems in {where}</dt>
              <dd data-testid="new-copy-problems">
                {copyErrors} {copyErrors === 1 ? "error" : "errors"}, {copyWarnings} {copyWarnings === 1 ? "warning" : "warnings"}
                {copyErrors > 0 && "; it can't be started until the errors are fixed"}
              </dd>
            </>
          )}
          {start !== "import" && (
            <>
              <dt>Then</dt>
              <dd>{thenOpens}</dd>
            </>
          )}
        </dl>
        {start === "import" && <ImportFields s={imp} intro={false} onMade={(id) => (finish(), onClose(), onOpen(id))} />}
      </>
    );

  const splitKey = pages[page]?.samples[0] ?? "";
  const body = (() => {
    switch (step) {
      case "project":
        return <ProjectStep into={into} fresh={fresh} setFresh={setFresh} />;
      case "start":
        return tiles;
      case "choose":
        return (
          <>
            <SampleChooser samples={examples.data ?? []} groups={groups.data ?? []} cart={cart} onToggle={toggle} picked={picked} onPick={setPicked} />
            {examples.error && <Err error={examples.error} />}
          </>
        );
      case "setup":
        return pages.length ? (
          <SampleSetup
            cart={cartSamples}
            pages={pages}
            at={Math.min(page, pages.length - 1)}
            users={users}
            answers={answers}
            setShared={(key, v) => setAnswers((a) => setShared(a, key, v))}
            setOwn={(s, i, v) => setAnswers((a) => setOwn(a, s, i, v))}
            split={!!split[splitKey]}
            setSplit={(on) => {
              setSplit((x) => ({ ...x, [splitKey]: on }));
              setAnswers((a) => (on ? splitAnswers : joinAnswers)(a, here, pages[page]?.keys ?? []));
            }}
            dry={dryNow}
            projectName={where}
            workspace={workspace}
            needs={needs}
            choices={choices.data}
            onSetUp={() => (onClose(), nav.go("settings", { tab: "connectors" }))}
          />
        ) : (
          <p className="dim">The cart is empty: go back and add a sample.</p>
        );
      case "details":
        return details;
      default:
        return review;
    }
  })();
  const sideBySide = (step === "details" || step === "review") && (start === "empty" || start === "copy" || start === "import");

  if (stopOld && latest)
    return (
      <WizardShell title="New pipeline" type="pipeline" crumb="Pipelines" icon={<span aria-hidden="true">⛓</span>} onClose={() => (onClose(), onOpen(stopOld.id))} testId="new-pipeline-wizard" className="np-wiz">
        <StepBody>
          <div className="np-main" data-testid="new-latest-done">
            <h3 style={{ margin: 0 }}>Made {made.join(", ")}, stopped.</h3>
            <p>
              {stopOld.stopped ? `${latest.name} is stopped.` : `${latest.name} is still running.`} Nothing was deleted.
            </p>
            <Err error={act.error} />
            <div className="row">
              {!stopOld.stopped && (
                <button disabled={act.busy} onClick={() => void act.run(() => call("pipeline.stop", { id: latest.pipelineId })).then((r) => r !== undefined && setStopOld({ ...stopOld, stopped: true }))} data-testid="stop-old">
                  Stop {latest.name}
                </button>
              )}
              <button className="primary" onClick={() => (onClose(), onOpen(stopOld.id))} data-testid="open-new">
                Open the new pipeline
              </button>
            </div>
          </div>
        </StepBody>
      </WizardShell>
    );

  return (
    <WizardShell title="New pipeline" type="pipeline" crumb="Pipelines" icon={<span aria-hidden="true">⛓</span>} onClose={onClose} testId="new-pipeline-wizard" className="np-wiz">
      <StepRail steps={steps.map((id) => ({ id, label: LABEL[id] }))} at={at} onGo={(i) => (setAt(i), steps[i] === "setup" && setPage(0))} />
      <StepBody>
        <div className={cls("np-cols", sideBySide && "with-preview")}>
          <div className="np-main">
            {latest && (
              <p className="small" data-testid="new-from-latest-note">
                New from latest: version {latest.to} of {latest.title}, beside {latest.name}.
              </p>
            )}
            {before && step === "project" && (
              <div className="np-left row" role="status" data-testid="new-left">
                <span className="grow">You closed New pipeline before it was finished. Your answers are still here.</span>
                <button onClick={() => goOn(before)} data-testid="new-left-continue">
                  Continue where I left off
                </button>
                <button className="ghost" onClick={() => (dropAnswers(), setBefore(null))}>
                  Start over
                </button>
              </div>
            )}
            {body}
            {unchecked.length > 0 && (
              <div data-testid="new-unchecked">
                <Err error={`Couldn't check it: ${unchecked.join("; ")}`} />
                <button className="small" onClick={() => setDryAgain((n) => n + 1)}>
                  Try again
                </button>
              </div>
            )}
            <Err error={error} />
          </div>
          {sideBySide && <Preview pipeline={drawing ? drawing.pipeline : preview} empty={emptyNote} problems={drawing?.pipeline && drawing.problem ? [{ level: "warning", message: drawing.problem }] : previewProblems} />}
        </div>
      </StepBody>
      <WizardNav onBack={back} onNext={next.go} nextLabel={next.label} nextDisabled={next.disabled} busy={busy} busyLabel={start === "import" && step === "details" ? "Checking…" : "Working…"}>
        {step === "choose" && <span className="small dim" data-testid="cart-count">{cart.length ? `${cart.length} in the cart` : "Nothing in the cart yet"}</span>}
      </WizardNav>
    </WizardShell>
  );
}
