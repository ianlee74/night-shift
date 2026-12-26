/** Text boxes that stand for something else (a list of numbers, choices split by commas): reading and writing them. */

export interface Read<T> {
  value: T;
  /** What was left out, and why. */
  problem?: string;
}

/** Retry delays: whole seconds, split by commas (or spaces). Empty: no retries. */
export function readDelays(text: string): Read<number[]> {
  const parts = text.split(/[,\s]+/).filter(Boolean);
  const ok = (x: string) => /^\d+$/.test(x) && Number.isSafeInteger(Number(x));
  const bad = parts.filter((x) => !ok(x));
  return { value: parts.filter(ok).map(Number), ...(bad.length ? { problem: `Left out, not a whole number of seconds: ${bad.join(", ")}.` } : {}) };
}
export const writeDelays = (v: number[]) => v.join(", ");

/** Choices split by commas, each once. */
export const readChoices = (text: string): Read<string[]> => ({ value: [...new Set(text.split(",").map((x) => x.trim()).filter(Boolean))] });
export const writeChoices = (v: string[]) => v.join(", ");

/** The text to show: what was typed while it still says `value`, else `value` written out (it was changed from outside: undo, another box). */
export function shownText<T>(typed: string | null, value: T, read: (t: string) => Read<T>, write: (v: T) => string): string {
  return typed !== null && JSON.stringify(read(typed).value) === JSON.stringify(value) ? typed : write(value);
}
