import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { bumpDecision } from "../src/shared/release.js";

/** Decides whether a push to main gets an automatic patch bump. Writes `bump=true|false` to $GITHUB_OUTPUT. */
function arg(name: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? "") : "";
}

function versionAt(sha: string): string | null {
  if (!sha || /^0+$/.test(sha)) return null;
  try {
    const text = execFileSync("git", ["show", `${sha}:package.json`], { encoding: "utf8" });
    const v = (JSON.parse(text) as { version?: unknown }).version;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

const before = versionAt(arg("--before"));
const after = versionAt(arg("--after"));
if (after === null) {
  console.log("::error::Can't read the package.json version of this commit.");
  process.exit(1);
}
const d = bumpDecision(before, after);
if (d.kind === "error") {
  console.log(`::error::${d.message}`);
  process.exit(1);
}
console.log(d.kind === "bump" ? `Bumping: version is still ${after}.` : `Not bumping: ${d.why}.`);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `bump=${d.kind === "bump"}\n`);
