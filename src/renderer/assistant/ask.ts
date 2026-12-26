import { STAGE_LABELS } from "../../shared/ui";
import { PAGES, pipelineEditor, type AskAbout, type PageId, type Params, type ProjectScope, type Viewing } from "../lib";
import { discussedPipelines, mentionedPipelines, planComparison, versionTokens, type Comparison, type VersionRow } from "./context";
import type { Attach, Conversation, Session, Skill, SkillList } from "./entries";
import { exec } from "./exec";
import { researchSummary, type ResearchInfo, type ResearchItem } from "./ResearchSummary";
import { analysisReady, analyzeTarget, researchTarget, workId, type AnalysisData, type Named } from "./slash";
import type { Turn } from "./turn";

/** What the host attaches to one question at most (assistant.ts MAX_ATTACH). */
const MAX_ATTACH = 8;

/** Pipelines from earlier in a conversation sent again with a follow-up question. */
const MAX_EARLIER_PIPELINES = 2;
const DAY = 24 * 3600_000;

/** One question for the AI. `about` shows as a card above the answer. */
export interface Asked {
  text: string;
  skill?: string;
  attach: Attach[];
  context?: string;
  editor?: { pipeline: string; config: unknown; since?: string };
  item?: { id: number; pipeline: string };
  about?: ResearchInfo;
}

/** Reads what a question or a skill needs, and asks it. `R` is what asking gives. */
export function asking<R>({
  project, page: pageId, viewing, skills, loadSkills, pipelines, onePipeline, go, addTo, waitOn, askAi, setAskAbout,
}: Pick<Conversation, "addTo" | "waitOn"> & {
  project: ProjectScope;
  viewing: Viewing | null;
  skills: SkillList | null;
  loadSkills(): Promise<SkillList>;
  pipelines(): Promise<Named[]>;
  onePipeline(q: string, usage: string): Promise<Named | null>;
  go(page: PageId, params?: Params): void;
  page: PageId;
  askAi(t: Turn<Session>, q: Asked): Promise<R | null>;
  /** Asks again once that pipeline's canvas is open. */
  setAskAbout(a: AskAbout & { until: number }): void;
}) {
  /**
   * A line for the AI saying which project the owner is looking at: some attached figures
   * (engine.summary, work.grid…) cover every project and can't be narrowed. Empty for all projects.
   */
  const projectContext = async () => {
    if (!project.id) return "";
    const ids = (await pipelines().catch(() => [] as Named[])).filter((p) => project.has(p.id)).map((p) => p.id);
    return `The owner is looking at the project "${project.name}" (its pipelines: ${ids.join(", ") || "none yet"}). Where the attached data covers every project, answer for these pipelines only.`;
  };

  /**
   * What the owner is looking at, for the AI: a line naming the page and what it has open, and the
   * read commands that describe it (a pipeline's settings, live state, recent work and AI calls; a
   * work item's details).
   */
  const pageContext = async (): Promise<{ attach: Attach[]; context: string }> => {
    const page = PAGES.find((x) => x.id === pageId)?.label ?? pageId;
    if (viewing?.pipeline) {
      const id = viewing.pipeline;
      const name = (await pipelines().catch(() => [] as Named[])).find((p) => p.id === id)?.name ?? id;
      const picked = viewing.step ? ` with the step "${viewing.step}" selected` : viewing.trigger ? ` with the trigger "${viewing.trigger}" selected` : "";
      return {
        attach: [{ cmd: "pipeline.show", args: { id } }, { cmd: "pipeline.live", args: { id } }, { cmd: "work.list", args: { pipeline: id, limit: 30 } }, { cmd: "runs.list", args: { pipeline: id, limit: 20 } }],
        context: `The owner is looking at the pipeline "${name}" (id ${id}) on its canvas${picked}. Its settings, live state, newest work items and latest AI calls are attached. "This pipeline", "it" and "here" mean this one unless they say otherwise.`,
      };
    }
    if (viewing?.work) {
      return {
        attach: [{ cmd: "work.show", args: { id: viewing.work } }],
        context: `The owner is looking at work item #${viewing.work} on the ${page} page; its details are attached. "This item" and "it" mean this one unless they say otherwise.`,
      };
    }
    return { attach: [], context: `The owner is on the ${page} page.` };
  };

  /** Reads what a skill needs and asks it. */
  const askSkill = async (turn: Turn<Session>, s: Skill, rest: string): Promise<R | null> => {
    waitOn(turn, `Getting what /${s.name} needs`);
    /** Why it isn't asked, in the conversation it was typed in. */
    const no = (text: string) => {
      addTo(turn.session, { kind: "note", text, tone: "bad" });
      return null;
    };
    if (s.name === "ai-analysis") {
      let id = viewing?.pipeline ?? "";
      let name = id;
      if (rest.trim() || !id) {
        const p = await onePipeline(rest.trim(), "/ai-analysis <pipeline>");
        if (!p) return null;
        id = p.id;
        name = p.name;
      }
      const ed = pipelineEditor();
      if (!ed || ed.pipeline !== id || !ed.current()) {
        // Not the open canvas: open it, and run this again once its editor is there.
        if (ed?.dirty()) return no("Another pipeline is open with unsaved changes. Save or discard them first, then run /ai-analysis again.");
        go("pipelines", { id });
        setAskAbout({ pipeline: id, text: "/ai-analysis", until: Date.now() + 30_000 });
        return null;
      }
      if (ed.dirty()) return no("Save or discard your changes first: the analysis is of the saved pipeline.");
      const d = await exec<AnalysisData>("pipeline.analysis-data", { id });
      const ready = analysisReady(d);
      if (!ready.ok) return no(ready.reason);
      return askAi(turn, {
          text: "",
          skill: s.name,
          attach: [{ cmd: "pipeline.analysis-data", args: { id } }, { cmd: "models.prices" }, { cmd: "models.routing" }],
          context: `The owner is looking at the pipeline "${name}" (id ${id}) on its canvas. It is open in the editor; its config there is attached as editor.pipeline. The attached pipeline.analysis-data covers only this version of it.${await projectContext().then((c) => (c ? ` ${c}` : ""))}`,
          editor: { pipeline: id, config: ed.current() },
      });
    }
    const now = Date.now();
    const tz = -new Date().getTimezoneOffset();
    let attach: Attach[] = [];
    let question = rest;
    let context = "";
    let item: { id: number; pipeline: string } | undefined;
    let about: ResearchInfo | undefined;
    if (s.name === "explain") {
      // No id typed: the work item on screen, and all of what was typed is the question.
      const typedId = workId(rest.split(/\s+/)[0] ?? "");
      const id = typedId ?? viewing?.work ?? null;
      if (!id) return no("Which work item? /explain <work id>");
      attach = [{ cmd: "work.show", args: { id } }];
      question = typedId ? rest.split(/\s+/).slice(1).join(" ") : rest;
    } else if (s.name === "research") {
      const t = researchTarget(rest, viewing?.work ?? null);
      if ("error" in t) return no(t.error);
      let w: ResearchItem & { pipeline: string; graphVersionLabel?: string | null };
      try {
        w = (await exec<{ item: typeof w }>("work.research-data", { id: t.id })).item;
      } catch (e) {
        return no((e as Error).message);
      }
      const name = (await pipelines().catch(() => [] as Named[])).find((p) => p.id === w.pipeline)?.name ?? w.pipeline;
      attach = [{ cmd: "work.research-data", args: { id: t.id } }, w.graphVersionLabel ? { cmd: "pipeline.version", args: { id: w.pipeline, version: w.graphVersionLabel } } : { cmd: "pipeline.show", args: { id: w.pipeline } }];
      // The source issue or PR and its comments, when the origin connection can read them (best effort).
      const conn = w.origin?.connector;
      if (conn && w.origin?.ref) {
        const tools = await exec<{ name: string }[]>("connector.tools", { id: conn }).catch(() => null);
        for (const tool of ["get_issue", "list_comments"])
          if (tools?.some((x) => x.name === tool)) attach.push({ cmd: "connector.read", args: { id: conn, tool, input: { ref: w.origin.ref }, pipeline: w.pipeline }, optional: true });
      }
      question = t.words;
      item = { id: t.id, pipeline: w.pipeline };
      about = researchSummary(t.id, w, name, Date.now());
      context = `The owner is researching work item #${t.id} ("${w.title}") in the pipeline "${name}"; it is ${STAGE_LABELS[w.stage] ?? w.stage}.${await projectContext().then((c) => (c ? ` ${c}` : ""))}`;
    } else if (s.name === "analyze") {
      const typed = analyzeTarget(rest);
      // Nothing named: the pipeline or work item on screen, if there is one.
      const t = typed.kind === "overview" && viewing?.pipeline ? ({ kind: "pipeline", name: viewing.pipeline } as const) : typed.kind === "overview" && viewing?.work ? ({ kind: "work", id: viewing.work } as const) : typed;
      question = "";
      if (t.kind === "spend") {
        const range = { from: now - 30 * DAY, to: now, tzOffsetMin: tz, project: project.id ?? undefined };
        attach = [{ cmd: "usage.summary", args: { ...range, by: "pipeline", compare: "previous" } }, { cmd: "usage.summary", args: { ...range, by: "model" } }, { cmd: "usage.summary", args: { ...range, by: "worker" } }, { cmd: "budgets.list" }];
        question = "This is the last 30 days of spend, broken down by pipeline, by model and by step, with the budgets.";
        context = await projectContext();
        if (context) context += " The spend figures are already this project's; the budgets are everyone's.";
      } else if (t.kind === "work") {
        attach = [{ cmd: "work.show", args: { id: t.id } }];
        question = `This is work item #${t.id}.`;
      } else if (t.kind === "pipeline") {
        const p = await onePipeline(t.name, '/analyze [pipeline | work id | "spend"]');
        if (!p) return null;
        attach = [{ cmd: "pipeline.show", args: { id: p.id } }, { cmd: "pipeline.live", args: { id: p.id } }, { cmd: "work.list", args: { pipeline: p.id, limit: 60 } }, { cmd: "runs.list", args: { pipeline: p.id, limit: 40 } }, { cmd: "engine.attention" }];
        question = `This is the pipeline "${p.name}": its settings, time and cost per stage, its newest work items and its latest AI calls.`;
      } else {
        attach = [{ cmd: "work.grid" }, { cmd: "engine.attention" }, { cmd: "usage.summary", args: { from: now - 7 * DAY, to: now, by: "pipeline", tzOffsetMin: tz, project: project.id ?? undefined } }];
        question = "This is everything at a glance: work by pipeline and stage, current problems, and the last 7 days of spend by pipeline.";
        context = await projectContext();
        if (context) context += " The spend figures are already this project's.";
      }
    }
    return askAi(turn, { text: question, skill: s.name, attach, context: context || undefined, item, about });
  };

  const askQuestion = async (t: Turn<Session>, q: string) => {
    waitOn(t, "Reading what's on screen");
    const list = await loadSkills().catch(() => skills);
    if (list && list.providers === 0) return addTo(t.session, { kind: "no-provider" }), null;
    const ids = [...new Set([...q.matchAll(/#(\d{1,9})\b/g)].map((m) => Number(m[1])))].filter((n) => n > 0).slice(0, 2);
    const here = await pageContext();
    // The pipeline open in its editor goes as it is there, unsaved changes included, instead of as saved.
    const ed = pipelineEditor();
    const editor: { pipeline: string; config: unknown; since?: string } | undefined = ed && ed.pipeline === viewing?.pipeline && ed.current() ? { pipeline: ed.pipeline, config: ed.current() } : undefined;
    const shown =new Set(here.attach.filter((a) => a.cmd === "work.show").map((a) => (a.args as { id: number }).id));
    const attach: Attach[] = [...here.attach.filter((a) => !(editor && a.cmd === "pipeline.show")), { cmd: "engine.summary" }, { cmd: "engine.attention" }, ...ids.filter((id) => !shown.has(id)).map((id) => ({ cmd: "work.show", args: { id } }))];
    // Pipelines named in the question, then ones this conversation was about, that aren't on screen
    // go too, whole, so "it" still has its settings from another page. Only ones that still exist.
    const all = await pipelines().catch(() => [] as Named[]);
    const named = mentionedPipelines(q, all);
    const discussed = discussedPipelines(t.session.entries);
    const exists = (id: string) => all.some((p) => p.id === id);
    // Versions named in the question: their differences go along, worked out by the host.
    const tokens = versionTokens(q);
    let comparison: Comparison = { attach: [], context: "" };
    if (tokens.length) {
      const ids = [...new Set([...named, ...(viewing?.pipeline ? [viewing.pipeline] : []), ...discussed])].filter(exists).slice(0, 4);
      const candidates = await Promise.all(
        ids.map(async (id) => {
          const versions = await exec<VersionRow[]>("pipeline.versions", { id }).catch(() => null);
          return versions ? { id, name: all.find((p) => p.id === id)!.name, versions } : null;
        }),
      );
      comparison = planComparison({
        tokens,
        candidates: candidates.filter((c) => c !== null),
        editor: editor ? { pipeline: editor.pipeline, dirty: ed!.dirty() } : undefined,
        room: MAX_ATTACH - attach.length,
      });
      if (editor && comparison.since) editor.since = comparison.since;
    }
    const earlier = [...new Set([...named, ...discussed])]
      .filter((id) => id !== viewing?.pipeline && exists(id))
      .slice(0, Math.max(0, Math.min(MAX_EARLIER_PIPELINES, MAX_ATTACH - attach.length - comparison.attach.length)));
    attach.splice(here.attach.length ? 1 : 0, 0, ...earlier.map((id) => ({ cmd: "pipeline.show", args: { id }, optional: true })));
    // First, so the question's size limit doesn't squeeze them.
    attach.unshift(...comparison.attach);
    const label =(id: string) => `"${all.find((p) => p.id === id)?.name ?? id}" (id ${id})`;
    const earlierLine = earlier.length ? `The settings of ${earlier.map(label).join(" and ")}, ${earlier.every((id) => named.includes(id)) ? "named in the question" : "named in the question or discussed earlier in this conversation"}, are attached as pipeline.show.` : "";
    const editorLine = editor ? "It is open in the editor. What its unsaved changes are, if any, is attached as editor.changes; its config there is attached as editor.pipeline unless editor.changes says it was withheld." : "";
    const context = [here.context, editorLine, comparison.context, earlierLine, await projectContext()].filter(Boolean).join(" ") || undefined;
    return askAi(t, { text: q, attach, context, editor });
  };

  return { askSkill, askQuestion };
}
