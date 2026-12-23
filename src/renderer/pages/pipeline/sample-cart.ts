import type { SampleInfo, SampleInput } from "../../../shared/samples.js";
import type { Workspace } from "../../../shared/workspace.js";

/**
 * New pipeline → Set up: the questions of every sample in the cart, each asked once. Two samples'
 * questions are the same question when they are the same kind with the same wording (and, for a
 * connection, the same types; for a repo, channel or checkout, the same question they refer to), so
 * one answer fills both. A question with a default isn't asked: the sample's default is used, and
 * can be changed on the pipeline before it starts.
 */

/** Whether a question is asked in Set up: everything without a default. */
export const asked = (i: SampleInput) => i.default === undefined;

/** Whether a question must be answered before going on. */
export const needsAnswer = (i: SampleInput) => !i.optional && i.default === undefined;

/** The key two samples' questions share when they are the same question. */
export function questionKey(s: Pick<SampleInfo, "inputs">, i: SampleInput, seen: string[] = []): string {
  const ref = i.kind === "channel" || i.kind === "repo" ? i.connection : i.kind === "checkout" ? i.repo : undefined;
  const of = ref && !seen.includes(ref) ? s.inputs.find((x) => x.id === ref) : undefined;
  const types = i.kind === "connection" ? (i.codeHost ? "codeHost" : [...(i.types ?? [])].sort().join(",")) : "";
  return [i.kind, i.label.trim().toLowerCase(), types, of ? `(${questionKey(s, of, [...seen, i.id])})` : ""].join("|");
}

/** One page of Set up: the questions it asks first, and the samples that use only questions asked by then. */
export interface SetupPage {
  /** Sample ids, in cart order: the one that brought the page's questions, then those with nothing new to ask. */
  samples: string[];
  /** The question keys first asked on this page. */
  keys: string[];
}

/**
 * Lays the cart out as pages: a sample with questions not asked yet starts a page with them; a sample
 * with nothing new joins the page where the last of its questions was asked (or the first page).
 */
export function planPages(cart: Pick<SampleInfo, "id" | "inputs">[]): SetupPage[] {
  const pages: SetupPage[] = [];
  const pageOf = new Map<string, number>();
  for (const s of cart) {
    const keys = [...new Set(s.inputs.filter(asked).map((i) => questionKey(s, i)))];
    const fresh = keys.filter((k) => !pageOf.has(k));
    if (fresh.length || !pages.length) {
      pages.push({ samples: [s.id], keys: fresh });
      for (const k of fresh) pageOf.set(k, pages.length - 1);
    } else {
      const at = Math.max(...keys.map((k) => pageOf.get(k) ?? 0), 0);
      pages[at]!.samples.push(s.id);
    }
  }
  return pages;
}

/** Which samples in the cart ask each question. */
export function usersOf(cart: Pick<SampleInfo, "id" | "inputs">[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const s of cart)
    for (const i of s.inputs.filter(asked)) {
      const users = (out[questionKey(s, i)] ??= []);
      if (!users.includes(s.id)) users.push(s.id);
    }
  return out;
}

/** The answers Set up has: one per question, and any a sample was given on its own. */
export interface CartAnswers {
  shared: Record<string, string>;
  /** By sample id, then input id. */
  own: Record<string, Record<string, string>>;
  /** The values Set up filled in itself, by slot. One only counts while the answer still equals it. */
  filled?: Record<string, string>;
  /** The slots the user edited (or cleared). */
  edited?: Record<string, true>;
  /** The project the answers were last filled in for ("" for a new one). */
  project?: string;
}

/** A sample's answers, by its input ids: its own, else the shared one, else its default. */
export function answersFor(s: Pick<SampleInfo, "id" | "inputs">, a: CartAnswers): Record<string, string> {
  return Object.fromEntries(s.inputs.map((i) => [i.id, a.own[s.id]?.[i.id] ?? (asked(i) ? a.shared[questionKey(s, i)] : undefined) ?? i.default ?? ""]));
}

/** Whether a sample's required questions are all answered. */
export const allAnswered = (s: Pick<SampleInfo, "id" | "inputs">, a: CartAnswers) => {
  const got = answersFor(s, a);
  return s.inputs.every((i) => !needsAnswer(i) || !!got[i.id]?.trim());
};

// ── who gave each answer, and what Set up fills in itself ──

type Asker = Pick<SampleInfo, "id" | "inputs">;

/** One stored answer: shared (by question key), or a sample's own (by sample and input id). */
type Slot = { key: string } | { sample: string; input: string };

/** A slot's name in `filled` and `edited`. */
const slotId = (at: Slot) => ("key" in at ? `shared:${at.key}` : `own:${JSON.stringify([at.sample, at.input])}`);

/** Where a sample's answer to a question is stored: its own when it has one, else the shared one. */
const slotOf = (s: Asker, i: SampleInput, a: CartAnswers): Slot => (a.own[s.id]?.[i.id] !== undefined ? { sample: s.id, input: i.id } : { key: questionKey(s, i) });

const valueAt = (a: CartAnswers, at: Slot) => ("key" in at ? a.shared[at.key] : a.own[at.sample]?.[at.input]) ?? "";

const store = (a: CartAnswers, at: Slot, value: string): CartAnswers =>
  "key" in at ? { ...a, shared: { ...a.shared, [at.key]: value } } : { ...a, own: { ...a.own, [at.sample]: { ...a.own[at.sample], [at.input]: value } } };

const without = <T>(r: Record<string, T> | undefined, id: string): Record<string, T> => Object.fromEntries(Object.entries(r ?? {}).filter(([k]) => k !== id));

/** Stores the user's edit: from now on the answer is theirs, also when it is empty. */
const edit = (a: CartAnswers, at: Slot, value: string): CartAnswers => {
  const id = slotId(at);
  return { ...store(a, at, value), filled: without(a.filled, id), edited: { ...a.edited, [id]: true } };
};

/** The user's answer to a question, for every sample that asks it. */
export const setShared = (a: CartAnswers, key: string, value: string) => edit(a, { key }, value);

/** The user's answer for one sample alone. */
export const setOwn = (a: CartAnswers, sample: string, input: string, value: string) => edit(a, { sample, input }, value);

/** "Answer differently for one of them": each sample starts from the shared answers, and from who gave them. */
export function splitAnswers(a: CartAnswers, samples: Asker[], keys: string[]): CartAnswers {
  let out = a;
  for (const s of samples)
    for (const i of s.inputs) {
      const key = questionKey(s, i);
      if (!asked(i) || !keys.includes(key) || a.own[s.id]?.[i.id] !== undefined) continue;
      const from = slotId({ key });
      const to: Slot = { sample: s.id, input: i.id };
      out = store(out, to, valueAt(a, { key }));
      const filled = a.filled?.[from];
      if (filled !== undefined) out = { ...out, filled: { ...out.filled, [slotId(to)]: filled } };
      if (a.edited?.[from]) out = { ...out, edited: { ...out.edited, [slotId(to)]: true } };
    }
  return out;
}

/** "Use the same answers for all of them": the samples' own answers to these questions go, and the shared ones count again. */
export function joinAnswers(a: CartAnswers, samples: Asker[], keys: string[]): CartAnswers {
  let out = a;
  for (const s of samples)
    for (const i of s.inputs) {
      if (!asked(i) || !keys.includes(questionKey(s, i)) || out.own[s.id]?.[i.id] === undefined) continue;
      const id = slotId({ sample: s.id, input: i.id });
      out = { ...out, own: { ...out.own, [s.id]: without(out.own[s.id], i.id) }, filled: without(out.filled, id), edited: without(out.edited, id) };
    }
  return out;
}

/** What `autofill` goes by. */
export interface AutofillContext {
  /** The chosen project's id ("" for a new one). */
  project: string;
  /** Its boundary, once loaded. Never another project's. */
  workspace?: Workspace;
  /** The ids of the connections that fit a connection question. */
  connections(i: SampleInput): string[];
  /** A repo's checkout, from what is known outside the project. */
  checkout(repo: string): string | undefined;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** `edited` without the answers the user cleared: another project may have something to offer for those. */
function reopened(a: CartAnswers): Record<string, true> {
  const cleared = new Set([
    ...Object.keys(a.shared)
      .filter((key) => !a.shared[key])
      .map((key) => slotId({ key })),
    ...Object.entries(a.own).flatMap(([sample, own]) =>
      Object.keys(own)
        .filter((input) => !own[input])
        .map((input) => slotId({ sample, input })),
    ),
  ]);
  return Object.fromEntries(Object.entries(a.edited ?? {}).filter(([id]) => !cleared.has(id)));
}

/** Puts what the rules give ("" for nothing) in a slot, unless its answer is the user's. */
function fillIn(a: CartAnswers, at: Slot, value: string): CartAnswers {
  const id = slotId(at);
  const now = valueAt(a, at);
  const users = now ? a.filled?.[id] !== now : !!a.edited?.[id];
  if (users || now === value) return a;
  return { ...store(a, at, value), filled: value ? { ...a.filled, [id]: value } : without(a.filled, id) };
}

/**
 * Fills in the cart's connections, then repos, then checkouts from the project, and works out again
 * what it filled in before. An answer the user gave, or cleared, is left alone. Gives back the same
 * object when nothing changes, so an effect that runs it settles.
 */
export function autofill(cart: Asker[], a: CartAnswers, ctx: AutofillContext): CartAnswers {
  const entries = ctx.workspace?.repos ?? [];
  /** The project's repos, each once per connection. */
  const repos = entries.filter((r, n) => entries.findIndex((x) => x.connector === r.connector && same(x.repo, r.repo)) === n);

  /** What the project gives for a question, going by the sample's answers so far. */
  const valueFor = (s: Asker, i: SampleInput, got: Record<string, string>): string | undefined => {
    if (i.kind === "connection") {
      const fits = ctx.connections(i);
      if (fits.length === 1) return fits[0];
      const only = repos.length === 1 ? repos[0]!.connector : undefined;
      return only && fits.includes(only) && s.inputs.some((x) => x.kind === "repo" && asked(x) && x.connection === i.id) ? only : undefined;
    }
    if (i.kind === "repo") {
      const of = s.inputs.find((x) => x.id === i.connection);
      if (!of || !ctx.connections(of).includes(got[of.id]!)) return undefined;
      // A second repo on the same connection is "the other one": the user says which.
      const first = s.inputs.find((x) => x.kind === "repo" && asked(x) && x.connection === i.connection)!;
      if (questionKey(s, first) !== questionKey(s, i)) return undefined;
      const on = repos.filter((r) => r.connector === got[of.id]);
      return on.length === 1 ? on[0]!.repo : undefined;
    }
    const of = s.inputs.find((x) => x.id === i.repo);
    const repo = of && got[of.id]?.trim();
    if (!repo) return undefined;
    const mine = entries.filter((r) => r.path && same(r.repo, repo));
    return (mine.find((r) => r.connector === got[of.connection ?? ""]) ?? mine[0])?.path ?? ctx.checkout(repo);
  };

  let out = a;
  if (a.project !== ctx.project) out = { ...a, project: ctx.project, ...(a.project === undefined ? {} : { edited: reopened(a) }) };
  for (const kind of ["connection", "repo", "checkout"]) {
    // A shared answer is filled in only when every sample that uses it would get the same.
    const slots = new Map<string, { at: Slot; values: Set<string> }>();
    for (const s of cart) {
      const got = answersFor(s, out);
      for (const i of s.inputs.filter((x) => x.kind === kind && asked(x))) {
        const at = slotOf(s, i, out);
        const slot = slots.get(slotId(at)) ?? { at, values: new Set<string>() };
        slot.values.add(valueFor(s, i, got) ?? "");
        slots.set(slotId(at), slot);
      }
    }
    for (const { at, values } of slots.values()) out = fillIn(out, at, values.size === 1 ? [...values][0]! : "");
  }
  return out;
}
