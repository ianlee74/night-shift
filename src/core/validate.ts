import { BUILT_IN_OUTPUTS, ITEM_FIELDS, flattenSubpipelines, outputsOf, scheduled, type Edge, type PipelineConfig, type Step, type Trigger } from "./graph.js";
import { RuleError, escapedRefs, ruleRefs, singleBraceRefs, stringsIn, templateRefs, valueRefs } from "./rules.js";
import { reposIn } from "../shared/github-search.js";
import { fmtInterval, nextSlot } from "../shared/schedule.js";

/**
 * Checks a pipeline graph. One checker serves the canvas (as you draw), import and Start:
 * errors stop a pipeline from starting; warnings are shown but don't.
 */

export interface Problem {
  level: "error" | "warning";
  /** The step or trigger it's about, when there is one. */
  at?: string;
  message: string;
}

export interface CheckContext {
  /** Connections that exist, with whether their items can be replied to. */
  connectors: Map<string, { type: string; replyable: boolean; /** An Ask me can also ask on its items' source. */ answerable?: boolean; reactable?: boolean; trigger: boolean; /** A code host (GitHub, Azure DevOps). */ codeHost?: boolean; /** Its triggers have the setting for items by people who can't write to the repo. */ trustGate?: boolean; /** Its items can be marked blocked (Mark blocked). */ blockable?: boolean }>;
  /** Whether the repos a trigger's last check searched are public. Left out: unknown. */
  repoVisibility?(pipeline: string, trigger: string): "public" | "private" | "unknown";
  /** Module functions installed, by "module/function", with their step kind and outputs. */
  functions: Map<string, { kind: string; outputs: string[] }>;
  /** The picks in a step's `skills` that no installed plugin has. Left out: skills aren't checked. */
  missingSkills?(picks: string[]): string[];
}

/** GitHub tools a schedule trigger may read that give no text written by other people (they list repos and labels). */
const READS_NO_ITEM_TEXT = new Set(["repos", "account_repos", "repo_info", "list_labels", "list_issue_types"]);

/** Built-in action functions. */
export const BUILT_IN_FUNCTIONS = {
  "reply-to-source": { kind: "action", title: "Reply to source", outputs: ["done"] },
  "react-to-source": { kind: "action", title: "React to source", outputs: ["done"] },
  "git-push": { kind: "action", title: "Push the AI work branch", outputs: ["done"] },
  "open-prs": { kind: "action", title: "Open pull requests", outputs: ["done"] },
  "watch-prs": { kind: "monitor", title: "Watch the pull requests", outputs: [] },
  "close-prs": { kind: "action", title: "Close the pull requests", outputs: ["done"] },
  "mark-blocked": { kind: "action", title: "Mark blocked", outputs: ["blocked", "not blocked"] },
  "project-log": { kind: "action", title: "Write to the project log", outputs: ["done"] },
  "cancel-items-for-ref": { kind: "action", title: "Cancel other items for this reference", outputs: ["done"] },
  "work-status": { kind: "action", title: "Look up Night Shift's work", outputs: ["done"] },
} as const;

/** The levels of a project log entry. */
export const LOG_LEVELS = ["info", "success", "warning", "error"] as const;

/** Edges from a step with one output of its own may leave the output out; this fills it in. */
export function normalize(p: PipelineConfig): PipelineConfig {
  const steps = new Map(p.steps.map((s) => [s.id, s]));
  const edges: Edge[] = p.edges.map((e) => {
    const s = steps.get(e.from);
    if (!s || e.output) return e;
    const own = outputsOf(s).filter((o) => !(BUILT_IN_OUTPUTS as readonly string[]).includes(o));
    return own.length === 1 ? { ...e, output: own[0] } : e;
  });
  // "Turned off" is stored only when on, so graph hashes of existing pipelines stay as they were.
  const clean = (s: Step): Step => {
    if (s.disabled !== false) return s;
    const { disabled: _d, ...rest } = s;
    return rest as Step;
  };
  const out = { ...p, steps: p.steps.some((s) => s.disabled === false) ? p.steps.map(clean) : p.steps, edges };
  // No sub-pipelines is stored as none at all, so hashes of pipelines without them stay as they were.
  if (out.subpipelines && !out.subpipelines.length) delete out.subpipelines;
  // The same for requirements: an older build rejects the key, so an empty list is left out.
  if (out.requirements && !out.requirements.length) delete out.requirements;
  return out;
}

/**
 * Leaves out the workspace of a step that isn't an agent run. Only agents work in one, and the
 * canvas hides its fields in the other mode, so one kept from before would be a setting nobody sees.
 */
export function dropUnusedWorkspaces(p: PipelineConfig): PipelineConfig {
  const unused = (s: Step) => !!s.workspace && !(s.kind === "build" && s.mode === "agent");
  if (!p.steps.some(unused)) return p;
  return {
    ...p,
    steps: p.steps.map((s) => {
      if (!unused(s)) return s;
      const { workspace: _, ...rest } = s;
      return rest;
    }),
  };
}

/** Steps reachable from `start` (included), not going through `stopAt` steps (they're included). */
export function reach(p: PipelineConfig, start: string[], stopAt: (s: Step) => boolean = () => false): Set<string> {
  const steps = new Map(p.steps.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const todo = [...start];
  while (todo.length) {
    const id = todo.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const s = steps.get(id);
    if (s && stopAt(s) && !start.includes(id)) continue;
    for (const e of p.edges) if (e.from === id) todo.push(e.to);
  }
  return seen;
}

/** Every step and trigger that can lead to `id`. */
export function ancestors(p: PipelineConfig, id: string): Set<string> {
  const seen = new Set<string>();
  const todo = [id];
  while (todo.length) {
    const x = todo.pop()!;
    for (const e of p.edges)
      if (e.to === x && !seen.has(e.from)) {
        seen.add(e.from);
        todo.push(e.from);
      }
  }
  return seen;
}

/** The fields a step reads: from its templates and rules. */
export function readsOf(s: Step): { fields: string[]; visits: string[]; bad: string[] } {
  const fields = readsBeforeCall(s);
  const visits = new Set<string>();
  const bad: string[] = [];
  for (const r of s.rules) {
    try {
      const refs = ruleRefs(r.if);
      refs.fields.forEach((f) => fields.add(f));
      refs.visits.forEach((v) => visits.add(v));
    } catch (e) {
      bad.push(`Rule "${r.if}": ${(e as RuleError).message}`);
    }
  }
  return { fields: [...fields], visits: [...visits], bad };
}

/** True when a step reads `me` (the connection's login): in its templates, rules, checklist or git branch. */
export function readsMe(s: Step): boolean {
  if (readsOf(s).fields.includes("me")) return true;
  const texts = [...s.checklist, s.workspace?.type === "git" ? s.workspace.branch : undefined];
  return texts.some((t) => !!t && templateRefs(t).includes("me"));
}

/** Fields a step reads outside its rules, before any tool call it makes. */
function readsBeforeCall(s: Step): Set<string> {
  const fields = new Set<string>(s.reads);
  for (const t of [s.prompt, s.question, s.until]) if (t) templateRefs(t).forEach((f) => fields.add(f));
  valueRefs(s.input).forEach((f) => fields.add(f));
  return fields;
}

const TRIGGER_FIELDS = (t: Trigger) => ({ ...ITEM_FIELDS, ...t.writes, ...Object.fromEntries(Object.keys(t.save).map((k) => [k, "any" as const])) });

/** Fields a step writes, including what it saves from a result. */
export function writesOf(s: Step): string[] {
  const out = new Set<string>([...Object.keys(s.writes), ...Object.keys(s.save)]);
  if (s.kind === "build" && !Object.keys(s.writes).length) out.add("result");
  // fields the engine writes when the step runs
  if (s.kind === "build" && s.mode === "agent") {
    for (const f of ["result", "session", "workspace"]) out.add(f);
    if (s.workspace?.type === "repo") for (const f of ["repo", "scratch"]) out.add(f);
    if (s.workspace?.type === "git") for (const f of ["branch", "base", "repo", "head", "worktree", "changed_repos"]) out.add(f);
  }
  if (s.kind === "ask" && s.questions) out.add("answers");
  if (s.kind === "action" && s.function === "git-push") for (const f of ["branch", "head", "repo", "base", "changed_repos"]) out.add(f);
  if (s.kind === "action" && s.function === "open-prs") for (const f of ["prs", "pr", "pr_url", "pr_count", "pr_list"]) out.add(f);
  if (s.kind === "action" && s.function === "work-status") out.add("work_status");
  return [...out];
}

export function checkPipeline(raw: PipelineConfig, ctx: CheckContext): Problem[] {
  const drawn = normalize(raw);
  // Everything but the sub-pipeline checks looks at the pipeline as it runs: lines into a
  // sub-pipeline go straight to the step(s) it leads to.
  const p = flattenSubpipelines(drawn);
  const out: Problem[] = [];
  const err = (message: string, at?: string) => out.push({ level: "error", message, ...(at ? { at } : {}) });
  const warn = (message: string, at?: string) => out.push({ level: "warning", message, ...(at ? { at } : {}) });

  // ── sub-pipelines ──
  const subs = new Map((drawn.subpipelines ?? []).map((x) => [x.id, x]));
  for (const sp of subs.values()) {
    const into = drawn.edges.filter((e) => e.to === sp.id);
    const outOf = drawn.edges.filter((e) => e.from === sp.id);
    if (into.length && !outOf.length) warn(`Sub-pipeline "${sp.name}" has lines into it but leads to no step, so outputs sent to it act as if unwired (an error or needs you comes to you; any other output ends its branch).`, sp.id);
    for (const e of outOf) {
      if (e.output) err(`Lines from sub-pipeline "${sp.name}" have no output name.`, sp.id);
      if (subs.has(e.to)) err(`Sub-pipeline "${sp.name}" leads to another sub-pipeline; lead it to a step.`, sp.id);
    }
  }
  const onCancel = [...subs.values()].filter((sp) => sp.when === "cancelled");
  if (onCancel.length > 1) err(`Only one sub-pipeline can be the When cancelled path; "${onCancel[1]!.name}" is a second.`, onCancel[1]!.id);
  for (const sp of onCancel) {
    if (drawn.edges.some((e) => e.to === sp.id)) err(`Nothing can lead into "${sp.name}": it runs by itself when an item is cancelled.`, sp.id);
    // An error ends the path (it's on the timeline), so error lines aren't part of it.
    const on = new Set<string>();
    const todo = [sp.id];
    while (todo.length) {
      const id = todo.pop()!;
      for (const e of drawn.edges) {
        if (e.from !== id || e.output === "error" || on.has(e.to)) continue;
        const into = subs.get(e.to);
        if (into) {
          if (id !== sp.id) err(`The When cancelled path "${sp.name}" can't lead into the sub-pipeline "${into.name}"; lead it to an action.`, id);
          continue;
        }
        on.add(e.to);
        todo.push(e.to);
      }
    }
    for (const sid of on) {
      const s = drawn.steps.find((x) => x.id === sid);
      if (s && s.kind !== "action") err(`"${s.name}" can't be on the When cancelled path "${sp.name}": only actions run after a cancel.`, s.id);
    }
  }
  const names = new Map<string, string>();
  for (const sp of subs.values()) {
    const k = sp.name.toLowerCase();
    if (names.has(k)) err(`Two sub-pipelines are called "${sp.name}"; give one another name.`, sp.id);
    names.set(k, sp.id);
  }
  // Steps only an unused sub-pipeline leads to never run, and that's fine: they're waiting for lines.
  const fromTriggers = reach(drawn, drawn.triggers.map((t) => t.id));
  const idle = reach(
    drawn,
    [...subs.values()].filter((sp) => !drawn.edges.some((e) => e.to === sp.id)).map((sp) => sp.id),
  );
  for (const id of fromTriggers) idle.delete(id);

  const ids = new Set<string>();
  for (const x of [...p.triggers, ...p.steps, ...subs.values()]) {
    if (ids.has(x.id)) err(`Two parts are called "${x.id}"; ids must be unique.`, x.id);
    ids.add(x.id);
  }
  const steps = new Map(p.steps.map((s) => [s.id, s]));
  const triggers = new Map(p.triggers.map((t) => [t.id, t]));
  if (!p.triggers.length) warn("This pipeline has no trigger, so nothing comes in.");

  // ── triggers ──
  for (const t of p.triggers) {
    const c = t.connector ? ctx.connectors.get(t.connector) : undefined;
    if (!t.connector && (t.kind === "connector" || (t.kind === "schedule" && t.tool))) err(`Trigger "${t.id}" needs a connection.`, t.id);
    else if (t.connector && !c && t.kind !== "ai") err(`Trigger "${t.id}" uses connection "${t.connector}", which doesn't exist.`, t.id);
    if (t.kind === "connector" && c && !c.trigger) err(`"${t.connector}" can't bring work in on its own; use a schedule trigger with one of its read tools.`, t.id);
    if (t.kind === "ai") {
      if (!t.prompt?.trim()) err(`AI trigger "${t.id}" needs a prompt.`, t.id);
      for (const f of ["title", "body"]) if (f in t.writes) err(`AI trigger "${t.id}" writes "${f}", which every item already has; rename the field.`, t.id);
      if (!t.key) warn(`AI trigger "${t.id}" has no key, so it may make the same thing again. A key such as {{title}} stops that.`, t.id);
      if (t.connector || t.tool || t.items || t.filter) warn(`AI trigger "${t.id}" ignores its connection, read tool, list path and filter; they are for schedules.`, t.id);
      if (t.everySec && t.everySec < 900) warn(`AI trigger "${t.id}" runs every ${fmtInterval(t.everySec)}; each run is a paid AI call.`, t.id);
    }
    if (scheduled(t)) {
      const what = t.kind === "ai" ? "AI trigger" : "Schedule";
      const monthDays = t.monthDays ?? [];
      const months = t.months ?? [];
      if (!t.everySec && !t.at.length) err(`${what} "${t.id}" needs an interval ("everySec") or times ("at").`, t.id);
      if (t.everySec && (t.at.length || t.days.length || monthDays.length || months.length))
        warn(`${what} "${t.id}" runs every ${fmtInterval(t.everySec)}; its times and days are ignored.`, t.id);
      if (!t.everySec && !t.at.length && (monthDays.length || months.length)) warn(`${what} "${t.id}" has days of the month or months but no times ("at"), so they do nothing.`, t.id);
      if (!t.everySec && t.at.length) {
        if (nextSlot(t, Date.now()) === null) err(`${what} "${t.id}" never runs: no month in it has those days.`, t.id);
        else if (!monthDays.includes("last")) {
          const odd = monthDays.filter((d): d is number => typeof d === "number" && d >= 29).sort((a, b) => a - b)[0];
          if (odd !== undefined) warn(`${what} "${t.id}" skips months that have no day ${odd}; add "last" for the end of the month.`, t.id);
        }
      }
      if (t.kind === "schedule" && t.tool && !t.key) warn(`Schedule "${t.id}" has no key, so the same thing can be taken in again on every check.`, t.id);
      if (t.filter)
        try {
          ruleRefs(t.filter);
        } catch (e) {
          err(`${what} "${t.id}" filter: ${(e as Error).message}`, t.id);
        }
    }
    if (!p.edges.some((e) => e.from === t.id)) warn(`Trigger "${t.id}" isn't joined to a step.`, t.id);
    if ("me" in t.writes || "me" in t.save) err(`"${t.id}" writes {{me}}, which is built in: give the field another name.`, t.id);
  }
  for (const s of p.steps) if ("me" in s.writes || "me" in s.save) err(`"${s.name}" writes {{me}}, which is built in: give the field another name.`, s.id);

  // ── edges ──
  p.edges.forEach((e) => {
    const from = steps.get(e.from);
    if (!from && !triggers.has(e.from)) return err(`A line starts at "${e.from}", which doesn't exist.`);
    if (!steps.has(e.to)) return err(triggers.has(e.to) ? `A line ends at trigger "${e.to}"; lines end at steps.` : `A line goes to "${e.to}", which doesn't exist.`, e.from);
    if (from) {
      if (!e.output) err(`A line from "${e.from}" doesn't say which output it's on.`, e.from);
      else if (!outputsOf(from).includes(e.output)) err(`"${from.name}" has no output "${e.output}".`, e.from);
    } else if (e.output) err(`Lines from a trigger have no output name.`, e.from);
  });

  // ── steps ──
  for (const s of p.steps) {
    const need = (ok: unknown, what: string) => !ok && err(`"${s.name}" needs ${what}.`, s.id);
    const fnName = s.function ?? s.code?.module;
    const fn = fnName ? ctx.functions.get(fnName) : undefined;
    if (fn) {
      const missing = fn.outputs.filter((o) => !outputsOf(s).includes(o));
      if (missing.length) err(`"${s.name}" uses "${fnName}", which can choose ${missing.map((o) => `"${o}"`).join(", ")}; add ${missing.length > 1 ? "them" : "it"} to the step's outputs.`, s.id);
      if (fn.kind !== s.kind) err(`"${fnName}" is a ${fn.kind} function; "${s.name}" is a ${s.kind} step.`, s.id);
    }
    if (s.grants.length && s.kind === "decision" && (s.method === "rule" || s.method === "decider")) warn(`"${s.name}" has read grants, but ${s.method === "rule" ? "a rule Decide step" : "an AI Decision Maker"} doesn't use them.`, s.id);
    switch (s.kind) {
      case "decision":
        need(s.method, "a method (ai, decider, rule or code)");
        if (s.method === "ai") (need(s.prompt?.trim(), "a prompt"), need(s.outputs.length, "outputs to choose from"));
        if (s.method === "decider") {
          need(s.outputs.length, "outputs to choose from");
          if (Object.keys(s.writes).length) warn(`"${s.name}" lists fields it writes, but an AI Decision Maker only picks an output.`, s.id);
        }
        if (s.method === "rule") need(s.rules.length, "at least one rule");
        if (s.method === "code") {
          need(s.code?.module || s.code?.script, "a module function or a script");
          need(s.outputs.length, "its outputs");
          if (s.code?.module && !ctx.functions.has(s.code.module)) err(`"${s.name}" uses "${s.code.module}", which isn't installed.`, s.id);
        }
        if (s.method === "rule" && !s.else) warn(`"${s.name}" has no "else" output, so an item no rule fits takes its error output.`, s.id);
        break;
      case "build":
        if (s.tools && s.mode !== "agent") warn(`"${s.name}" lists tools, but only AI Work agents use them.`, s.id);
        if (s.skills?.length && s.mode !== "agent") warn(`"${s.name}" lists skills, but only AI Work agents use them.`, s.id);
        if (s.skills?.length && s.mode === "agent" && ctx.missingSkills) {
          const missing = ctx.missingSkills(s.skills);
          if (missing.length) err(`"${s.name}" uses skills that aren't installed (Settings → Plugins): ${missing.join(", ")}.`, s.id);
        }
        need(s.mode, "a mode (text or agent)");
        need(s.prompt?.trim(), "a prompt");
        if (s.mode === "agent" && !s.workspace) warn(`"${s.name}" has no workspace; it works in an empty folder of its own.`, s.id);
        if ((s.workspace?.type === "git" || s.workspace?.type === "repo") && !ctx.connectors.has(s.workspace.connector)) err(`"${s.name}" uses connection "${s.workspace.connector}", which doesn't exist.`, s.id);
        break;
      case "action":
        if (s.function) {
          if (!(s.function in BUILT_IN_FUNCTIONS) && !ctx.functions.has(s.function)) err(`"${s.name}" uses "${s.function}", which isn't installed.`, s.id);
          if (s.function === "reply-to-source") need(typeof s.input === "string" || (s.input && typeof (s.input as { text?: unknown }).text === "string"), "the text to reply with");
          if (s.function === "open-prs") need(typeof (s.input as { title?: unknown } | undefined)?.title === "string" && (s.input as { title: string }).title.trim(), "the pull requests' title");
          if (s.function === "close-prs") need(typeof (s.input as { branch?: unknown } | undefined)?.branch === "string" && (s.input as { branch: string }).branch.trim(), "the branch the pull requests are from");
          if (s.function === "project-log") {
            const inp = s.input as { text?: unknown; title?: unknown; level?: unknown } | undefined;
            need(typeof inp?.text === "string" && inp.text.trim(), "the text to write");
            if (inp?.level !== undefined && !(LOG_LEVELS as readonly unknown[]).includes(inp.level)) err(`"${s.name}" has the level "${String(inp.level)}"; use ${LOG_LEVELS.join(", ")}.`, s.id);
          }
          if (s.function === "react-to-source") need(typeof (s.input as { emoji?: unknown } | undefined)?.emoji === "string" && (s.input as { emoji: string }).emoji.trim(), "the emoji to react with");
        } else {
          need(s.connector, "a connection");
          need(s.tool, "the tool to call");
        }
        break;
      case "monitor":
        if (s.function === "watch-prs") {
          const named = typeof (s.input as { branch?: unknown } | undefined)?.branch === "string" && (s.input as { branch: string }).branch.trim();
          if (!named && !p.steps.some((x) => x.function === "open-prs")) err(`"${s.name}" needs the branch the pull requests are from, or an Open pull requests step before it.`, s.id);
        } else {
          need(s.connector, "a connection");
          need(s.tool, "a read tool to check with");
        }
        need(s.rules.length, "rules that pick its outputs");
        break;
      case "ask":
        need(s.question?.trim(), "a question");
        need(s.outputs.length, "choices");
        if (s.session && steps.get(s.session)?.kind !== "build") err(`"${s.name}" chats with "${s.session}", which isn't an AI Work step.`, s.id);
        if (s.goOn && !s.questions) err(`"${s.name}" goes on by "${s.goOn}" once every question is answered, but takes no questions (set "Questions from field").`, s.id);
        if (s.goOn && !s.outputs.includes(s.goOn)) err(`"${s.name}" goes on by "${s.goOn}", which isn't one of its outputs.`, s.id);
        if (s.questions) {
          const writers = p.steps.filter((x) => s.questions! in x.writes);
          if (!writers.length) warn(`"${s.name}" asks the questions in "${s.questions}", but no step writes that field.`, s.id);
          for (const x of writers) if (x.writes[s.questions] !== "questions") warn(`"${x.name}" writes "${s.questions}" as ${typeof x.writes[s.questions] === "string" ? x.writes[s.questions] : "an enum"}, but "${s.name}" reads it as questions; give it the type questions.`, x.id);
        }
        break;
      case "wait":
        need(s.waitSec || s.until, "how long to wait (seconds) or until when");
        break;
      case "join":
        if (p.edges.filter((e) => e.to === s.id).length < 2) warn(`"${s.name}" joins fewer than two lines.`, s.id);
        break;
    }
    if (s.disabled && (s.kind === "ask" || s.kind === "join")) warn(`"${s.name}" is an Ask me (or a Join); turning it off has no effect.`, s.id);
    for (const g of s.grants) if (!ctx.connectors.has(g.connector)) err(`"${s.name}" may read "${g.connector}", which doesn't exist.`, s.id);
    if (s.connector && !ctx.connectors.has(s.connector)) err(`"${s.name}" uses connection "${s.connector}", which doesn't exist.`, s.id);
    const r = readsOf(s);
    r.bad.forEach((m) => err(`"${s.name}": ${m}`, s.id));
    for (const v of r.visits) if (!steps.has(v)) warn(`"${s.name}" counts visits to "${v}", which isn't a step.`, s.id);
    if (!p.edges.some((e) => e.to === s.id) && !idle.has(s.id)) warn(`Nothing leads to "${s.name}".`, s.id);
  }

  // ── fields read that nothing upstream writes ──
  for (const s of p.steps) {
    const up = ancestors(p, s.id);
    const known = new Set<string>(Object.keys(ITEM_FIELDS));
    const offWriters = new Map<string, string>();
    for (const a of up) {
      const t = triggers.get(a);
      if (t) Object.keys(TRIGGER_FIELDS(t)).forEach((f) => known.add(f));
      const st = steps.get(a);
      if (!st) continue;
      if (st.disabled && st.kind !== "ask" && st.kind !== "join") writesOf(st).forEach((f) => offWriters.set(f, st.name));
      else writesOf(st).forEach((f) => known.add(f));
    }
    // A tool call's rules also see the call's result and what the step saves from it.
    const own = s.kind === "monitor" || (s.kind === "action" && !s.function) ? new Set(["result", ...Object.keys(s.save)]) : null;
    const beforeCall = own ? readsBeforeCall(s) : null;
    for (const f of readsOf(s).fields) {
      if (known.has(f)) continue;
      if (own?.has(f) && !beforeCall!.has(f)) continue;
      const d = offWriters.get(f);
      warn(d ? `"${s.name}" reads {{${f}}}, which only "${d}" writes, and "${d}" is turned off.` : `"${s.name}" reads {{${f}}}, which nothing before it writes.`, s.id);
    }
    // The old single-brace form is plain text now: a field written that way is almost surely a slip.
    const texts = [s.prompt, s.question, s.until, ...s.checklist, ...stringsIn(s.input), s.workspace?.type === "git" ? s.workspace.branch : undefined];
    const single = new Set(texts.flatMap((t) => (t ? singleBraceRefs(t) : [])).filter((f) => known.has(f) || offWriters.has(f)));
    for (const f of single) warn(`"${s.name}" has {${f}}, which is plain text. Write {{${f}}} to fill in the field.`, s.id);
    const escaped = new Set(texts.flatMap((t) => (t ? escapedRefs(t) : [])).filter((f) => known.has(f) || offWriters.has(f)));
    for (const f of escaped) warn(`"${s.name}" has \\{{${f}}}, which is plain text: \\{{ writes a literal {{. To put a backslash before the field, write \\\\{{${f}}}.`, s.id);
  }

  // ── no parallel writes: branches that can run at once may not write the same field ──
  for (const s of p.steps) {
    for (const o of outputsOf(s)) {
      const outs = p.edges.filter((e) => e.from === s.id && e.output === o).map((e) => e.to);
      if (outs.length < 2) continue;
      const sets = outs.map((t) => reach(p, [t], (x) => x.kind === "join"));
      const writer = new Map<string, number>();
      sets.forEach((set, i) => {
        for (const id of set) {
          const st = steps.get(id);
          if (!st || st.kind === "join") continue;
          for (const f of writesOf(st)) {
            const prev = writer.get(f);
            if (prev !== undefined && prev !== i) err(`After "${s.name}" (${o}) splits, two branches write {{${f}}}. Branches must write different fields.`, st.id);
            else writer.set(f, i);
          }
        }
      });
    }
  }

  // ── reply to source only where every trigger that reaches it can be replied to ──
  for (const s of p.steps) {
    if (s.function !== "reply-to-source") continue;
    for (const a of ancestors(p, s.id)) {
      const t = triggers.get(a);
      if (!t) continue;
      const c = t.connector ? ctx.connectors.get(t.connector) : undefined;
      if (scheduled(t) || (c && !c.replyable)) err(`"${s.name}" replies to the source, but items from "${t.id}" can't be replied to.`, s.id);
    }
  }

  // ── an Ask me that also asks on the source: only where every trigger that reaches it takes answers there ──
  for (const s of p.steps) {
    if (s.kind !== "ask" || !s.onSource) continue;
    for (const a of ancestors(p, s.id)) {
      const t = triggers.get(a);
      if (!t) continue;
      const c = t.connector ? ctx.connectors.get(t.connector) : undefined;
      if (scheduled(t) || (c && !c.answerable)) err(`"${s.name}" also asks on the source, but items from "${t.id}" can't be answered there (only GitHub issues and pull requests can).`, s.id);
    }
  }

  // ── mark blocked works on items a GitHub or Azure DevOps trigger took ──
  for (const s of p.steps) {
    if (s.function !== "mark-blocked") continue;
    const ok = p.triggers.some((t) => t.kind === "connector" && t.connector && ctx.connectors.get(t.connector)?.blockable);
    if (!ok) warn(`"${s.name}" marks an item as blocked, but no trigger takes items from a GitHub or Azure DevOps connection.`, s.id);
  }

  // ── react to source only where every trigger that reaches it can take a reaction ──
  for (const s of p.steps) {
    if (s.function !== "react-to-source") continue;
    for (const a of ancestors(p, s.id)) {
      const t = triggers.get(a);
      if (!t) continue;
      const c = t.connector ? ctx.connectors.get(t.connector) : undefined;
      if (scheduled(t) || (c && !c.reactable)) err(`"${s.name}" reacts to the source, but items from "${t.id}" can't take an emoji reaction.`, s.id);
    }
  }

  // ── text from people who can't write to a public repo, reaching an agent that edits files or a write with no Ask me between ──
  for (const t of p.triggers) {
    const c = t.connector ? ctx.connectors.get(t.connector) : undefined;
    if (!c) continue;
    const mayTakeStrangers =
      (t.kind === "connector" && !!c.trustGate && t.untrusted === "take") || (t.kind === "schedule" && !!t.tool && !!c.codeHost && !READS_NO_ITEM_TEXT.has(t.tool));
    if (!mayTakeStrangers) continue;
    if ((ctx.repoVisibility?.(p.id, t.id) ?? "unknown") === "private") continue;
    const repos = t.kind === "schedule" ? [String((t.input as { repo?: unknown } | undefined)?.repo ?? "")].filter(Boolean) : reposIn(String((t.query as { search?: unknown } | undefined)?.search ?? ""));
    const where = repos.length ? repos.join(", ") : "the repo";
    // An Ask me right after the trigger already stops it (reach never stops at a step it starts from).
    const start = p.edges.filter((e) => e.from === t.id && steps.get(e.to)?.kind !== "ask").map((e) => e.to);
    for (const id of reach(p, start, (s) => s.kind === "ask")) {
      const s = steps.get(id);
      if (!s) continue;
      const what = s.kind === "build" && s.mode === "agent" && s.workspace?.type === "git" ? "this agent, which edits files," : s.kind === "action" && s.function !== "project-log" && s.function !== "work-status" ? "this action, which writes," : null;
      if (what) warn(`Items from "${t.name ?? t.id}" can come from people who can't write to ${where}, and reach ${what} without an Ask me. Add an Ask me before it, or set the trigger to Skip them or Ask me first.`, s.id);
    }
  }

  // ── loops ──
  // A loop nothing in it can end: no Ask me (you end it) and no step that counts visits.
  const open = p.steps.filter((s) => s.kind !== "ask" && !readsOf(s).visits.length);
  const openIds = new Set(open.map((s) => s.id));
  const loop = { ...p, edges: p.edges.filter((e) => openIds.has(e.from) && openIds.has(e.to)) };
  const after = (id: string) => reach(loop, loop.edges.filter((e) => e.from === id).map((e) => e.to));
  const told = new Set<string>();
  for (const s of open) {
    if (told.has(s.id) || s.disabled || !(s.kind === "build" || (s.kind === "decision" && s.method !== "rule" && s.method !== "code"))) continue;
    const round = after(s.id);
    if (!round.has(s.id)) continue;
    for (const id of round) if (after(id).has(s.id)) told.add(id);
    warn(`"${s.name}" is in a loop that nothing limits, so an item could go round it, and pay for AI, without end. Add a rule Decide step that leaves the loop, such as visits('${s.id}') >= 5.`, s.id);
  }
  const joins = p.steps.filter((s) => s.kind === "join");
  for (const [i, a] of joins.entries()) for (const b of joins.slice(i + 1)) if (reach(p, [a.id]).has(b.id) && reach(p, [b.id]).has(a.id)) warn(`"${a.name}" and "${b.name}" are Joins that lead to each other, so each can end up waiting for the other. Then you are asked how to go on.`, a.id);

  // ── reachability ──
  const live = reach(p, p.triggers.flatMap((t) => p.edges.filter((e) => e.from === t.id).map((e) => e.to)));
  for (const s of p.steps) if (!live.has(s.id) && !idle.has(s.id) && p.edges.some((e) => e.to === s.id)) warn(`No trigger reaches "${s.name}".`, s.id);

  return out;
}

export const errorsOf = (ps: Problem[]) => ps.filter((x) => x.level === "error");
