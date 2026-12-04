import fs from "node:fs";
import type { ProjectEntry } from "./appSettings.js";
import type { GitHub } from "./github.js";
import { parseProjectConfig, type ProjectConfig } from "./projectConfig.js";

export const CONFIG_PATH = ".nightshift/project.yaml";

export type LoadedProject =
  | { ok: true; entry: ProjectEntry; config: ProjectConfig; source: string }
  | { ok: false; entry: ProjectEntry; errors: string[]; source: string };

/**
 * Loads a project's shared config. The copy on the primary repo's default branch wins (SPEC §8:
 * instances reload it from there each cycle). A local `config_override` is used only when set, for
 * trying a config before its PR has merged.
 */
export async function loadProject(entry: ProjectEntry, gh: GitHub): Promise<LoadedProject> {
  let text: string | null;
  let source: string;
  if (entry.config_override) {
    source = entry.config_override;
    if (!fs.existsSync(source)) return { ok: false, entry, source, errors: ["override file not found"] };
    text = fs.readFileSync(source, "utf8");
  } else {
    const info = await gh.repo(entry.repo);
    source = `${entry.repo}@${info.default_branch}:${CONFIG_PATH}`;
    text = await gh.fileText(entry.repo, CONFIG_PATH, info.default_branch);
    if (text === null) {
      return {
        ok: false,
        entry,
        source,
        errors: [`${CONFIG_PATH} is not on the default branch yet. Set config_override to try a local copy.`],
      };
    }
  }
  const parsed = parseProjectConfig(text);
  if (!parsed.ok) return { ok: false, entry, source, errors: parsed.errors };
  if (!parsed.config.repos.some((r) => r.repo.toLowerCase() === entry.repo.toLowerCase() && r.default)) {
    return { ok: false, entry, source, errors: [`the default repo in the config is not ${entry.repo}`] };
  }
  return { ok: true, entry, config: parsed.config, source };
}
