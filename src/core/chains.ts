import type { FailoverEntry } from "./config.js";

/**
 * Job chains: each task kind ("job") has one ordered list of provider/model steps. The first step
 * that's available is used; a later step stands in while an earlier one is held (usage limit,
 * budget, sign-in), within its own daily cap. This replaces the per-provider failover lists, which
 * `migrateChains` folds into the chains.
 */

/** One step of a job's chain. No model: the provider's own default. `newest:<prefix>` follows releases. */
export interface ChainStep {
  provider: string;
  model?: string;
  /** Only while today's spend on it, standing in for an earlier held step, is under this (dollars). */
  maxDailyUsd?: number;
  /** A session moved here goes back to the earlier step's provider once it's free (default on). */
  switchBack?: boolean;
}

interface OldProvider {
  id: string;
  isDefault: boolean;
  config: unknown;
  failover: FailoverEntry[];
}

/** Which call a job makes: what a provider's old default-model settings applied to. */
function callOf(task: string): "run" | "image" | "ask" {
  return task === "build" ? "run" : task === "image" ? "image" : "ask";
}

const same = (a: ChainStep[], b: ChainStep[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Turns the old settings into job chains:
 * - each provider's failover entries go into every chain that uses it, right after its step (only
 *   the jobs an entry was limited to; failover of a failover follows on), with the entry's model,
 *   daily cap and switch-back;
 * - with `fillModels`, a step that names no model gets the model the provider's own settings
 *   picked for that kind of call (Default model, Model for questions, Default image model), since
 *   those settings are no longer shown;
 * - the "default" chain is written out (from the default provider when there was none), and a job
 *   that inherited it gets its own chain only when the result differs from it.
 * A job turned off (an empty list) stays off.
 */
export function migrateChains(o: { routing: Record<string, ChainStep[]>; providers: OldProvider[]; tasks: readonly string[]; fillModels: boolean }): { routing: Record<string, ChainStep[]>; changed: boolean } {
  const byId = new Map(o.providers.map((p) => [p.id, p]));
  const dp = o.providers.find((p) => p.isDefault) ?? (o.providers.length === 1 ? o.providers[0] : undefined);
  const base = (task: string): ChainStep[] => o.routing[task] ?? o.routing.default ?? (dp ? [{ provider: dp.id }] : []);

  const expand = (chain: ChainStep[], task: string): ChainStep[] => {
    const out: ChainStep[] = [];
    const has = (s: ChainStep) => out.some((x) => x.provider === s.provider && (x.model ?? "") === (s.model ?? ""));
    const follow = (from: string, visited: Set<string>) => {
      if (visited.has(from)) return;
      visited.add(from);
      for (const f of byId.get(from)?.failover ?? []) {
        if (f.tasks.length && (task === "default" || !f.tasks.includes(task))) continue;
        if (visited.has(f.to)) continue;
        const step: ChainStep = { provider: f.to, ...(f.model ? { model: f.model } : {}), ...(f.maxDailyUsd !== undefined ? { maxDailyUsd: f.maxDailyUsd } : {}), ...(f.switchBack === false ? { switchBack: false } : {}) };
        if (!has(step)) out.push(step);
        follow(f.to, visited);
      }
    };
    for (const s of chain) {
      if (!has(s)) out.push(s);
      follow(s.provider, new Set());
    }
    return out;
  };

  const fill = (s: ChainStep, task: string): ChainStep => {
    if (!o.fillModels || s.model) return s;
    const c = (byId.get(s.provider)?.config ?? {}) as Record<string, unknown>;
    const call = callOf(task);
    const pick = call === "run" ? c.model : call === "image" ? c.imageModel : (c.askModel ?? c.model);
    return typeof pick === "string" && pick ? { ...s, model: pick } : s;
  };

  const routing: Record<string, ChainStep[]> = { ...o.routing };
  const defSteps = expand(base("default"), "default");
  const def = defSteps.map((s) => fill(s, "default"));
  if (def.length) routing.default = def;
  for (const t of o.tasks) {
    if (t === "default") continue;
    const own = o.routing[t];
    if (own && !own.length) continue; // turned off
    const steps = expand(base(t), t);
    const r = steps.map((s) => fill(s, t));
    if (own) {
      if (r.length) routing[t] = r;
      continue;
    }
    // A job that used the default chain gets its own only when its failover differs, or when the
    // provider's settings picked a different model for its kind of call (not merely none, as an
    // image job with no Default image model: it keeps using Most work's).
    const filledOwn = r.every((s, i) => !!s.model === !!def[i]?.model);
    if (!same(steps, defSteps) || (!same(r, def) && filledOwn)) routing[t] = r;
  }
  const key = (r: Record<string, ChainStep[]>) => JSON.stringify(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)));
  return { routing, changed: key(routing) !== key(o.routing) };
}

/** The account (provider) a session moved to and the step's switch-back setting, from a chain. */
export function switchBackOf(chain: ChainStep[], provider: string): boolean {
  return chain.find((s) => s.provider === provider)?.switchBack ?? true;
}
