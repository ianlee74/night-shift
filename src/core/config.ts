import { z } from "zod";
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

/** How far a project's steps may go in one of its repos. Each level includes the ones before it. */
export const REPO_ACCESS = ["read", "branch", "push", "pr", "merge"] as const;
export type RepoAccess = (typeof REPO_ACCESS)[number];

/**
 * A project's workspace: the boundary its pipelines work inside. Without one, a project only
 * groups pipelines and every connector, repo and folder is reachable as before.
 */
export const ProjectWorkspace = z.object({
  repos: z
    .array(
      z.object({
        connector: id.describe("The code connection (GitHub or Azure DevOps) the repo comes from."),
        repo: z
          .string()
          .regex(/^[^/\\]+\/[^/\\]+$/, "Write it as owner/name (GitHub, e.g. octocat/hello-world) or project/repo (Azure DevOps)")
          .refine((v) => v.trim() === v, "No spaces at the start or end")
          .describe("owner/name on GitHub, project/repo on Azure DevOps: a repo that connection's account can reach."),
        access: z.enum(REPO_ACCESS).default("pr").describe("How far steps may go: read, branch (a worktree and local commits), push, pr (open pull requests) or merge."),
        path: z.string().optional().describe("Where the repo is checked out on this computer. Worktrees are made from it; without it, steps can't work on the code."),
        defaultBranch: z.string().optional().describe("The branch work starts from and pull requests go to. Left empty, the repo's default branch on its host."),
        setup: z.string().optional().describe("A command run in each new worktree of this repo, instead of the project's setup command. The project's is run only for the repo an item starts in."),
      }),
    )
    .default([])
    .describe("Git repos its steps may use. A code connection (GitHub, Azure DevOps) reaches only these. The first is used when a step names no repo."),
  folders: z
    .array(z.object({ path: z.string().min(1), write: z.boolean().default(false).describe("Agents may change files here.") }))
    .default([])
    .describe("Folders agent runs are given, read only or read and write."),
  connectors: z.array(id).default([]).describe("Other connections its pipelines may use (a repo's connection is always allowed)."),
  providers: z.array(id).default([]).describe("AI accounts (Settings → AI) its work may use. Empty: any, as the app's jobs choose."),
  worktrees: z
    .object({
      where: z.enum(["data", "beside", "folder"]).default("data").describe("data: the app's default worktree folder (Settings → App; a folder per project in it), or Night Shift's data folder when none is set; beside: next to each checkout; folder: the folder below."),
      folder: z.string().optional(),
      branchPrefix: z.string().optional().describe("Branch names start with this, unless the step sets its own. Default night-shift/."),
      setup: z.string().optional().describe("A command run in each new worktree before the agent starts."),
      max: z.number().int().positive().optional().describe("At most this many open at once; more wait."),
      keepFailedDays: z.number().int().min(0).optional().describe("A failed item's worktree is removed after this many days. Unset: kept until removed."),
      required: z
        .boolean()
        .optional()
        .describe("Every agent AI Work step works in a git worktree, even one without a git workspace of its own: the item's repo (its repo field) or else the project's first repo. An item's steps share it."),
    })
    .default({ where: "data" }),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).default({}).describe("Environment variables for agent runs and the setup command. Secrets are kept apart."),
  shell: z.array(z.string().min(1)).default([]).describe("Shell commands agents may run, as Claude Code Bash rules, e.g. npm test:*."),
});
export type ProjectWorkspace = z.infer<typeof ProjectWorkspace>;

/** Keeping a copy of a project's configuration in a Git repo the owner already has. */
export const ProjectBackup = z.object({
  enabled: z.boolean().default(true),
  connector: id.describe("The code connection (GitHub or Azure DevOps) the repo comes from; used for its default branch and to open pull requests."),
  repo: z.string().regex(/^[^/\\]+\/[^/\\]+$/).describe("owner/name (GitHub) or project/repo (Azure DevOps)."),
  path: z.string().min(1).describe("Where the repo is checked out on this computer. Backups are written in a worktree made from it; the checkout itself is never changed."),
  branch: z.string().optional().describe("The branch backups go to (commit) or pull requests target (pr). Empty: the repo's default branch."),
  folder: z.string().optional().describe("Folder in the repo for this project's files. Default night-shift/<project id>."),
  mode: z.enum(["commit", "pr"]).default("commit"),
  prBranch: z.string().optional().describe("Branch the pull requests come from. Default night-shift/backup-<project id>."),
  noCi: z.boolean().default(true).describe("Add [no ci] to commit messages so the backup doesn't start CI."),
  delaySec: z.number().int().min(0).max(3600).default(60).describe("Wait this long after the last change before backing up, so a burst of edits is one commit."),
});
export type ProjectBackup = z.infer<typeof ProjectBackup>;

/**
 * A project groups pipelines and workers (and has its own budgets and notices), so the app can
 * show one project at a time. With a workspace it is also an environment: the repos, folders and
 * connections its pipelines may use, and what each agent run starts with.
 */
export const ProjectConfig = z.object({
  id: id.describe("Short id for the project."),
  name: z.string().min(1).describe("The name shown in the app."),
  description: z.string().optional().describe("What the project is, in a line."),
  workspace: ProjectWorkspace.optional().describe("The project's boundary and environment. Leave out to reach everything, as before."),
  backup: ProjectBackup.optional().describe("Keep a copy of the project's configuration in a Git repo."),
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

const FAILOVER_TASK_KINDS = new Set(["understand", "build", "quick", "deliver", "monitor", "summarize", "decide", "image", "advisor"]);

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
  tasks: z.array(z.string().refine((t) => FAILOVER_TASK_KINDS.has(t), "unknown task kind")).default([]),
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
