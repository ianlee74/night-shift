import { z } from "zod";
import type { Store } from "./store.js";

/**
 * Spending limits, all optional and off by default.
 *
 * - **Budgets** (setting `budgets`): a limit per day, week (from Monday) or month, for the whole
 *   app, one project (all its pipelines), one pipeline or one provider instance. Past `warnAt` they show as a warning; at 100% new AI
 *   calls in that scope are held until the period resets or the budget is raised. Agent runs already
 *   going are stopped at once (`AiGateway.checkBudgets`) and resume their session later.
 * - **Per item** (`budget.itemUsd`, or a pipeline's `itemBudgetUsd`): when one work item's cost
 *   reaches it, the item stops and asks you whether to continue, raise it, or stop.
 *
 * Only billed cost counts (vendor-reported or priced from tokens). A subscription's API-equivalent
 * cost counts only when a budget says so. Calls with no known cost are counted and shown, never
 * guessed.
 */

export const Budget = z.object({
  id: z.string().min(1).max(64),
  scope: z.enum(["app", "project", "pipeline", "provider"]),
  /** The project, pipeline or provider id; unused for the app. */
  target: z.string().optional(),
  period: z.enum(["day", "week", "month"]),
  limitUsd: z.number().positive(),
  /** Warn at this share of the limit. */
  warnAt: z.number().min(0.05).max(1).default(0.8),
  /** Count a subscription's API-equivalent cost too (it isn't billed). */
  includeEquivalent: z.boolean().default(false),
  enabled: z.boolean().default(true),
});
export type Budget = z.infer<typeof Budget>;
export const Budgets = z.array(Budget).superRefine((list, ctx) => {
  const ids = new Set<string>();
  list.forEach((b, i) => {
    if (ids.has(b.id)) ctx.addIssue({ code: "custom", path: [i, "id"], message: `duplicate budget id "${b.id}"` });
    ids.add(b.id);
    if (b.scope !== "app" && !b.target) ctx.addIssue({ code: "custom", path: [i, "target"], message: `a ${b.scope} budget needs its ${b.scope}` });
  });
});

export interface BudgetState {
  budget: Budget;
  spent: number;
  /** Calls in the period whose cost isn't known (no price set). */
  unknownCalls: number;
  from: number;
  resetsAt: number;
  state: "ok" | "warn" | "over";
}

/** Start of the period that contains `now`, in local time. Weeks start on Monday. */
export function periodStart(period: Budget["period"], now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (period === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (period === "month") d.setDate(1);
  return d.getTime();
}
export function periodEnd(period: Budget["period"], now: number): number {
  const d = new Date(periodStart(period, now));
  if (period === "day") d.setDate(d.getDate() + 1);
  if (period === "week") d.setDate(d.getDate() + 7);
  if (period === "month") d.setMonth(d.getMonth() + 1);
  return d.getTime();
}

export const fmtUsd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;

export class BudgetBook {
  constructor(
    private readonly store: Store,
    private readonly clock: () => number,
  ) {}

  list(): Budget[] {
    const r = Budgets.safeParse(this.store.setting<unknown>("budgets", []));
    return r.success ? r.data : [];
  }

  set(list: unknown): Budget[] {
    const parsed = Budgets.parse(list);
    this.store.setSetting("budgets", parsed);
    return parsed;
  }

  state(b: Budget, now = this.clock()): BudgetState {
    const from = periodStart(b.period, now);
    const scope =
      b.scope === "pipeline"
        ? { pipeline: b.target }
        : b.scope === "provider"
          ? { provider: b.target }
          : b.scope === "project"
            ? { pipelines: this.store.listConfig("pipeline").filter((p) => p.project === b.target).map((p) => p.id), project: b.target }
            : {};
    const s = this.store.spend({ from, includeEquivalent: b.includeEquivalent, ...scope });
    const share = s.usd / b.limitUsd;
    return { budget: b, spent: s.usd, unknownCalls: s.unknown, from, resetsAt: periodEnd(b.period, now), state: share >= 1 ? "over" : share >= b.warnAt ? "warn" : "ok" };
  }

  states(): BudgetState[] {
    const now = this.clock();
    return this.list()
      .filter((b) => b.enabled)
      .map((b) => this.state(b, now));
  }

  /** Budgets at their limit that hold a call for this pipeline (app, its project's and its own). */
  overFor(pipeline: string | undefined, own?: string): BudgetState[] {
    const now = this.clock();
    // A call with no pipeline may still be made for a project.
    const project = pipeline ? this.store.getConfig("pipeline", pipeline)?.project : own;
    return this.list()
      .filter((b) => b.enabled && (b.scope === "app" || (b.scope === "pipeline" && !!pipeline && b.target === pipeline) || (b.scope === "project" && !!project && b.target === project)))
      .map((b) => this.state(b, now))
      .filter((s) => s.state === "over");
  }

  /** Budgets at their limit for one provider instance. */
  overForProvider(provider: string): BudgetState[] {
    const now = this.clock();
    return this.list()
      .filter((b) => b.enabled && b.scope === "provider" && b.target === provider)
      .map((b) => this.state(b, now))
      .filter((s) => s.state === "over");
  }

  /** The cost ceiling for one item: its own raised ceiling, else the pipeline's, else the app's. */
  itemCeiling(w: { budget_usd: number | null; pipeline: string }): number | null {
    if (w.budget_usd != null) return w.budget_usd;
    const p = this.store.getConfig("pipeline", w.pipeline);
    const v = p?.itemBudgetUsd ?? this.store.setting<number | null>("budget.itemUsd", null);
    return typeof v === "number" && v > 0 ? v : null;
  }

  itemSpent(workId: number): number {
    return this.store.spend({ from: 0, workId, includeEquivalent: this.store.setting("budget.itemIncludesEquivalent", false) }).usd;
  }

  describe(s: BudgetState): string {
    const b = s.budget;
    const who = b.scope === "app" ? "The app's" : `${(b.scope === "pipeline" ? this.store.getConfig("pipeline", b.target!)?.name : b.scope === "project" ? this.store.getConfig("project", b.target!)?.name : this.store.getConfig("provider", b.target!)?.name) ?? b.target}'s`;
    return `${who} ${b.period === "day" ? "daily" : `${b.period}ly`} budget (${fmtUsd(s.spent)} of ${fmtUsd(b.limitUsd)})`;
  }
}
