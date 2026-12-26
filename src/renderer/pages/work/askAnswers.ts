/** What's been picked for an Ask me's questions: pure helpers, so they can be tested. */

export interface AskQ {
  question: string;
  options: string[];
  multiple?: boolean;
}

/** Per question: the options picked, and the text typed under Other…. */
export interface Picks {
  sel: string[][];
  other: string[];
}

export const emptyPicks = (n: number): Picks => ({ sel: Array.from({ length: n }, () => []), other: Array.from({ length: n }, () => "") });

/** A click on an option: a single-pick question switches to it (and drops its Other text); a multiple one toggles it. */
export function pick(state: Picks, qi: number, option: string, multiple?: boolean): Picks {
  const cur = state.sel[qi] ?? [];
  const next = multiple ? (cur.includes(option) ? cur.filter((o) => o !== option) : [...cur, option]) : cur[0] === option ? [] : [option];
  return {
    sel: state.sel.map((s, i) => (i === qi ? next : s)),
    other: state.other.map((o, i) => (i === qi && !multiple ? "" : o)),
  };
}

/** Text typed under Other…: for a single-pick question it replaces the picked option. */
export function setOther(state: Picks, qi: number, text: string, multiple?: boolean): Picks {
  return {
    sel: state.sel.map((s, i) => (i === qi && !multiple && text.trim() ? [] : s)),
    other: state.other.map((o, i) => (i === qi ? text : o)),
  };
}

export const COUNTDOWN_SEC = 5;
/** A second of the countdown gone. While its card can't be seen it goes back to the start, so nothing is answered behind your back. */
export const countDown = (left: number, inFront: boolean): number => (inFront ? Math.max(0, left - 1) : COUNTDOWN_SEC);

/** One entry per question: the options picked, or the Other text. */
export function toAnswers(state: Picks): string[][] {
  return state.sel.map((s, i) => {
    const o = (state.other[i] ?? "").trim();
    return o ? [...s, o] : [...s];
  });
}

export function answered(state: Picks, qi: number): boolean {
  return (state.sel[qi]?.length ?? 0) > 0 || !!state.other[qi]?.trim();
}

export function allAnswered(questions: AskQ[], state: Picks): boolean {
  return questions.length > 0 && questions.every((_, i) => answered(state, i));
}
