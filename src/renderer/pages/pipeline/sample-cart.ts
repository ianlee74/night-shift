import type { SampleInfo, SampleInput } from "../../../shared/samples.js";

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
