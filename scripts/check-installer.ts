import fs from "node:fs";
import path from "node:path";
import { listPackage } from "@electron/asar";
import { parse } from "yaml";

/**
 * Fails when the built app (dist/win-unpacked) carries a vendor SDK or program: Night Shift ships
 * none (Claude Code and Codex are the user's own installs). Run after electron-builder.
 */
const root = path.join(import.meta.dirname, "..");
const dir = process.argv[2] ?? path.join(root, "dist", "win-unpacked");

export function problems(unpacked: string): string[] {
  const found: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(unpacked, p);
      if (/@anthropic-ai|@openai/.test(rel)) found.push(`${rel}: a vendor package`);
      if (e.name === "app.asar.unpacked") found.push(`${rel}: unpacked files (no native binary should ship)`);
      if (e.isDirectory()) walk(p);
      else if (/^(claude\.exe|claude|codex\.exe)$/i.test(e.name)) found.push(`${rel}: a vendor program`);
    }
  };
  walk(unpacked);
  const asar = path.join(unpacked, "resources", "app.asar");
  if (fs.existsSync(asar))
    for (const f of listPackage(asar, { isPack: false }).map((x) => x.replace(/\\/g, "/")))
      if (/node_modules\/(@anthropic-ai|@openai)\//.test(f)) {
        found.push(`app.asar: ${f}`);
        break;
      }
  return found;
}

/** Problems with resources/app-update.yml (the update feed), which the updater reads. */
export function updateFeedProblems(unpacked: string, publisher?: string): string[] {
  const file = path.join(unpacked, "resources", "app-update.yml");
  if (!fs.existsSync(file)) return ["resources/app-update.yml is missing: installed apps couldn't update"];
  const y = (parse(fs.readFileSync(file, "utf8")) ?? {}) as Record<string, unknown>;
  const found: string[] = [];
  if (!y.owner || !y.repo) found.push("resources/app-update.yml has no owner/repo");
  if (publisher) {
    const names = ([] as unknown[]).concat(y.publisherName ?? []);
    if (!names.includes(publisher)) found.push(`resources/app-update.yml publisherName isn't "${publisher}"`);
  }
  return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  if (!fs.existsSync(dir)) {
    console.error(`Nothing to check: ${dir} doesn't exist. Build the installer first.`);
    process.exit(1);
  }
  const bad = [...problems(dir), ...updateFeedProblems(dir, process.env.SIGN_PUBLISHER || undefined)];
  if (bad.length) {
    console.error(`Installer check failed:\n${bad.map((b) => `  ${b}`).join("\n")}`);
    process.exit(1);
  }
  console.log("Installer check passed: no vendor SDK or program, and the update feed is set.");
}
