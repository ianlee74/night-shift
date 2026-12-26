import { ERROR, NEEDS_YOU, outputsOf, subsOf, type Edge, type Pipeline, type Step } from "./types.js";

/**
 * What names a box or an output elsewhere in a pipeline, and renaming that keeps it all in step.
 * Lines, an Ask me step's chat step and rules (`visits('id')`, `source == 'id'`) name boxes by id; a
 * rule left on an old id is quietly never true, so a loop limit would never stop its loop.
 */

export const BOX_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Why a box can't get this id, or null when it can. */
export function idProblem(p: Pipeline, from: string, to: string): string | null {
  if (to === from) return null;
  if (!to) return "Every box needs an id.";
  if (!BOX_ID.test(to)) return "Use small letters, digits and dashes, starting with a letter or digit (at most 63).";
  const taken = p.steps.find((s) => s.id === to) ?? p.triggers.find((t) => t.id === to) ?? subsOf(p).find((x) => x.id === to);
  return taken ? `"${to}" is already the id of ${taken.name || "another box"}.` : null;
}

/** A rule cut into texts in quotes, words, spaces and single marks; joined again it is the same rule. */
const TOKENS = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[A-Za-z_][A-Za-z0-9_]*|\s+|[\s\S]/g;

/**
 * A rule with the box ids in it replaced: a step's in `visits('id')`, a trigger's where it is compared
 * with `source` (`==`, `!=`, `in [...]`). Any other text that happens to equal an id is left alone.
 */
export function renameInRule(rule: string, ids: { visits?: ReadonlyMap<string, string>; source?: ReadonlyMap<string, string> }): string {
  const all = rule.match(TOKENS) ?? [];
  const at = all.map((_, i) => i).filter((i) => !/^\s+$/.test(all[i]!));
  const word = (n: number) => all[at[n] ?? -1];
  /** `source` itself, not a field inside something (`a.source`, `source.x`). */
  const isSource = (n: number) => word(n) === "source" && word(n - 1) !== "." && word(n + 1) !== "." && word(n + 1) !== "[";
  const compares = (n: number) => word(n + 1) === "=" && (word(n) === "=" || word(n) === "!");
  const inSourceList = (n: number) => {
    let k = n - 1;
    while (k >= 0 && (word(k) === "," || /^['"]/.test(word(k)!))) k--;
    if (word(k) !== "[" || word(k - 1) !== "in") return false;
    return isSource(word(k - 2) === "not" ? k - 3 : k - 2);
  };
  at.forEach((i, n) => {
    const t = all[i]!;
    if (!/^['"]/.test(t) || t.length < 2) return;
    const id = t.slice(1, -1);
    const to =
      word(n - 1) === "(" && word(n - 2) === "visits"
        ? ids.visits?.get(id)
        : (compares(n - 2) && isSource(n - 3)) || (compares(n + 1) && isSource(n + 3)) || inSourceList(n)
          ? ids.source?.get(id)
          : undefined;
    if (to !== undefined) all[i] = `${t[0]}${to}${t[0]}`;
  });
  return all.join("");
}

/** The pipeline with a step's or trigger's id changed everywhere it is named. A taken or unusable id changes nothing. */
export function renameBox(p: Pipeline, from: string, to: string): Pipeline {
  if (to === from || idProblem(p, from, to)) return p;
  const map = new Map([[from, to]]);
  const trigger = p.triggers.some((t) => t.id === from);
  // A step that writes its own field called `source` means something else by it.
  const ownSource = p.steps.some((s) => s.writes && "source" in s.writes);
  const ids = trigger ? (ownSource ? {} : { source: map }) : { visits: map };
  return {
    ...p,
    triggers: p.triggers.map((t) => ({ ...t, id: t.id === from ? to : t.id, ...(t.filter ? { filter: renameInRule(t.filter, ids) } : {}) })),
    steps: p.steps.map((s) => ({
      ...s,
      id: s.id === from ? to : s.id,
      ...(s.session === from ? { session: to } : {}),
      ...(s.rules ? { rules: s.rules.map((r) => ({ ...r, if: renameInRule(r.if ?? "", ids) })) } : {}),
    })),
    edges: p.edges.map((e) => ({ ...e, from: e.from === from ? to : e.from, to: e.to === from ? to : e.to })),
  };
}

/**
 * A step whose output was renamed (one name gone, one new) takes its lines and its "go on" choice
 * along. `before` is the step as it was when the box being typed in got the focus, with `edges` from
 * then: worked out from there at each key, a name that is another output's, or empty, on the way to
 * the new one moves nothing for good.
 */
export function carryOutput(before: Step, after: Step, edges: Edge[]): { step: Step; edges: Edge[] } {
  const own = (s: Step) => outputsOf(s).filter((o) => o !== ERROR && o !== NEEDS_YOU);
  const was = own(before);
  const now = own(after);
  const gone = was.filter((o) => !now.includes(o));
  const come = now.filter((o) => !was.includes(o));
  if (gone.length !== 1 || come.length !== 1) return { step: after.goOn === before.goOn ? after : { ...after, goOn: before.goOn }, edges };
  const [from, to] = [gone[0]!, come[0]!];
  return {
    step: before.goOn === from ? { ...after, goOn: to } : after,
    edges: edges.map((e) => (e.from === before.id && e.output === from ? { ...e, output: to } : e)),
  };
}
