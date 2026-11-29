import { z } from "zod";
import { parse as parseYaml } from "yaml";

/** Shared project config, `.nightshift/project.yaml` in the primary repo (SPEC §9.1). */

const repoName = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "must be owner/name");
const short = z.string().regex(/^[a-z0-9_-]+$/, "lowercase letters, digits, - and _ only");

/** GitHub issue search qualifiers, e.g. `no:label` or `label:bug -label:wontfix`. */
const queue = z.string().min(1).max(300).refine((v) => !/[\r\n]/.test(v), "one line").optional();

const labelName = z.string().min(1).max(50).nullable();

/**
 * One repo's own label names, overriding the project's `labels` for that repo only. A key left out
 * uses the project's name; null means this repo doesn't use that label.
 */
const RepoLabels = z
  .object({
    needs_triage: labelName.optional(),
    ready: labelName.optional(),
    question: labelName.optional(),
    manual_review: labelName.optional(),
  })
  .strict();

const Repo = z.object({
  repo: repoName,
  short,
  default: z.boolean().default(false),
  workers_start_here: z.boolean().default(false),
  /**
   * Older configs: "<short>:<relative path>" when this repo's shared checkout is inside another
   * repo's checkout. By default it is a sibling of the primary checkout (see App settings).
   */
  checkout: z.string().regex(/^[a-z0-9_-]+:.+$/).optional(),
  /**
   * Environment variables that tell the project's tools where this repo is. Each run sets them to
   * the run's worktree of the repo, or the shared checkout when the run doesn't change it.
   */
  path_env: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).default([]),
  /** This repo's label names where they differ from the project's `labels`. */
  labels: RepoLabels.optional(),
  /** This repo's queue searches where they differ from `jobs.*.queue`. */
  queues: z.object({ triage: queue, implementation: queue }).strict().optional(),
});

/**
 * The project's own labels, all optional (null = the project doesn't use one). The app never needs
 * a label of its own: its bookkeeping lives in hidden markers. Unknown keys from older configs
 * (triaging, needs_you, ours, ...) are ignored.
 */
const Labels = z
  .object({
    /** Triage queue. When null, set jobs.triage.queue. */
    needs_triage: labelName.default("needs-triage"),
    /** Implementation queue; triage adds it to a ready ticket. When null, set jobs.implementation.queue. */
    ready: labelName.default("ai-ready"),
    /** Marks a ticket waiting on a person's answer, from triage or implementation. */
    question: labelName.default("question"),
    /** A ticket with this label waits for a person to test it before any of its PRs merge. */
    manual_review: labelName.default(null),
  })
  .prefault({});

const Triage = z
  .object({
    enabled: z.boolean().default(true),
    cap_per_instance: z.number().int().min(1).max(20).default(3),
    interval_min: z.number().min(1).max(240).default(5),
    claim_hours: z.number().min(0.25).max(48).default(2),
    live_repro_skill: z.string().optional(),
    /** Search qualifiers for the triage queue, used instead of labels.needs_triage. */
    queue,
  })
  .prefault({});

const Implementation = z
  .object({
    enabled: z.boolean().default(true),
    cap_per_instance: z.number().int().min(1).max(20).default(3),
    interval_min: z.number().min(1).max(240).default(5),
    /** Allow staged delivery (several PRs one after another) when a ticket explicitly asks for it. */
    slices: z.boolean().default(true),
    /** Search qualifiers for the implementation queue, used instead of labels.ready. */
    queue,
    /** never: build without waiting; always: post a proposal and wait for approval on every ticket. A spec can still ask for approval. */
    approval: z.enum(["never", "always"]).default("never"),
  })
  .prefault({});

const PullRequests = z
  .object({
    enabled: z.boolean().default(true),
    interval_min: z.number().min(1).max(240).default(5),
    creator_grace_min: z.number().min(0).max(240).default(10),
    release: z
      .object({
        batch_marker: z.string().min(1),
        releases_on: z.enum(["merge_to_default"]),
      })
      .optional(),
    merge_order: z.array(short).default([]),
    /** together: a ticket's PRs (across repos) merge as one group, only when all are ready; independent: each on its own. */
    ticket_prs: z.enum(["together", "independent"]).default("together"),
  })
  .prefault({});

const ReleaseNotes = z.object({
  channel: z.enum(["discord"]),
  workflow: z.string().default("nightshift-release-note.yml"),
  secret: z.string().regex(/^[A-Z][A-Z0-9_]*$/).default("NIGHTSHIFT_DISCORD_WEBHOOK"),
  voice: z.string().default(""),
});

export const ProjectConfigSchema = z
  .object({
    version: z.literal(1),
    name: z.string().min(1),
    repos: z.array(Repo).min(1),
    labels: Labels,
    jobs: z
      .object({ triage: Triage, implementation: Implementation, pull_requests: PullRequests })
      .prefault({}),
    release_notes: ReleaseNotes.optional(),
    rules: z.string().default(""),
    plugins: z.array(z.string().regex(/^[a-z0-9_-]+$/)).default([]),
    docs_to_read: z.array(z.string()).default([]),
    never_edit: z.array(z.string()).default([]),
  })
  .superRefine((cfg, ctx) => {
    const defaults = cfg.repos.filter((r) => r.default);
    if (defaults.length !== 1) {
      ctx.addIssue({ code: "custom", path: ["repos"], message: "exactly one repo must have default: true" });
    }
    const shorts = new Set<string>();
    for (const [i, r] of cfg.repos.entries()) {
      if (shorts.has(r.short)) {
        ctx.addIssue({ code: "custom", path: ["repos", i, "short"], message: `duplicate short name ${r.short}` });
      }
      shorts.add(r.short);
    }
    // Each repo gets a folder named after it in a run's session folder, so names must differ.
    const names = new Set<string>();
    for (const [i, r] of cfg.repos.entries()) {
      const name = (r.repo.split("/")[1] ?? r.repo).toLowerCase();
      if (names.has(name)) ctx.addIssue({ code: "custom", path: ["repos", i, "repo"], message: `two repos are named ${name}; session folders need distinct names` });
      names.add(name);
    }
    for (const [i, r] of cfg.repos.entries()) {
      const parent = r.checkout?.split(":")[0];
      if (parent && (!shorts.has(parent) || parent === r.short)) {
        ctx.addIssue({ code: "custom", path: ["repos", i, "checkout"], message: `unknown repo ${parent}` });
      }
    }
    for (const [i, r] of cfg.repos.entries()) {
      const L = { ...cfg.labels, ...r.labels };
      const where = cfg.repos.length > 1 ? ` for ${r.short}` : "";
      if (cfg.jobs.triage.enabled && !L.needs_triage && !r.queues?.triage && !cfg.jobs.triage.queue) {
        ctx.addIssue({ code: "custom", path: ["repos", i, "queues", "triage"], message: `set labels.needs_triage or a triage queue${where}` });
      }
      if (cfg.jobs.implementation.enabled && !L.ready && !r.queues?.implementation && !cfg.jobs.implementation.queue) {
        ctx.addIssue({ code: "custom", path: ["repos", i, "queues", "implementation"], message: `set labels.ready or an implementation queue${where}` });
      }
    }
    for (const [i, s] of cfg.jobs.pull_requests.merge_order.entries()) {
      if (!shorts.has(s)) {
        ctx.addIssue({
          code: "custom",
          path: ["jobs", "pull_requests", "merge_order", i],
          message: `unknown repo ${s}`,
        });
      }
    }
  });

export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export type ParseResult =
  | { ok: true; config: ProjectConfig }
  | { ok: false; errors: string[] };

export function parseProjectConfig(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    return { ok: false, errors: [`not valid YAML: ${(e as Error).message}`] };
  }
  const result = ProjectConfigSchema.safeParse(raw);
  if (result.success) return { ok: true, config: result.data };
  return {
    ok: false,
    errors: result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
  };
}

export function defaultRepo(cfg: ProjectConfig) {
  return cfg.repos.find((r) => r.default)!;
}
