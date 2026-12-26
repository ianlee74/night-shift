import { slugId } from "./slug.js";
import type { CartAnswers } from "./sample-cart.js";

/** New pipeline's answers, kept when the wizard is closed before its last button, and making an empty pipeline. */

export interface WizardAnswers {
  at: number;
  page: number;
  start: "assistant" | "example" | "empty" | "copy" | "import" | null;
  project: { id: string; name: string; fresh: boolean };
  brief: string;
  name: string;
  from: string;
  copyName: string;
  yaml: string;
  cart: string[];
  answers: CartAnswers;
  split: Record<string, boolean>;
}

/** Whether there is anything in it somebody would have to do again. */
export function worthKeeping(a: WizardAnswers): boolean {
  if (a.start === "assistant") return !!a.brief.trim();
  if (a.start === "example") return a.cart.length > 0;
  if (a.start === "empty") return !!a.name.trim();
  if (a.start === "copy") return !!a.from;
  return a.start === "import" && !!a.yaml.trim();
}

/** Only while the app is open: it's a safety net for Escape and a trip to Settings, not a saved thing. */
let left: WizardAnswers | null = null;
export const leaveAnswers = (a: WizardAnswers) => {
  if (worthKeeping(a)) left = a;
};
export const leftAnswers = () => left;
export const dropAnswers = () => {
  left = null;
};

/** The id a new pipeline will most likely get. The engine has the last word. */
export function likelyId(name: string, taken: Iterable<string>): string {
  const base = slugId(name);
  const have = new Set(taken);
  let id = base;
  for (let n = 2; have.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Makes an empty, stopped pipeline. The engine picks a free id: saving one under an id worked out here could replace a pipeline that has it. */
export async function createEmpty(call: (cmd: string, args: unknown) => Promise<unknown>, name: string, project: string): Promise<string> {
  const r = (await call("pipeline.create", { name: name.trim() || "New pipeline", project })) as { pipeline: { id: string } };
  return r.pipeline.id;
}

/** One at a time: a second go while the first is still running does nothing (Enter pressed twice, or a click and Enter). */
export function oneAtATime() {
  let running = false;
  return async (fn: () => Promise<unknown>): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await fn();
    } finally {
      running = false;
    }
  };
}
