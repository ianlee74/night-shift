import type { Step, StepKind } from "./graph.js";
import { BUILT_IN_FUNCTIONS } from "./validate.js";

/**
 * How each kind of step behaves when things go wrong. The engine reads this table, so it can't
 * drift from what happens, and a new step kind or built-in function doesn't compile until it has a
 * row. The rules behind it, and the same tables in words, are in docs/STEP-STANDARD.md
 * (test/step-standard.test.ts keeps the two in step).
 */
export interface StepContract {
  /** Whether it can change something outside Night Shift's own records. */
  writes: boolean;
  /** Night Shift stopped while it ran. `rerun`: it runs again by itself. `ask`: it may have done something, so you're asked. */
  restart: "rerun" | "ask";
  /** Another branch into its Join failed while it ran. `abort`: it's stopped now. `finish`: its write is let finish and recorded, and it goes no further. */
  stopped: "abort" | "finish";
  /** What ends a run that hangs. `engine`: Night Shift's own limit. `provider`: the AI account's time limit. `none`: it holds nothing while it waits. */
  limit: "engine" | "provider" | "none";
}

export const STEP_CONTRACT = {
  decision: { writes: false, restart: "rerun", stopped: "abort", limit: "engine" },
  build: { writes: true, restart: "ask", stopped: "abort", limit: "provider" },
  action: { writes: true, restart: "ask", stopped: "finish", limit: "engine" },
  monitor: { writes: false, restart: "rerun", stopped: "abort", limit: "engine" },
  ask: { writes: false, restart: "rerun", stopped: "abort", limit: "none" },
  join: { writes: false, restart: "rerun", stopped: "abort", limit: "none" },
  wait: { writes: false, restart: "rerun", stopped: "abort", limit: "none" },
} as const satisfies Record<StepKind, StepContract>;

/** Built-in functions: whether running one again after it got part-way is harmless. */
export const FUNCTION_CONTRACT = {
  "reply-to-source": { repeatable: false },
  "react-to-source": { repeatable: true },
  "git-push": { repeatable: true },
  "open-prs": { repeatable: true },
  "watch-prs": { repeatable: true },
  "close-prs": { repeatable: true },
  "mark-blocked": { repeatable: true },
  "project-log": { repeatable: false },
  "cancel-items-for-ref": { repeatable: true },
} as const satisfies Record<keyof typeof BUILT_IN_FUNCTIONS, { repeatable: boolean }>;

/** The longest a step with the engine's limit may run. Well past any connection's own limits: it only catches a hang. */
export const STEP_LIMIT_MS = 2 * 3_600_000;

export function contractOf(s: Pick<Step, "kind" | "function">): StepContract {
  const c: StepContract = STEP_CONTRACT[s.kind];
  // A module's monitor function runs its own code, which may do more than read.
  if (s.kind === "monitor" && s.function && !(s.function in BUILT_IN_FUNCTIONS)) return { ...c, writes: true, restart: "ask" };
  return c;
}

/** Whether the step may be run again after a run whose end nobody saw. */
export function repeatable(s: Pick<Step, "kind" | "function">): boolean {
  if (s.function && s.function in FUNCTION_CONTRACT) return FUNCTION_CONTRACT[s.function as keyof typeof FUNCTION_CONTRACT].repeatable;
  return !contractOf(s).writes;
}
