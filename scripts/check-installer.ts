import fs from "node:fs";
import path from "node:path";
import { listPackage } from "@electron/asar";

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

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  if (!fs.existsSync(dir)) {
    console.error(`Nothing to check: ${dir} doesn't exist. Build the installer first.`);
    process.exit(1);
  }
  const bad = problems(dir);
  if (bad.length) {
    console.error(`The build ships vendor code:\n${bad.map((b) => `  ${b}`).join("\n")}`);
    process.exit(1);
  }
  console.log("Installer check passed: no vendor SDK or program in the build.");
}
