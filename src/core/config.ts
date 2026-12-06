import { z } from "zod";
import { TASK_KINDS } from "./ai.js";

/**
 * The owner's configuration: connectors, workers, pipelines and provider instances. Stored in
 * SQLite (the app is the only source after import). Module-specific settings live in `config` and
 * are checked against the module's own schema.
 */

/** Stages a notice can be sent on. */
export const NOTIFY_STAGES = ["done", "failed", "needs_you", "verifying", "cancelled", "monitoring", "waiting", "building"] as const;

/** Every stage, for a notice's `from` (the stage the work was in just before). */
export const NOTIFY_FROM_STAGES = ["intake", "triaging", "ready", "waiting", "building", "verifying", "delivering", "monitoring", "needs_you", "done", "failed", "cancelled"] as const;

const id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "lowercase letters, digits and dashes");

/**
 * A notice: when work reaches one of `on`, call `connector`'s `tool` (by convention `send`, which
 * takes `{ text, title? }`). `input` may use {{id}}, {{title}}, {{stage}}, {{outcome}}, {{reason}},
 * {{url}} and {{pipeline}}; without it, the tool gets `{ text }` with a short default message.
 * `worker` and `from` narrow it to one step of the pipeline (set in the Flow editor).
 */
export const NotifyRule = z.object({
  on: z.array(z.enum(NOTIFY_STAGES)).min(1).describe("The stages that send it."),
  connector: id.describe("Which connector sends it."),
  tool: z.string().default("send").describe("The connector's tool that sends it."),
  input: z.record(z.string(), z.unknown()).optional().describe("What to give the tool; text may use {{id}}, {{title}}, {{stage}}, {{outcome}}, {{reason}}, {{url}} and {{pipeline}}."),
  /**
   * A notice on one step: sent only when it happens at this worker's step (the worker that asked,
   * failed, or just finished). Leave out for the whole pipeline.
   */
  worker: id.optional().describe("Only when it happens at this worker's step. Leave out for the whole pipeline."),
  /** Only when the work was in one of these stages just before (e.g. monitoring, for work a monitor sent back). */
  from: z.array(z.enum(NOTIFY_FROM_STAGES)).min(1).optional().describe("Only when the work was in one of these stages just before."),
});
export type NotifyRule = z.infer<typeof NotifyRule>;

/** An app-wide notice (Settings → Notifications): any pipeline, or only the ones listed. */
export const AppNotifyRule = NotifyRule.extend({
  id: z.string().min(1).max(64),
  name: z.string().max(100).optional(),
  pipelines: z.array(z.string()).default([]),
  /** Only pipelines in these projects; empty for any. */
  projects: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
});
export type AppNotifyRule = z.infer<typeof AppNotifyRule>;

/**
 * A project groups pipelines and workers (and has its own budgets and notices), so the app can
 * show one project at a time. Connectors and providers are shared by every project.
 */
export const ProjectConfig = z.object({
  id: id.describe("Short id for the project."),
  name: z.string().min(1).describe("The name shown in the app."),
  description: z.string().optional().describe("What the project is, in a line."),
});
export type ProjectConfig = z.infer<typeof ProjectConfig>;

export const ConnectorConfig = z.object({
  id: id.describe("Short id other settings use to refer to this connector."),
  name: z.string().min(1).describe("The name shown in the app."),
  type: z.string().min(1).describe("Which connector type (e.g. github, folder, slack)."),
  config: z.unknown().default({}).describe("The connector type's own settings."),
  enabled: z.boolean().default(true).describe("Off: nothing uses this connector."),
});
export type ConnectorConfig = z.infer<typeof ConnectorConfig>;

export const Grant = z.object({
  connector: id.describe("Which connector the worker may use."),
  access: z.enum(["read", "write"]).describe("read: look only. write: may also change things there."),
});
export const Accept = z.object({
  type: z.string().min(1).describe("The kind of work (builders) or kind of result (outlets and monitors), e.g. code or github-pr.")
    .meta({ suggest: "kind" }),
  target: z.string().optional().describe("Narrows it to one place, e.g. one repo's connector, so two builders of the same kind don't collide."),
  /** What this kind of work is, in plain words. Triage sees it when choosing a type. */
  description: z.string().optional().describe("What this kind of work is, in plain words. Triage reads it when choosing."),
});

/** Owner's model choices by task kind ("default" applies to every task without its own list). */
export const ModelOverrides = z
  .record(z.string(), z.array(z.object({ provider: z.string().min(1), model: z.string().min(1).optional() })))
  .describe("The owner's model choices by task kind, in order. Leave out to use the app's settings.");

/**
 * A builder's manual check. `when` is a rule in plain words ("the issue has the
 * needs-manual-verification label"), judged by the decision maker before the build starts.
 */
export const Verify = z.object({
  mode: z.enum(["off", "always", "when"]).default("off").describe("off: never. always: every build. when: only when the rule below holds."),
  when: z.string().default("").describe("The rule, in plain words, e.g. \"the issue has the needs-manual-verification label\"."),
  /** What to check, one item per line, shown on the verify card. */
  checklist: z.string().default("").describe("What to check, one item per line."),
  /** A command that starts a preview (e.g. a dev server), run in the work's folder on request. */
  preview: z
    .object({ command: z.string().min(1).describe("The program, e.g. npm."), args: z.array(z.string()).default([]).describe("Its arguments, e.g. run, dev.") })
    .optional()
    .describe("Starts a preview (e.g. a dev server) in the work's folder when you ask."),
});
export type Verify = z.infer<typeof Verify>;

export const WorkerConfig = z.object({
  id: id.describe("Short id pipelines use to refer to this worker."),
  name: z.string().min(1).describe("The name shown in the app."),
  /** The project this worker belongs to; none = shared by every project. */
  project: id.optional().describe("The project this worker belongs to. Leave out for a worker every project shares."),
  role: z.enum(["triage", "builder", "outlet", "monitor"]).describe("triage understands new items; a builder does the work; an outlet delivers it; a monitor follows up."),
  module: z.string().min(1).describe("Which worker module does the job (its role must match)."),
  config: z.unknown().default({}).describe("The module's own settings."),
  /** Provider instance id; empty = the default provider. */
  provider: z.string().optional().describe("Provider instance id. Leave out to use the owner's default."),
  grants: z.array(Grant).default([]).describe("The connectors this worker may use, and how."),
  /** Builders: work types they take. Outlets and monitors: result kinds (`type`) they handle. */
  accepts: z.array(Accept).default([]).describe("Builders: the kinds of work they take. Outlets and monitors: the kinds of result they handle."),
  /** Off: nothing this worker does starts without an owner command (`work start-now`). */
  automation: z.boolean().default(false).describe("Off: nothing starts without you. Imported files always arrive off."),
  enabled: z.boolean().default(true).describe("Off: the worker isn't used."),
  /** Work items this worker handles at once. */
  cap: z.number().int().min(1).max(50).default(1).describe("How many items it works on at once."),
  /** Higher wins when several builders accept the same work. */
  priority: z.number().int().default(0).describe("Higher wins when several builders take the same work."),
  /** Monitors: seconds between checks of one item. */
  intervalSec: z.number().int().min(5).default(300).describe("Monitors: seconds between checks of one item."),
  /** Model choices by task kind; override the pipeline's and the app's. */
  models: ModelOverrides.optional(),
  /** Builders: whether the owner checks the work by hand before it's delivered. */
  verify: Verify.optional().describe("Builders: whether you check the work by hand before it's delivered."),
  /**
   * Prompts read from a file instead of the config, by the module's prompt key (e.g. a repo's own
   * instructions). Read each time a step starts.
   */
  promptFiles: z.record(z.string(), z.string().min(1)).optional().describe("Prompts read from a file on this machine, by prompt name."),
});
export type WorkerConfig = z.infer<typeof WorkerConfig>;

export const Route = z.object({
  type: z.string().min(1).describe("The kind of work triage decided on, e.g. code."),
  target: z.string().optional().describe("Only work for this place (e.g. one repo's connector)."),
  /** What this kind of work is, in plain words. Triage sees it when choosing a type. */
  description: z.string().optional().describe("What this kind of work is, in plain words. Triage reads it when choosing."),
  builder: id.optional().describe("The builder worker. Leave out for any enabled builder that takes this kind."),
  outlet: id.optional().describe("The outlet worker that delivers the result. Leave out for any that handles it."),
  monitor: id.optional().describe("The monitor worker that follows up. Leave out for any that handles it, or none."),
});
export type Route = z.infer<typeof Route>;

export const PipelineConfig = z.object({
  id: id.describe("Short id for the pipeline."),
  name: z.string().min(1).describe("The name shown in the app."),
  /** The project this pipeline belongs to; none = no project. */
  project: id.optional().describe("The project this pipeline belongs to. Leave out for none."),
  uses: z
    .record(z.string(), z.unknown())
    .default({})
    .describe("What this pipeline uses of a connector, by connector id, in the connector type's own shape (for GitHub: {repos: [{repo: owner/name, path?}]}). The connector is only the connection; the pipeline says which part of it to work in."),
  /** Off: no intake polls and no steps start without an owner command. */
  automation: z.boolean().default(false).describe("Off: nothing is watched or started without you. Imported files always arrive off."),
  intake: z
    .array(
      z.object({
        connector: id.describe("Which connector to watch."),
        query: z.unknown().default({}).describe("What to watch there: the connector type's own settings."),
        intervalSec: z.number().int().min(5).default(300).describe("Seconds between checks. Checking uses no AI."),
      }),
    )
    .default([])
    .describe("Where new work comes from."),
  triage: id.describe("The triage worker that understands each new item."),
  routes: z.array(Route).default([]).describe("Where each kind of work goes, first match wins. Work no route takes waits for you."),
  /** Seconds before each retry; after the last, the work fails. */
  retries: z.array(z.number().int().min(0)).default([60, 600]).describe("Seconds to wait before each retry; after the last, the work fails."),
  /** Overrides the connector type's default. */
  changedItems: z.enum(["ignore", "new", "append"]).optional().describe("When an item changes after it's taken: ignore it, start new work, or add it to the open work. Leave out for the connector's default."),
  /**
   * Notices sent when work reaches a stage, through any connector tool (webhook, Slack, email,
   * MCP). `input` may use {{id}}, {{title}}, {{stage}}, {{outcome}}, {{reason}}, {{url}} and
   * {{pipeline}}; without it, the tool gets `{ text }` with a short default message.
   */
  notify: z.array(NotifyRule).default([]).describe("Notices sent when work reaches a stage."),
  /** Model choices by task kind for this pipeline's workers (a worker's own choices win). */
  models: ModelOverrides.optional(),
  /** External claim, when the intake connector offers it (several machines sharing work). */
  claim: z.object({ method: z.string().min(1).describe("One of the intake connector's claim methods.") }).optional().describe("Let several machines share the work by claiming items in the source system."),
  /** A cost ceiling per work item (dollars); overrides the app's `budget.itemUsd`. */
  itemBudgetUsd: z.number().positive().optional().describe("Cost ceiling per item, in dollars. Leave out for the app's."),
  /**
   * Expected seconds per stage (overview colours), or "auto": the 90th percentile of finished
   * items' time there (last 30 days), once there are 10 of them.
   */
  expected: z.record(z.string(), z.union([z.number().nonnegative(), z.literal("auto")])).default({}).describe("Expected seconds per stage (or \"auto\"), for the overview's colours."),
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
  project: ProjectConfig,
} as const;
export type ConfigKind = keyof typeof CONFIG_KINDS;
