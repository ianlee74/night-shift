import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";
import { eventsOf } from "../providers/claude-code.js";
import { CONFIG_KINDS, type ConfigKind } from "../core/config.js";
import type { Engine } from "../core/engine.js";
import { RETENTION_KEY, retentionDays, transcriptDisk } from "../core/retention.js";
import { VERIFY_PROMPT, verifyOf, type WorkRow } from "../core/store.js";
import { secretName } from "../core/gateway.js";
import { TEMPLATES, type TemplateConfigs } from "../core/templates.js";
import { TASK_KINDS } from "../core/ai.js";
import type { Capability, Price } from "../sdk/index.js";
import { slackManifest } from "../connectors/slack.js";
import { planNightShift1Import } from "./import-nightshift1.js";
import { flowGraph } from "./flow.js";
import { DEFAULT_EXPECTED } from "../shared/ui.js";
import { expectedSec, runsList, stageStats, STATS_DAYS, usageSummary, workGrid, type RunsFilter, type UsageArgs } from "./reports.js";
import { CommandFailure, type CommandTable } from "./commands.js";

/**
 * The engine's commands: work, needs you, pipelines, workers, connectors, providers, secrets and
 * modules. Names accept an id or a unique prefix of one.
 */

export interface EngineCommandDeps {
  engine: Engine;
  home: string;
  modulesDir: string;
  /** Reloads folder modules after a trust change. */
  reloadModules(): Promise<void>;
}

const bad = (m: string) => new CommandFailure("bad_args", m);

function num(v: unknown, what = "id"): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/^#/, "")) : NaN;
  if (!Number.isInteger(n) || n <= 0) throw bad(`A ${what} number is needed.`);
  return n;
}

export function engineCommands(d: EngineCommandDeps): CommandTable {
  const e = d.engine;
  const s = e.store;

  /** What the verify card shows: why it's checked, the checklist, and what can be opened. */
  const verifyCard = (w: WorkRow) => {
    const v = verifyOf(w);
    if (!v?.required && w.stage !== "verifying") return null;
    const builder = w.builder ? s.getConfig("worker", w.builder) : undefined;
    let dir: string | null = null;
    try {
      dir = e.workDir(w.id);
    } catch {
      /* gone */
    }
    return {
      reason: v?.reason ?? "",
      checklist: v?.checklist ?? [],
      preview: builder?.verify?.preview ? [builder.verify.preview.command, ...builder.verify.preview.args].join(" ") : null,
      previewRunning: e.previewRunning(w.id),
      dir,
      session: e.buildSession(w.id)?.session ?? null,
      held: e.isHeld(w.id),
      chatting: e.isChatting(w.id),
    };
  };

  /** Resolves an id or a unique prefix to a config id. */
  const resolve = (kind: ConfigKind, name: unknown): string => {
    if (typeof name !== "string" || !name) throw bad(`Which ${kind}?`);
    const all = s.listConfig(kind).map((c) => c.id);
    if (all.includes(name)) return name;
    const hits = all.filter((id) => id.startsWith(name));
    if (hits.length === 1) return hits[0]!;
    throw bad(hits.length ? `"${name}" matches ${hits.join(", ")}; be more specific.` : `No ${kind} "${name}".`);
  };

  /**
   * Checks a config against its zod schema and its module's own config schema. `planned` names
   * connectors and workers about to be made with it, which grants and pipelines may refer to.
   */
  const validate = (kind: ConfigKind, raw: unknown, planned?: { connectors: Set<string>; workers: Map<string, string>; types?: Map<string, string> }) => {
    const parsed = CONFIG_KINDS[kind].safeParse(raw);
    if (!parsed.success) throw bad(parsed.error.issues.map((i) => `${i.path.join(".") || kind}: ${i.message}`).join("; "));
    const v = parsed.data as any;
    const r = e.registry;
    const check = (schema: ((zz: typeof z) => z.ZodType) | undefined, config: unknown, what: string) => {
      if (!schema) return;
      const c = schema(z).safeParse(config);
      if (!c.success) throw bad(`${what} config: ${c.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    };
    if (kind === "connector") {
      const t = r.connectors.get(v.type);
      if (!t) throw bad(`Connector type "${v.type}" isn't installed.`);
      check(t.configSchema, v.config, t.title);
    } else if (kind === "worker") {
      const m = r.workers.get(v.module);
      if (!m) throw bad(`Worker module "${v.module}" isn't installed.`);
      if (v.project && !s.getConfig("project", v.project)) throw bad(`Project "${v.project}" doesn't exist.`);
      if (m.role !== v.role) throw bad(`"${v.module}" is a ${m.role} module, not ${v.role}.`);
      check(m.configSchema, v.config, m.title);
      for (const key of Object.keys(v.promptFiles ?? {}))
        if (!(m.prompts ?? []).includes(key)) throw bad(`${m.title} has no prompt "${key}"${m.prompts?.length ? ` (it has ${m.prompts.join(", ")})` : ""}.`);
      for (const g of v.grants) if (!s.getConfig("connector", g.connector) && !planned?.connectors.has(g.connector)) throw bad(`Grant names connector "${g.connector}", which doesn't exist.`);
    } else if (kind === "provider") {
      const m = r.providers.get(v.type);
      if (!m) throw bad(`Provider type "${v.type}" isn't installed.`);
      check(m.configSchema, v.config, m.title);
      for (const f of v.failover) if (!s.getConfig("provider", f.to)) throw bad(`Failover names provider "${f.to}", which doesn't exist.`);
    } else if (kind === "pipeline") {
      if (v.project && !s.getConfig("project", v.project)) throw bad(`Project "${v.project}" doesn't exist.`);
      const role = s.getConfig("worker", v.triage)?.role ?? planned?.workers.get(v.triage);
      if (role !== "triage") throw bad(`Triage worker "${v.triage}" doesn't exist or isn't a triage worker.`);
      for (const ik of v.intake) if (!s.getConfig("connector", ik.connector) && !planned?.connectors.has(ik.connector)) throw bad(`Intake connector "${ik.connector}" doesn't exist.`);
      // What it uses of a connector is checked against that connector type's own shape.
      for (const [cid, use] of Object.entries(v.uses as Record<string, unknown>)) {
        const type = s.getConfig("connector", cid)?.type ?? planned?.types?.get(cid);
        if (!type) throw bad(`"uses" names connector "${cid}", which doesn't exist.`);
        const t = r.connectors.get(type);
        if (!t?.pipelineSchema) throw bad(`A ${t?.title ?? type} connector has nothing for a pipeline to choose.`);
        const parsed = t.pipelineSchema(z).safeParse(use);
        if (!parsed.success) throw bad(`${cid}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
      }
    }
    return v;
  };

  /**
   * Makes a set of configs (a template's, an import's) with automation off: all of them or, when
   * one is taken or fails its check, none. `dryRun` checks them and writes nothing.
   */
  const applyConfigs = (made: TemplateConfigs, taken: string, dryRun = false) => {
    const exist = [
      ...made.connectors.filter((c) => s.getConfig("connector", c.id!)).map((c) => `connector ${c.id}`),
      ...made.workers.filter((c) => s.getConfig("worker", c.id!)).map((c) => `worker ${c.id}`),
      ...made.pipelines.filter((c) => s.getConfig("pipeline", c.id!)).map((c) => `pipeline ${c.id}`),
    ];
    if (exist.length) throw bad(`Already exists: ${exist.join(", ")}. ${taken}`);
    const known = (project: unknown) => (typeof project === "string" && s.getConfig("project", project) ? project : undefined);
    const planned = { connectors: new Set(made.connectors.map((c) => c.id!)), workers: new Map(made.workers.map((w) => [w.id!, w.role!])), types: new Map(made.connectors.map((c) => [c.id!, c.type!])) };
    const out = {
      connectors: made.connectors.map((c) => validate("connector", c, planned)),
      // A project named in a file from another machine may not exist here: such configs arrive with none.
      workers: made.workers.map((w) => validate("worker", { ...w, project: known(w.project), automation: false }, planned)),
      pipelines: made.pipelines.map((p) => validate("pipeline", { ...p, project: known(p.project), automation: false }, planned)),
    };
    if (dryRun) return out;
    // One transaction: nothing is half-made.
    s.tx(() => {
      for (const v of out.connectors) s.putConfig("connector", v);
      for (const v of out.workers) s.putConfig("worker", v);
      for (const v of out.pipelines) s.putConfig("pipeline", v);
    });
    return out;
  };

  const configCommands = (kind: ConfigKind): CommandTable => ({
    [`${kind}.list`]: { access: "read", summary: `Lists ${kind}s.`, run: () => s.listConfig(kind) },
    [`${kind}.show`]: { access: "read", summary: `Shows one ${kind}.`, run: (a: { id: string }) => s.getConfig(kind, resolve(kind, a.id)) },
    [`${kind}.put`]: {
      access: "write",
      summary: `Adds or replaces a ${kind} (the whole config).`,
      run: async (a: { config: unknown }) => {
        const v = validate(kind, a.config);
        s.putConfig(kind, v);
        if (kind === "connector") await e.gateway.reset(v.id);
        if (kind === "provider") e.ai.reset(v.id);
        if (kind === "pipeline") await e.gateway.resetPipeline(v.id);
        return v;
      },
    },
    [`${kind}.remove`]: {
      access: "write",
      summary: `Removes a ${kind}.`,
      run: async (a: { id: string }) => {
        const id = resolve(kind, a.id);
        if (kind === "connector") await e.gateway.reset(id);
        if (kind === "pipeline") await e.gateway.resetPipeline(id);
        if (kind === "provider") e.ai.reset(id);
        if (kind === "project") {
          // Its pipelines and workers stay, with no project; its budgets and notice filters go.
          s.tx(() => {
            for (const p of s.listConfig("pipeline")) if (p.project === id) s.putConfig("pipeline", { ...p, project: undefined });
            for (const w of s.listConfig("worker")) if (w.project === id) s.putConfig("worker", { ...w, project: undefined });
          });
          e.ai.budgets.set(e.ai.budgets.list().filter((b) => !(b.scope === "project" && b.target === id)));
          s.setSetting("notifications", e.notificationRules().map((r) => ({ ...r, projects: r.projects.filter((x) => x !== id) })));
          e.setProjectPaused(id, false);
        }
        return { removed: s.deleteConfig(kind, id) };
      },
    },
  });

  /** Each installed module's config as JSON Schema (for the settings forms), its secrets' names and presets. */
  const schemaOf = (f: ((zz: typeof z) => z.ZodType) | undefined) => {
    if (!f) return null;
    try {
      return z.toJSONSchema(f(z), { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  const moduleTypes = () => {
    const r = e.registry;
    return [
      ...[...r.connectors.values()].map((m) => ({ kind: "connector" as const, name: m.type, title: m.title, description: m.description, secrets: m.secrets ?? [], secretHelp: m.secretHelp ?? {}, schema: schemaOf(m.configSchema), querySchema: schemaOf(m.intakeQuery), pipelineSchema: schemaOf(m.pipelineSchema) })),
      ...[...r.workers.values()].map((m) => ({ kind: "worker" as const, name: m.name, title: m.title, description: m.description, role: m.role, prompts: m.prompts ?? [], secrets: m.secrets ?? [], secretHelp: m.secretHelp ?? {}, schema: schemaOf(m.configSchema) })),
      ...[...r.providers.values()].map((m) => ({ kind: "provider" as const, name: m.type, title: m.title, description: m.description, secrets: m.secrets ?? [], secretHelp: m.secretHelp ?? {}, schema: schemaOf(m.configSchema) })),
    ];
  };

  const secretScope = (scope: unknown) => {
    if (scope !== "connector" && scope !== "worker" && scope !== "provider") throw bad("Scope is connector, worker or provider.");
    return scope;
  };

  return {
    ...configCommands("pipeline"),
    ...configCommands("worker"),
    ...configCommands("connector"),
    ...configCommands("provider"),
    ...configCommands("project"),

    // ── providers ──
    "provider.status": {
      access: "read",
      summary: "Checks each AI provider's sign-in now, and shows usage-limit pauses.",
      run: async (a: { name?: string }) => e.ai.checkStatus(true, a.name ? resolve("provider", a.name) : undefined),
    },
    "provider.test": {
      access: "write",
      summary: "Checks a provider's sign-in, then asks it one tiny question (uses a little of your quota).",
      run: async (a: { name: string }) => {
        const id = resolve("provider", a.name);
        const st = (await e.ai.checkStatus(true, id))[id];
        if (!st?.ok) return { status: st, answer: null };
        const answer = await e.ai.ask(id, { prompt: 'Reply with {"ok": true}.', schema: (zz) => zz.object({ ok: zz.boolean() }) }, { task: "test" });
        return { status: st, answer };
      },
    },
    // ── models ──
    "models.list": {
      access: "read",
      summary: "Each provider's models from its vendor (cached a day), with capabilities and prices.",
      run: async (a: { provider?: string; refresh?: boolean }) => {
        const out: Record<string, unknown> = {};
        for (const p of s.listConfig("provider")) {
          if (a.provider && p.id !== resolve("provider", a.provider)) continue;
          try {
            out[p.id] = { name: p.name, type: p.type, models: await e.ai.models(p.id, !!a.refresh) };
          } catch (err) {
            out[p.id] = { name: p.name, type: p.type, error: (err as Error).message, models: [] };
          }
        }
        return out;
      },
    },
    "models.routing": {
      access: "read",
      summary: "The app-wide ranked model choices for each task kind.",
      run: () => ({ tasks: [...TASK_KINDS], routing: e.ai.routing() }),
    },
    "models.set-routing": {
      access: "write",
      summary: 'Sets the ranked choices for a task kind, e.g. {"task":"decide","choices":[{"provider":"typesafe","model":"jev-latest"}]}. Empty clears it; {"off":true} turns the task off.',
      run: (a: { task: string; choices?: { provider: string; model?: string }[]; off?: boolean }) => {
        if (!a.task) throw bad("Give a task kind.");
        const choices = a.off ? [] : (a.choices ?? []).map((c) => ({ provider: resolve("provider", c.provider), ...(c.model ? { model: c.model } : {}) }));
        e.ai.setRouting(a.task, choices, !!a.off);
        return { task: a.task, choices, off: !!a.off };
      },
    },
    "models.tag": {
      access: "write",
      summary: "Sets a model's capabilities (replacing what its provider reports); null clears it.",
      run: (a: { provider: string; model: string; capabilities: Capability[] | null }) => {
        e.ai.setTags(resolve("provider", a.provider), a.model, a.capabilities ?? null);
        return { ok: true };
      },
    },
    "models.price": {
      access: "write",
      summary: "Sets a model's price: dollars per million input/output/cacheRead/cacheWrite tokens, and per image. null clears it.",
      run: (a: { provider: string; model: string; price: Price | null }) => {
        e.ai.setPrice(resolve("provider", a.provider), a.model, a.price ?? null);
        return { ok: true };
      },
    },
    "models.decide": {
      access: "write",
      summary: "Asks the decision maker to pick one choice (a test of the decide task's models).",
      run: (a: { question: string; choices: string[] | Record<string, string>; context?: string }) => e.ai.decide({}, a, { task: "decide" }),
    },

    "budgets.list": {
      access: "read",
      summary: "Budgets with this period's spend, and the per-item cost ceiling.",
      run: () => ({
        budgets: e.ai.budgets.list().map((b) => {
          const st = e.ai.budgets.state(b);
          return { ...b, spent: st.spent, unknownCalls: st.unknownCalls, resetsAt: st.resetsAt, state: b.enabled ? st.state : "off", text: e.ai.budgets.describe(st) };
        }),
        item: { usd: s.setting<number | null>("budget.itemUsd", null), includeEquivalent: s.setting("budget.itemIncludesEquivalent", false) },
      }),
    },
    "retention.get": {
      access: "read",
      summary: "How long transcripts of finished work are kept, and the disk they use.",
      run: () => ({ transcriptDays: retentionDays(s), disk: transcriptDisk(e.home) }),
    },
    "retention.set": {
      access: "write",
      summary: "Days to keep transcripts of finished work (0 keeps them forever). Usage and timing records are always kept.",
      run: (a: { transcriptDays: number }) => {
        const d = Number(a.transcriptDays);
        if (!Number.isInteger(d) || d < 0 || d > 36500) throw bad("Days must be a whole number, 0 or more (0 keeps them forever).");
        s.setSetting(RETENTION_KEY, d);
        return { transcriptDays: d, pruned: e.pruneTranscripts() };
      },
    },
    "budgets.set": {
      access: "write",
      summary: "Replaces the budgets ({id, scope: app|project|pipeline|provider, target?, period: day|week|month, limitUsd, warnAt?, includeEquivalent?, enabled?}) and/or sets the per-item ceiling (itemUsd, null for none).",
      run: (a: { budgets?: unknown; itemUsd?: unknown; itemIncludesEquivalent?: unknown }) => {
        if (a.budgets !== undefined) {
          try {
            e.ai.budgets.set(a.budgets);
          } catch (err) {
            throw bad((err as Error).message);
          }
        }
        if (a.itemUsd !== undefined) {
          const v = a.itemUsd === null || a.itemUsd === "" ? null : Number(a.itemUsd);
          if (v !== null && !(Number.isFinite(v) && v > 0)) throw bad("itemUsd must be a positive number of dollars, or null");
          s.setSetting("budget.itemUsd", v);
        }
        if (a.itemIncludesEquivalent !== undefined) s.setSetting("budget.itemIncludesEquivalent", !!a.itemIncludesEquivalent);
        e.tick();
        return { ok: true };
      },
    },
    "limits.list": {
      access: "read",
      summary: "What holds AI work right now: usage-limit pauses, sign-in problems and budgets.",
      run: () => {
        const rows: { kind: string; name: string; state: string; detail: string; until?: number }[] = [];
        for (const p of s.listConfig("provider")) {
          const b = e.ai.blocked(p.id);
          const fo = e.ai.failoverTargets(p.id);
          const detail = (b?.message ?? "available") + (fo.length ? `; fails over to ${fo.join(", then ")}` : "");
          rows.push({ kind: "provider", name: p.name, state: b ? (b.code === "usage_limit" ? "paused" : b.code === "budget" ? "over budget" : "signed out") : "ok", detail, ...(b ? { until: b.until } : {}) });
        }
        for (const st of e.ai.budgets.states())
          rows.push({ kind: "budget", name: st.budget.id, state: st.state, detail: `${e.ai.budgets.describe(st)}; resets ${new Date(st.resetsAt).toLocaleString()}${st.unknownCalls ? `; ${st.unknownCalls} calls with unknown cost` : ""}`, until: st.resetsAt });
        return rows;
      },
    },
    "provider.sign-in": {
      access: "write",
      summary: "Opens a provider's own sign-in (e.g. Claude Code's login in a console window). Work waiting on it goes on once it's signed in.",
      run: async (a: { name: string }) => e.signIn(resolve("provider", a.name)),
    },
    "provider.clear-pause": {
      access: "write",
      summary: "Lifts a provider's usage-limit pause early (e.g. after you add credits).",
      run: (a: { name: string }) => {
        const id = resolve("provider", a.name);
        e.ai.clearPause(id);
        e.wakeHeld();
        return { ok: true };
      },
    },

    // ── work ──
    "work.transcript": {
      access: "read",
      summary: "The AI runs of a work item: their steps (the agent's words and tool calls), or the raw lines with full.",
      run: (a: { id: unknown; full?: boolean; session?: string }) => {
        const id = num(a.id);
        if (!s.work(id)) throw bad(`No work item #${id}`);
        const dir = path.join(d.home, "transcripts", String(id));
        let names: string[] = [];
        try {
          names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
        } catch {}
        const files = names
          .map((n) => ({ session: n.slice(0, -6), file: path.join(dir, n), at: fs.statSync(path.join(dir, n)).mtimeMs }))
          .filter((f) => !a.session || f.session.startsWith(a.session))
          .sort((x, y) => x.at - y.at);
        return files.map((f) => {
          const lines = fs.readFileSync(f.file, "utf8").split("\n").filter((l) => l.trim());
          if (a.full) return { session: f.session, lines: lines.map((l) => JSON.parse(l)) };
          const steps = lines.flatMap((l) => {
            try {
              return eventsOf(JSON.parse(l));
            } catch {
              return [];
            }
          });
          return { session: f.session, steps };
        });
      },
    },
    "work.list": {
      access: "read",
      summary: "Lists work items (filters: pipeline, stage, active).",
      run: (a: { pipeline?: string; stage?: string; active?: boolean; limit?: number }) =>
        s.listWork({ pipeline: a.pipeline ? resolve("pipeline", a.pipeline) : undefined, stage: a.stage, active: a.active, limit: a.limit }).map((w) => ({
          id: w.id,
          pipeline: w.pipeline,
          stage: w.stage,
          title: w.title,
          type: w.type,
          target: w.target,
          reason: w.reason,
          running: e.isRunning(w.id),
          updatedAt: w.updated_at,
          createdAt: w.created_at,
          stageSince: w.stage_since,
        })),
    },
    "work.show": {
      access: "read",
      summary: "One work item: details, links, timeline, questions, stage times and AI calls.",
      run: (a: { id: unknown }) => {
        const w = s.work(num(a.id));
        if (!w) throw bad(`No work item #${a.id}`);
        return {
          ...s.view(w),
          reason: w.reason,
          outcome: w.outcome,
          attempts: w.attempts,
          notBefore: w.not_before,
          workers: { triage: w.triage_worker, builder: w.builder, outlet: w.outlet, monitor: w.monitor },
          running: e.isRunning(w.id),
          verifyCheck: verifyCard(w),
          timeline: s.timeline(w.id),
          needs: s.listNeeds({ workId: w.id }).map((n) => ({
            ...n,
            choices: n.choices ? JSON.parse(n.choices) : null,
            answer: n.answer ? JSON.parse(n.answer) : null,
            actions: s.actions(n.id).map((x) => ({ ...x, input: JSON.parse(x.input), result: x.result ? JSON.parse(x.result) : null })),
          })),
          stages: s.stageEvents(w.id),
          ai: s.aiCalls(w.id),
        };
      },
    },
    "work.retry": { access: "write", summary: "Retries a failed item, or retries now instead of waiting.", run: (a: { id: unknown }) => (e.retry(num(a.id)), { ok: true }) },
    "work.cancel": { access: "write", summary: "Cancels a work item and undoes what was done for it.", run: (a: { id: unknown }) => { const plan = e.undoPlan(num(a.id)); e.cancel(num(a.id)); return { ok: true, ...plan }; } },
    "work.undo-again": { access: "write", summary: "Tries again the undo steps that failed when a work item was cancelled.", run: (a: { id: unknown }) => e.undoAgain(num(a.id)) },
    "work.undo-plan": { access: "read", summary: "What cancelling a work item would undo, and what it can't.", run: (a: { id: unknown }) => e.undoPlan(num(a.id)) },
    "work.start-now": {
      access: "write",
      summary: "Starts the item's next step now, past automation, the pause and caps.",
      run: (a: { id: unknown }) => {
        e.startNow(num(a.id));
        e.tick();
        return { ok: true };
      },
    },

    // ── verify: the owner's check ──
    "verify.list": {
      access: "read",
      summary: "Work waiting for you to check it by hand.",
      run: () => s.listWork({ stage: "verifying" }).map((w) => ({ id: w.id, title: w.title, pipeline: w.pipeline, since: w.stage_since, ...verifyCard(w) })),
    },
    "verify.approve": {
      access: "write",
      summary: "You checked the work and it's good: it goes on to delivery.",
      run: (a: { id: unknown; note?: string }) => (e.verifyApprove(num(a.id), a.note), e.tick(), { ok: true }),
    },
    "verify.changes": {
      access: "write",
      summary: "You checked the work and want changes: your notes go to the builder, which resumes its session.",
      run: (a: { id: unknown; notes?: string }) => (e.verifyChanges(num(a.id), String(a.notes ?? "")), e.tick(), { ok: true }),
    },
    "verify.preview": {
      access: "write",
      summary: "Starts (or with stop: true, stops) the builder's preview command in the work's folder.",
      run: (a: { id: unknown; stop?: boolean }) => (a.stop ? { stopped: e.stopPreview(num(a.id)) } : e.startPreview(num(a.id))),
    },
    "verify.open-folder": { access: "write", summary: "Opens the work's folder (its worktree) in the file manager.", run: (a: { id: unknown }) => e.openFolder(num(a.id)) },
    "verify.open-session": {
      access: "write",
      summary: "Opens the build's own AI session for you to continue by hand; the work is held by you until you close it.",
      run: (a: { id: unknown }) => e.openSession(num(a.id)),
    },
    "verify.chat": {
      access: "write",
      summary: "Sends a message into the build's own session while it waits for your check; the reply streams live and lands on the timeline.",
      run: (a: { id: unknown; text?: string }) => e.verifyChat(num(a.id), String(a.text ?? "")),
    },
    "verify.chat-stop": { access: "write", summary: "Stops the reply to your verify chat message.", run: (a: { id: unknown }) => ({ stopped: e.verifyChatStop(num(a.id)) }) },

    // ── needs you ──
    "needs.list": {
      access: "read",
      summary: "Open questions and approvals (all: include resolved).",
      run: (a: { all?: boolean }) =>
        s.listNeeds({ open: !a.all }).map((n) => {
          const w = s.work(n.work_id);
          return { ...n, choices: n.choices ? JSON.parse(n.choices) : null, workTitle: w?.title, pipeline: w?.pipeline, actions: s.actions(n.id).map((x) => ({ ...x, input: JSON.parse(x.input) })) };
        }),
    },
    "needs.answer": {
      access: "write",
      summary: "Answers a question.",
      run: (a: { id: unknown; text?: string; choice?: string }) => {
        if (a.text === undefined && a.choice === undefined) throw bad("An answer (text or choice) is needed.");
        e.answer(num(a.id), { text: a.text, choice: a.choice });
        return { ok: true };
      },
    },
    "needs.approve": {
      access: "write",
      summary: "Approves one or more approvals; each runs its actions once.",
      run: async (a: { id?: unknown; ids?: unknown[] }) => {
        const ids = (a.ids ?? (a.id !== undefined ? [a.id] : [])).map((x) => num(x));
        if (!ids.length) throw bad("Which approval?");
        const out: { id: number; ok: boolean; error?: string }[] = [];
        for (const id of ids) {
          try {
            await e.approve(id);
            out.push({ id, ok: true });
          } catch (err) {
            out.push({ id, ok: false, error: (err as Error).message });
          }
        }
        if (out.every((o) => !o.ok)) throw new CommandFailure("failed", out.map((o) => `#${o.id}: ${o.error}`).join("\n"));
        return out;
      },
    },
    "needs.reject": {
      access: "write",
      summary: "Rejects an approval or question; the worker sees your note.",
      run: (a: { id: unknown; note?: string }) => (e.reject(num(a.id), a.note), { ok: true }),
    },

    // ── pipelines, workers, connectors ──
    "pipeline.automation": {
      access: "write",
      summary: "Turns a pipeline's automation on or off.",
      run: (a: { id: string; on: boolean }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.id))!;
        s.putConfig("pipeline", { ...p, automation: !!a.on });
        return { id: p.id, automation: !!a.on };
      },
    },
    "pipeline.times": {
      access: "read",
      summary: `Time and cost per stage from items that finished in the last ${STATS_DAYS} days (median and 90th percentile), with the expected time in use.`,
      run: (a: { id: string }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.id))!;
        const stats = stageStats(e, p.id);
        const stages = [...new Set([...Object.keys(DEFAULT_EXPECTED), ...Object.keys(p.expected), ...Object.keys(stats)])];
        return stages.map((stage) => ({ stage, setting: p.expected[stage] ?? null, expectedSec: expectedSec(p.expected[stage], stage, stats[stage]), ...(stats[stage] ?? { n: 0, costN: 0 }) }));
      },
    },
    "pipeline.export": {
      access: "read",
      summary: "Exports a pipeline with its workers and connectors as YAML. Secret names are listed; values never are.",
      run: async (a: { id: string }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.id))!;
        const wids = new Set([p.triage, ...p.routes.flatMap((r) => [r.builder, r.outlet, r.monitor])].filter((x): x is string => !!x));
        const workers = [...wids].map((id) => s.getConfig("worker", id)).filter((w) => !!w);
        const cids = new Set([...p.intake.map((i) => i.connector), ...p.notify.map((n) => n.connector), ...workers.flatMap((w) => w.grants.map((g) => g.connector))]);
        const connectors = [...cids].map((id) => s.getConfig("connector", id)).filter((c) => !!c);
        const saved = await e.secrets.list();
        const secrets: { scope: string; id: string; name: string }[] = [];
        const add = (scope: string, id: string, names: string[]) => {
          for (const name of names) if (!secrets.some((x) => x.scope === scope && x.id === id && x.name === name)) secrets.push({ scope, id, name });
        };
        for (const c of connectors) add("connector", c.id, [...(e.registry.connectors.get(c.type)?.secrets ?? []), ...saved.filter((n) => n.startsWith(`connector:${c.id}:`)).map((n) => n.slice(`connector:${c.id}:`.length))]);
        for (const w of workers) add("worker", w.id, [...(e.registry.workers.get(w.module)?.secrets ?? []), ...saved.filter((n) => n.startsWith(`worker:${w.id}:`)).map((n) => n.slice(`worker:${w.id}:`.length))]);
        const doc = { nightShift: 1, connectors, workers: workers.map((w) => ({ ...w, automation: false })), pipelines: [{ ...p, automation: false }], secrets };
        return { yaml: stringifyYaml(doc), secrets };
      },
    },
    "pipeline.import": {
      access: "write",
      summary: "Imports a pipeline file from pipeline.export (automation off). Lists the secrets to set.",
      run: (a: { yaml: string; dryRun?: boolean }) => {
        if (typeof a.yaml !== "string" || !a.yaml.trim()) throw bad("The file's YAML is needed.");
        let doc: any;
        try {
          doc = parseYaml(a.yaml);
        } catch (err) {
          throw bad(`Not valid YAML: ${(err as Error).message}`);
        }
        if (!doc || doc.nightShift !== 1) throw bad("Not a Night Shift pipeline file (no `nightShift: 1`).");
        const arr = (v: unknown) => (Array.isArray(v) ? v : []);
        // A prompt file is a path on the machine that wrote the file; reading it could send any local
        // file to an AI provider, so imported workers keep their in-app prompts and the paths are listed.
        const droppedPromptFiles: { worker: string; key: string; path: string }[] = [];
        const workers = arr(doc.workers).map((w: any) => {
          if (!w || typeof w !== "object" || !w.promptFiles || typeof w.promptFiles !== "object") return w;
          for (const [key, p] of Object.entries(w.promptFiles)) droppedPromptFiles.push({ worker: String(w.id), key, path: String(p) });
          const { promptFiles: _drop, ...rest } = w;
          return rest;
        });
        const out = applyConfigs({ connectors: arr(doc.connectors), workers, pipelines: arr(doc.pipelines) }, "Change the ids in the file, or remove the existing ones.", !!a.dryRun);
        const secrets = arr(doc.secrets).filter((x: any) => x && typeof x.scope === "string" && typeof x.id === "string" && typeof x.name === "string");
        return { ...out, secrets, droppedPromptFiles, dryRun: !!a.dryRun };
      },
    },
    "pipeline.check-now": {
      access: "write",
      summary: "Checks a pipeline's intake now, whatever its automation.",
      run: async (a: { id: string }) => {
        const id = resolve("pipeline", a.id);
        const before = s.listWork({ pipeline: id, limit: 1 })[0]?.id ?? 0;
        await e.checkNow(id);
        const problem = [...e.attention.entries()].find(([k]) => k.startsWith(`intake:${id}:`))?.[1]?.text;
        if (problem) throw new CommandFailure("failed", problem);
        return { new: s.listWork({ pipeline: id }).filter((w) => w.id > before).length };
      },
    },
    "pipeline.try": {
      access: "read",
      summary: "Dry run: triage on a sample item, write tools refused, nothing saved.",
      run: async (a: { id: string; connector?: string; item: { ref: string; title: string; body?: string; data?: unknown } }) => {
        const id = resolve("pipeline", a.id);
        if (!a.item?.ref || !a.item.title) throw bad("A sample item with a ref and a title is needed.");
        const p = s.getConfig("pipeline", id)!;
        return e.tryTriage(id, a.item, a.connector ?? p.intake[0]?.connector ?? "sample");
      },
    },
    "worker.enable": {
      access: "write",
      summary: "Turns a worker on (automation: also let it start work by itself).",
      run: (a: { id: string; automation?: boolean }) => {
        const w = s.getConfig("worker", resolve("worker", a.id))!;
        const next = { ...w, enabled: true, automation: a.automation ?? w.automation };
        s.putConfig("worker", next);
        return { id: w.id, enabled: true, automation: next.automation };
      },
    },
    "worker.prompts": {
      access: "read",
      summary: "A worker's prompts: where each comes from now, and its saved versions (newest first).",
      run: (a: { id: string }) => {
        const w = s.getConfig("worker", resolve("worker", a.id))!;
        const m = e.registry.workers.get(w.module);
        const cfg = (w.config ?? {}) as Record<string, unknown>;
        const keys = [...(m?.prompts ?? []), ...(w.verify?.when ? [VERIFY_PROMPT] : [])];
        return keys.map((key) => {
          const file = key === VERIFY_PROMPT ? undefined : w.promptFiles?.[key];
          const text = key === VERIFY_PROMPT ? w.verify?.when : typeof cfg[key] === "string" ? (cfg[key] as string) : undefined;
          const versions = s.promptHistory(w.id, key);
          const current = file ? versions.find((v) => v.source === `file:${path.resolve(file)}`) : versions.find((v) => v.source === "app" && v.text === text);
          return { key, file: file ?? null, text: text ?? null, current: current?.version ?? null, versions };
        });
      },
    },
    "worker.prompt-revert": {
      access: "write",
      summary: "Puts an earlier prompt version back as the worker's in-app prompt (saved as a new version).",
      run: (a: { id: string; key: string; version: number }) => {
        const w = s.getConfig("worker", resolve("worker", a.id))!;
        const old = s.promptHistory(w.id, a.key).find((v) => v.version === Number(a.version));
        if (!old) throw bad(`${w.name} has no version ${a.version} of "${a.key}".`);
        let next: any;
        if (a.key === VERIFY_PROMPT) {
          if (!w.verify) throw bad(`${w.name} has no verify rule.`);
          next = { ...w, verify: { ...w.verify, mode: "when", when: old.text } };
        } else {
          const { [a.key]: _f, ...files } = w.promptFiles ?? {};
          next = { ...w, config: { ...((w.config ?? {}) as object), [a.key]: old.text }, promptFiles: files };
        }
        s.putConfig("worker", validate("worker", next));
        return { id: w.id, key: a.key, version: s.promptHistory(w.id, a.key)[0]?.version ?? null };
      },
    },
    "worker.disable": {
      access: "write",
      summary: "Turns a worker off.",
      run: (a: { id: string }) => {
        const w = s.getConfig("worker", resolve("worker", a.id))!;
        s.putConfig("worker", { ...w, enabled: false });
        return { id: w.id, enabled: false };
      },
    },
    "connector.test": {
      access: "read",
      summary: "Checks a connector can be reached.",
      run: async (a: { id: string }) => {
        const impl = await e.gateway.instance(resolve("connector", a.id));
        return impl.status ? await impl.status() : { ok: true, detail: "This connector has no status check; it started." };
      },
    },
    "connector.tools": {
      access: "read",
      summary: "Lists a connector's tools and whether each reads or writes.",
      run: async (a: { id: string }) =>
        (await (await e.gateway.instance(resolve("connector", a.id))).tools()).map((t) => ({ name: t.name, access: t.access, description: t.description, input: t.inputSchema ?? schemaOf(t.input) })),
    },

    // ── notifications: app-wide notices through any connector with a send tool ──
    "notifications.list": { access: "read", summary: "Lists the app-wide notices.", run: () => e.notificationRules() },
    "notifications.set": {
      access: "write",
      summary: "Replaces the app-wide notices (a list of {id, on, connector, tool?, input?, pipelines?, enabled?}).",
      run: (a: { rules: unknown }) => {
        try {
          return e.setNotificationRules(a.rules);
        } catch (err) {
          throw bad((err as Error).message);
        }
      },
    },
    "notifications.channels": { access: "read", summary: "Connectors that can carry notices (they have a send tool).", run: () => e.noticeChannels() },
    "notifications.test": {
      access: "write",
      summary: "Sends a test notice through a connector (optionally to a channel, for connectors like Slack).",
      run: (a: { connector: string; tool?: string; channel?: string }) => e.testNotice(resolve("connector", a.connector), a.tool ?? "send", a.channel || undefined),
    },

    // ── secrets: names only ever leave the engine ──
    "secret.set": {
      access: "write",
      summary: "Saves a secret for a connector, worker or provider. The value is never shown again.",
      run: async (a: { scope: string; id: string; name: string; value: string }) => {
        const scope = secretScope(a.scope);
        const id = resolve(scope, a.id);
        if (!a.name || typeof a.value !== "string" || !a.value) throw bad("A secret name and value are needed.");
        await e.secrets.set(secretName(scope, id, a.name), a.value);
        if (scope === "connector") await e.gateway.reset(id);
        if (scope === "provider") e.ai.reset(id);
        return { saved: `${scope}:${id}:${a.name}` };
      },
    },
    "secret.list": {
      access: "read",
      summary: "Lists secret names (never values).",
      run: async (a: { scope?: string; id?: string }) => {
        const prefix = a.scope ? `${secretScope(a.scope)}:${a.id ? resolve(a.scope as ConfigKind, a.id) + ":" : ""}` : "";
        return (await e.secrets.list()).filter((n) => n.startsWith(prefix));
      },
    },
    "secret.delete": {
      access: "write",
      summary: "Deletes a secret.",
      run: async (a: { scope: string; id: string; name: string }) => {
        const scope = secretScope(a.scope);
        const id = resolve(scope, a.id);
        await e.secrets.delete(secretName(scope, id, a.name));
        if (scope === "connector") await e.gateway.reset(id);
        if (scope === "provider") e.ai.reset(id);
        return { deleted: `${scope}:${id}:${a.name}` };
      },
    },

    // ── modules ──
    "module.list": {
      access: "read",
      summary: "Installed modules, and folder modules with their trust state.",
      run: async () => {
        await d.reloadModules(); // pick up folders added since the app started
        return { modules: e.registry.list(), types: moduleTypes(), folder: e.registry.folder.map((m) => ({ ...m, dir: undefined })), dir: d.modulesDir };
      },
    },
    "module.trust": {
      access: "write",
      summary: "Trusts a folder module's current contents (by hash) and loads it.",
      run: async (a: { name: string; hash?: string }) => {
        await d.reloadModules();
        const m = e.registry.folder.find((x) => x.name === a.name);
        if (!m) throw bad(`No folder module "${a.name}" in ${d.modulesDir}.`);
        if (a.hash && a.hash !== m.hash) throw bad(`"${a.name}" has changed since you looked (hash ${m.hash.slice(0, 12)}…); check it again.`);
        s.trust(m.name, m.hash);
        await d.reloadModules();
        return e.registry.folder.find((x) => x.name === a.name);
      },
    },

    // ── templates and presets ──
    "slack.manifest": {
      access: "read",
      summary: "The Slack app manifest a Slack connector needs (Create an app → From a manifest).",
      run: (a: { name?: string; search?: boolean; mode?: string } = {}) => slackManifest(a.name || "Night Shift", !!a.search, a.mode === "notices" ? "notices" : "full"),
    },
    "slack.channels": {
      access: "read",
      summary: "The channels a Slack connector's bot can see, for picking one by name: id, name, private, and whether the bot is in it.",
      run: async (a: { id: string }) => {
        const id = resolve("connector", a.id);
        if (s.getConfig("connector", id)?.type !== "slack") throw bad(`${a.id} isn't a Slack connector.`);
        return (await e.gateway.instance(id)).call("list_channels", {});
      },
    },
    "template.list": {
      access: "read",
      summary: "Lists pipeline templates and the values each needs.",
      run: () => TEMPLATES.map(({ id, title, description, fields }) => ({ id, title, description, fields })),
    },
    "template.apply": {
      access: "write",
      summary: "Makes a template's connector, workers and pipeline (all with automation off).",
      run: async (a: { template: string; id: string; values?: Record<string, unknown> }) => {
        const t = TEMPLATES.find((x) => x.id === a.template);
        if (!t) throw bad(`No template "${a.template}".`);
        if (typeof a.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(a.id)) throw bad("The id is lower-case letters, digits and dashes.");
        const values: Record<string, unknown> = { ...Object.fromEntries(t.fields.filter((f) => f.default).map((f) => [f.name, f.default!])), ...(a.values ?? {}) };
        const empty = (v: unknown) => (Array.isArray(v) ? !v.some((x) => (x && typeof x === "object" ? Object.values(x).some((y) => String(y ?? "").trim()) : String(x ?? "").trim())) : !String(v ?? "").trim());
        for (const f of t.fields) if (f.required && empty(values[f.name])) throw bad(`${f.label} is needed.`);
        return applyConfigs(t.build(a.id, values), "Choose another id.");
      },
    },
    "import.nightshift1": {
      access: "write",
      summary: "One-time import of Night Shift 1's projects as GitHub pipelines (automation off). dryRun: only show what it would make. Writes nothing to GitHub.",
      run: async (a: { dryRun?: boolean; home?: string }) => {
        const plan = planNightShift1Import(a.home || undefined);
        if (!plan.found) throw bad(`No Night Shift 1 settings at ${plan.settings}.`);
        const projects = plan.projects.map((p) => {
          const base = { id: p.id, repo: p.repo, name: p.name, source: p.source, notes: p.notes };
          if (!p.configs) return { ...base, status: "error", errors: p.errors };
          try {
            const made = applyConfigs(p.configs, "Already imported?", !!a.dryRun);
            return { ...base, status: a.dryRun ? "would import" : "imported", configs: made };
          } catch (err) {
            return { ...base, status: "error", errors: [(err as Error).message] };
          }
        });
        return { dryRun: !!a.dryRun, settings: plan.settings, projects };
      },
    },
    "worker.presets": {
      access: "read",
      summary: "Lists the ready-made starting configs of the installed worker modules.",
      run: () => [...e.registry.workers.values()].flatMap((m) => (m.presets ?? []).map((p) => ({ module: m.name, role: m.role, moduleTitle: m.title, ...p }))),
    },
    "flow.graph": {
      access: "read",
      summary: "The wiring (connectors, triage, builders, outlets, monitors), how they connect, and live counts.",
      run: () => flowGraph(e),
    },

    // ── reports for the UI (read-only, from SQLite) ──
    "work.grid": {
      access: "read",
      summary: "Overview: totals, a pipelines × stages grid (count, oldest, colour) and Needs attention rows.",
      run: () => workGrid(e),
    },
    "runs.list": {
      access: "read",
      summary: "AI calls, newest first, with what's running now (filters: pipeline, worker, model, provider, outcome, workId).",
      run: (a: RunsFilter) => runsList(e, { ...a, pipeline: a.pipeline ? resolve("pipeline", a.pipeline) : undefined }),
    },
    "usage.summary": {
      access: "read",
      summary: "Cost and tokens over a range {from,to} (ms): totals, a comparison, cost over time and a breakdown by pipeline, worker, model, task or provider.",
      run: (a: UsageArgs) => {
        try {
          return usageSummary(e, a);
        } catch (err) {
          throw bad((err as Error).message);
        }
      },
    },

    "engine.attention": {
      access: "read",
      summary: "Problems not tied to one item (an intake that can't be read, a provider that's signed out or paused).",
      run: async () => [
        ...[...e.attention.entries()].map(([key, v]) => ({ key, ...v })),
        ...(await Promise.all([...e.ai.problems.entries()].map(async ([id, v]) => ({ key: `provider:${id}`, ...v, signIn: await e.ai.canSignIn(id) })))),
        ...s
          .listConfig("provider")
          .flatMap((p) => {
            const until = e.ai.pausedUntil(p.id);
            return until ? [{ key: `limit:${p.id}`, at: until, text: `${p.name} hit its usage limit; its work waits until ${new Date(until).toLocaleString()}.` }] : [];
          }),
        ...e.ai.missingModels().map((m) => ({ key: `model:${m.task}:${m.provider}/${m.model}`, at: Date.now(), text: `The "${m.task}" model ${m.model} (${m.provider}) is no longer listed by its vendor; the next choice is used.` })),
        ...e.ai.budgets
          .states()
          .filter((st) => st.state !== "ok")
          .map((st) => ({
            key: `budget:${st.budget.id}`,
            at: Date.now(),
            text:
              st.state === "over"
                ? `${e.ai.budgets.describe(st)} is used up; new AI work there waits until ${new Date(st.resetsAt).toLocaleString()} or until you raise it.`
                : `${e.ai.budgets.describe(st)} is past ${Math.round(st.budget.warnAt * 100)}%.`,
          })),
      ],
    },
    "engine.summary": {
      access: "read",
      summary: "Active work counts by pipeline and stage, and open needs.",
      run: () => {
        const rows = s.db.prepare("SELECT pipeline, stage, COUNT(*) AS n FROM work WHERE stage NOT IN ('done','failed','cancelled') GROUP BY pipeline, stage").all();
        return { active: rows, needsYou: s.listNeeds({ open: true }).length, paused: e.paused };
      },
    },
  };
}
