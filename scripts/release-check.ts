import fs from "node:fs";
import path from "node:path";
import { releaseTagProblem } from "../src/shared/release.js";

/** Checks that a release tag (`vX.Y.Z`) is plain and matches package.json's version. */
const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string };
const tag = process.argv[2] ?? "";
const problem = releaseTagProblem(tag, pkg.version);
if (problem) {
  console.error(problem);
  process.exit(1);
}
console.log(`OK: v${pkg.version}`);
