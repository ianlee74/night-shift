import { z } from "zod";
import { TASK_KINDS } from "./ai.js";
import { PipelineConfig, PresetConfig } from "./graph.js";

export { PipelineConfig, PresetConfig };

/**
 * The owner's configuration: connections, pipelines (graphs, see graph.ts), step presets and
 * provider instances. Stored in
 * SQLite (the app is the only source after import). Module-specific settings live in `config` and
 * are checked against the module's own schema.
 */

const id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "lowercase letters, digits and dashes");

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

/** Owner's model choices by task kind ("default" applies to every task without its own list). */
export const ModelOverrides = z
  .record(z.string(), z.array(z.object({ provider: z.string().min(1), model: z.string().min(1).optional() })))
  .describe("The owner's model choices by task kind, in order. Leave out to use the app's settings.");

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
  pipeline: PipelineConfig,
  preset: PresetConfig,
  provider: ProviderConfig,
  project: ProjectConfig,
} as const;
export type ConfigKind = keyof typeof CONFIG_KINDS;
