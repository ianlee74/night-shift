import fs from "node:fs";
import path from "node:path";
import { changelogSection, plainVersionProblem, releaseTagProblem } from "../src/shared/release.js";

/** Checks that a release tag (`vX.Y.Z`) is plain, matches package.json's version and has changelog notes. */
const root = path.join(import.meta.dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };
if (process.argv[2] === "--plain") {
  // The test-feed version input: plain X.Y.Z only.
  const bad = plainVersionProblem(process.argv[3] ?? "");
  if (bad) {
    console.error(bad);
    process.exit(1);
  }
  console.log(`OK: ${process.argv[3]}`);
  process.exit(0);
}
const tag = process.argv[2] ?? "";
let problem = releaseTagProblem(tag, pkg.version);
if (!problem) {
  const file = path.join(root, "CHANGELOG.md");
  const log = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  if (!changelogSection(log, pkg.version)) problem = `CHANGELOG.md has no notes for ${pkg.version}`;
}
if (problem) {
  console.error(problem);
  process.exit(1);
}
console.log(`OK: v${pkg.version}`);
