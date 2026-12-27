import { groupLabel, type FieldOffer } from "../../template.js";
import type { Pipeline, Step } from "./types.js";

export { groupLabel, type FieldOffer };

/** Mirror of core ITEM_FIELDS (graph.ts) with a short hint each. */
export const CORE_FIELDS: Record<string, string> = {
  title: "the item's title",
  body: "the item's text",
  url: "a link to the item",
  ref: "the item's id where it came from, e.g. owner/repo#12",
  id: "the item's number in Night Shift",
  source: "the trigger's id",
  connector: "the connection the item came from",
  pipeline: "this pipeline's id",
  data: "what the source gave (see data.*)",
  feedback: "your note when you answered an Ask me",
  error: "why a step failed",
  error_step: "the name of the step that failed",
  error_branches: "what became of the other branches into its Join",
  me: "the login the connection is signed in as",
};
const ALWAYS = ["title", "body", "url", "ref", "id", "source", "connector", "pipeline", "me"];

/** Same walk as core/validate.ts `ancestors`: everything that can lead to `id`. */
export function ancestorsOf(p: Pipeline, id: string): Set<string> {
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

/** Same rule as core/validate.ts `writesOf`. */
export function writesOfStep(s: Step): string[] {
  const writes = Object.keys(s.writes ?? {});
  const out = new Set<string>([...writes, ...Object.keys(s.save ?? {})]);
  if (s.kind === "build" && !writes.length) out.add("result");
  if (s.kind === "build" && s.mode === "agent") {
    for (const f of ["result", "session", "workspace"]) out.add(f);
    if (s.workspace?.type === "repo") for (const f of ["repo", "scratch"]) out.add(f);
    if (s.workspace?.type === "git") for (const f of ["branch", "base", "repo", "head", "worktree", "changed_repos"]) out.add(f);
  }
  if (s.kind === "action" && s.function === "git-push") for (const f of ["branch", "head", "repo", "base", "changed_repos"]) out.add(f);
  if (s.kind === "action" && s.function === "open-prs") for (const f of ["prs", "pr", "pr_url", "pr_count", "pr_list"]) out.add(f);
  if (s.kind === "action" && s.function === "work-status") out.add("work_status");
  if (s.kind === "ask" && s.questions) out.add("answers");
  return [...out];
}

/** The item fields that can exist when `at` runs: core, its triggers' data, and what steps before it write. */
export function fieldsBefore(
  p: Pipeline,
  at: string,
  itemData: (connectorType: string) => Record<string, string> | null,
  connectorType: (id: string) => string | undefined,
): { offered: FieldOffer[]; known: Set<string> } {
  const up = ancestorsOf(p, at);
  const byName = new Map<string, FieldOffer>();
  const add = (name: string, hint: string, group: FieldOffer["group"]) => {
    if (!byName.has(name)) byName.set(name, { name, hint, group });
  };
  for (const n of ALWAYS) add(n, CORE_FIELDS[n]!, "item");

  const trigger: FieldOffer[] = [];
  const addT = (name: string, hint: string) => {
    if (!byName.has(name)) {
      const o: FieldOffer = { name, hint, group: "trigger" };
      byName.set(name, o);
      trigger.push(o);
    }
  };
  for (const t of p.triggers) {
    if (!up.has(t.id)) continue;
    const label = t.name || t.id;
    if (t.kind === "connector") {
      const ty = t.connector ? connectorType(t.connector) : undefined;
      const data = (ty && itemData(ty)) || {};
      addT("data", "what the source gave (see data.*)");
      for (const k of Object.keys(data)) addT(`data.${k}`, data[k]!);
    } else if (t.kind === "ai") addT("data", "the AI's answer row it was made from");
    else if (t.tool) addT("data", "the result it was made from");
    for (const k of Object.keys(t.save ?? {})) addT(k, `saved by ${label}`);
    for (const k of Object.keys(t.writes ?? {})) addT(k, `written by ${label}`);
  }

  const written: FieldOffer[] = [];
  const addS = (name: string, hint: string) => {
    if (!byName.has(name)) {
      const o: FieldOffer = { name, hint, group: "step" };
      byName.set(name, o);
      written.push(o);
    }
  };
  for (const s of p.steps) {
    if (!up.has(s.id)) continue;
    for (const f of writesOfStep(s)) addS(f, f === "answers" && s.kind === "ask" ? `your answers on ${s.name}` : `written by ${s.name}`);
    if (s.kind === "ask") addS("feedback", `your note on ${s.name}`);
  }
  const ids = new Set([...up, at]);
  if (p.edges.some((e) => e.output === "error" && ids.has(e.to) && (up.has(e.from) || e.from === at))) for (const f of ["error", "error_step", "error_branches"]) addS(f, CORE_FIELDS[f]!);

  const byNameSort = (a: FieldOffer, b: FieldOffer) => a.name.localeCompare(b.name);
  const item = ALWAYS.map((n) => byName.get(n)!);
  const offered = [...item.sort(byNameSort), ...trigger.sort(byNameSort), ...written.sort(byNameSort)];
  const known = new Set<string>(Object.keys(CORE_FIELDS));
  for (const o of offered) known.add(o.name.split(".")[0]!);
  return { offered, known };
}
