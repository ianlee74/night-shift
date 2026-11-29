import fs from "node:fs";
import os from "node:os";
import { z } from "zod";
import { ensureAppHome, paths } from "./paths.js";

/** App settings: this machine only, never in a repo (SPEC §9.2). */

const ProjectEntry = z.object({
  /** Primary repo, owner/name. Its default branch holds .nightshift/project.yaml. */
  repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  checkout: z.string().min(1),
  /**
   * Shared checkouts of the project's other repos on this machine, by short name. A repo not
   * listed is looked for next to the primary checkout, in a folder named after the repo.
   */
  checkouts: z.record(z.string(), z.string().min(1)).default({}),
  enabled: z.boolean().default(true),
  /**
   * Run jobs (write to GitHub, start Claude runs) for this project on this machine. Off until the
   * user switches it on, so adding a project only reads.
   */
  automation: z.boolean().default(false),
  /**
   * Local project.yaml to use instead of the copy on the default branch. For trying the app before
   * the config PR has merged.
   */
  config_override: z.string().optional(),
  /** Jobs paused on this instance only (Overview › Pause). */
  paused: z.array(z.enum(["triage", "implementation", "pull_requests"])).default([]),
});

export const AppSettingsSchema = z.object({
  instance_name: z.string().regex(/^[A-Za-z0-9_.@-]{1,80}$/).optional(),
  provider: z
    .object({
      name: z.enum(["claude"]).default("claude"),
      auth: z.enum(["subscription", "api_key"]).default("subscription"),
      permission_profile: z.enum(["standard", "strict"]).default("standard"),
      machine_cap: z.number().int().min(1).max(32).default(4),
    })
    .prefault({}),
  display: z
    .object({
      theme: z.enum(["dark", "light", "system"]).default("dark"),
      notifications: z.enum(["all", "needs_you", "off"]).default("needs_you"),
    })
    .prefault({}),
  daemon: z
    .object({
      port: z.number().int().min(1024).max(65535).default(4317),
      start_at_logon: z.boolean().default(false),
      transcript_retention_days: z.number().int().min(1).max(3650).default(90),
    })
    .prefault({}),
  projects: z.array(ProjectEntry).default([]),
});

export type AppSettings = z.infer<typeof AppSettingsSchema>;
export type ProjectEntry = z.infer<typeof ProjectEntry>;

export function loadAppSettings(): AppSettings {
  const file = paths.settings();
  if (!fs.existsSync(file)) return AppSettingsSchema.parse({});
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const result = AppSettingsSchema.safeParse(raw);
  if (!result.success) {
    const msg = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`settings file ${file} is invalid: ${msg}`);
  }
  return result.data;
}

export function saveAppSettings(s: AppSettings): void {
  ensureAppHome();
  const file = paths.settings();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(AppSettingsSchema.parse(s), null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

/** Instance name used in markers: "<github login>@<host>" unless set. */
export function instanceName(s: AppSettings, login: string | undefined): string {
  if (s.instance_name) return s.instance_name;
  const host = os.hostname().replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 40);
  return `${login ?? "unknown"}@${host}`;
}
