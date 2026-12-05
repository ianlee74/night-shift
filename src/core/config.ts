import { z } from "zod";
import { TASK_KINDS } from "./ai.js";

/**
 * The owner's configuration: connectors, workers, pipelines and provider instances. Stored in
 * SQLite (the app is the only source after import). Module-specific settings live in `config` and
 * are checked against the module's own schema.
 */

/** Stages a notice can be sent on. */
export const NOTIFY_STAGES = ["done", "failed", "needs_you", "verifying", "cancelled", "monitoring", "waiting"] as const;

const id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "lowercase letters, digits and dashes");

/**
 * A notice: when work reaches one of `on`, call `connector`'s `tool` (by convention `send`, which
 * takes `{ text, title? }`). `input` may use {{id}}, {{title}}, {{stage}}, {{outcome}}, {{reason}},
 * {{url}} and {{pipeline}}; without it, the tool gets `{ text }` with a short default message.
 */
export const NotifyRule = z.object({
  on: z.array(z.enum(NOTIFY_STAGES)).min(1),
  connector: id,
  tool: z.string().default("send"),
  input: z.record(z.string(), z.unknown()).optional(),
});
export type NotifyRule = z.infer<typeof NotifyRule>;

/** An app-wide notice (Settings → Notifications): any pipeline, or only the ones listed. */
export const AppNotifyRule = NotifyRule.extend({
  id: z.string().min(1).max(64),
  name: z.string().max(100).optional(),
  pipelines: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
});
export type AppNotifyRule = z.infer<typeof AppNotifyRule>;

export const ConnectorConfig = z.object({
  id,
  name: z.string().min(1),
  type: z.string().min(1),
  config: z.unknown().default({}),
  enabled: z.boolean().default(true),
});
export type ConnectorConfig = z.infer<typeof ConnectorConfig>;

export const Grant = z.object({ connector: id, access: z.enum(["read", "write"]) });
export const Accept = z.object({
  type: z.string().min(1),
  target: z.string().optional(),
  /** What this kind of work is, in plain words. Triage sees it when choosing a type. */
  description: z.string().optional(),
});

/** Owner's model choices by task kind ("default" applies to every task without its own list). */
export const ModelOverrides = z.record(z.string(), z.array(z.object({ provider: z.string().min(1), model: z.string().min(1).optional() })));

/**
 * A builder's manual check. `when` is a rule in plain words ("the issue has the
 * needs-manual-verification label"), judged by the decision maker before the build starts.
 */
export const Verify = z.object({
  mode: z.enum(["off", "always", "when"]).default("off"),
  when: z.string().default(""),
  /** What to check, one item per line, shown on the verify card. */
  checklist: z.string().default(""),
  /** A command that starts a preview (e.g. a dev server), run in the work's folder on request. */
  preview: z.object({ command: z.string().min(1), args: z.array(z.string()).default([]) }).optional(),
});
export type Verify = z.infer<typeof Verify>;

export const WorkerConfig = z.object({
  id,
  name: z.string().min(1),
  role: z.enum(["triage", "builder", "outlet", "monitor"]),
  module: z.string().min(1),
  config: z.unknown().default({}),
  /** Provider instance id; empty = the default provider. */
  provider: z.string().optional(),
  grants: z.array(Grant).default([]),
  /** Builders: work types they take. Outlets and monitors: result kinds (`type`) they handle. */
  accepts: z.array(Accept).default([]),
  /** Off: nothing this worker does starts without an owner command (`work start-now`). */
  automation: z.boolean().default(false),
  enabled: z.boolean().default(true),
  /** Work items this worker handles at once. */
  cap: z.number().int().min(1).max(50).default(1),
  /** Higher wins when several builders accept the same work. */
  priority: z.number().int().default(0),
  /** Monitors: seconds between checks of one item. */
  intervalSec: z.number().int().min(5).default(300),
  /** Model choices by task kind; override the pipeline's and the app's. */
  models: ModelOverrides.optional(),
  /** Builders: whether the owner checks the work by hand before it's delivered. */
  verify: Verify.optional(),
  /**
   * Prompts read from a file instead of the config, by the module's prompt key (e.g. a repo's own
   * instructions). Read each time a step starts.
   */
  promptFiles: z.record(z.string(), z.string().min(1)).optional(),
});
export type WorkerConfig = z.infer<typeof WorkerConfig>;

export const Route = z.object({
  type: z.string().min(1),
  target: z.string().optional(),
  /** What this kind of work is, in plain words. Triage sees it when choosing a type. */
  description: z.string().optional(),
  builder: id.optional(),
  outlet: id.optional(),
  monitor: id.optional(),
});
export type Route = z.infer<typeof Route>;

export const PipelineConfig = z.object({
  id,
  name: z.string().min(1),
  /** Off: no intake polls and no steps start without an owner command. */
  automation: z.boolean().default(false),
  intake: z
    .array(z.object({ connector: id, query: z.unknown().default({}), intervalSec: z.number().int().min(5).default(300) }))
    .default([]),
  triage: id,
  routes: z.array(Route).default([]),
  /** Seconds before each retry; after the last, the work fails. */
  retries: z.array(z.number().int().min(0)).default([60, 600]),
  /** Overrides the connector type's default. */
  changedItems: z.enum(["ignore", "new", "append"]).optional(),
  /**
   * Notices sent when work reaches a stage, through any connector tool (webhook, Slack, email,
   * MCP). `input` may use {{id}}, {{title}}, {{stage}}, {{outcome}}, {{reason}}, {{url}} and
   * {{pipeline}}; without it, the tool gets `{ text }` with a short default message.
   */
  notify: z.array(NotifyRule).default([]),
  /** Model choices by task kind for this pipeline's workers (a worker's own choices win). */
  models: ModelOverrides.optional(),
  /** External claim, when the intake connector offers it (several machines sharing work). */
  claim: z.object({ method: z.string().min(1) }).optional(),
  /** A cost ceiling per work item (dollars); overrides the app's `budget.itemUsd`. */
  itemBudgetUsd: z.number().positive().optional(),
  /**
   * Expected seconds per stage (overview colours), or "auto": the 90th percentile of finished
   * items' time there (last 30 days), once there are 10 of them.
   */
  expected: z.record(z.string(), z.union([z.number().nonnegative(), z.literal("auto")])).default({}),
});
export type PipelineConfig = z.infer<typeof PipelineConfig>;

/**
 * Where a provider's calls go while it's held (usage limit or budget), in order. With none left,
 * calls wait until it resets.
 */
export const FailoverEntry = z.object({
  /** Another provider instance. */
  to: z.string().min(1),
  /** A model on it; its default otherwise (the held provider's model isn't carried over). */
  model: z.string().optional(),
  /** Task kinds it applies to (e.g. ["understand"]); empty for all. */
  tasks: z.array(z.enum(TASK_KINDS.filter((k) => k !== "default") as [string, ...string[]])).default([]),
  /** Only while today's failover spend on it is under this. */
  maxDailyUsd: z.number().positive().optional(),
  /** A session moved here goes back (a second handoff) once the original is free. */
  switchBack: z.boolean().default(true),
});
export type FailoverEntry = z.infer<typeof FailoverEntry>;

export const ProviderConfig = z
  .object({
    id,
    name: z.string().min(1),
    type: z.string().min(1),
    config: z.unknown().default({}),
    isDefault: z.boolean().default(false),
    failover: z.array(FailoverEntry).default([]),
  })
  .superRefine((p, ctx) => {
    p.failover.forEach((f, i) => {
      if (f.to === p.id) ctx.addIssue({ code: "custom", path: ["failover", i, "to"], message: "a provider can't fail over to itself" });
    });
  });
export type ProviderConfig = z.infer<typeof ProviderConfig>;

export const CONFIG_KINDS = {
  connector: ConnectorConfig,
  worker: WorkerConfig,
  pipeline: PipelineConfig,
  provider: ProviderConfig,
} as const;
export type ConfigKind = keyof typeof CONFIG_KINDS;
