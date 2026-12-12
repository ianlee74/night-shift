import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { compareVersions, nextVersion, plainVersionProblem, prepareChangelog } from "../src/shared/release.js";

/** Sets the next release version and turns `## [Unreleased]` into its changelog section. Usage: [patch|minor|major|X.Y.Z] */
const root = path.join(import.meta.dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };
const want = process.argv[2] ?? "patch";

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

let next: string;
if (want === "patch" || want === "minor" || want === "major") next = nextVersion(pkg.version, want);
else {
  const bad = plainVersionProblem(want);
  if (bad) fail(bad);
  next = want;
}
if (compareVersions(next, pkg.version) <= 0) fail(`${next} isn't greater than the current version ${pkg.version}.`);

const file = path.join(root, "CHANGELOG.md");
const prepared = prepareChangelog(fs.readFileSync(file, "utf8"), next, new Date().toISOString().slice(0, 10));
if ("problem" in prepared) fail(prepared.problem);

const win = process.platform === "win32";
execFileSync(win ? "npm.cmd" : "npm", ["version", next, "--no-git-tag-version", "--ignore-scripts"], {
  cwd: root,
  stdio: "inherit",
  shell: win,
});
fs.writeFileSync(file, prepared.text);
console.log(`Prepared ${next}. Review CHANGELOG.md, then open and merge the PR and tag its merge commit v${next}.`);
