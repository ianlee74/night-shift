import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { candidateAssetsProblem, candidateVersion } from "../src/shared/release.js";

/**
 * Publish (.github/workflows/publish.yml).
 * No argument: the version the finished Release now run (RUN_ID, built from SOURCE_SHA) built, written as
 * `version=` to $GITHUB_OUTPUT; "" when it built none or main has moved on. Needs GH_TOKEN, GITHUB_REPOSITORY.
 * `assets <dir>`: fails unless <dir> holds the installer, its blockmap and a latest.yml for VERSION.
 */
if (process.argv[2] === "assets") {
  const dir = process.argv[3] ?? "packages";
  const version = process.env.VERSION ?? "";
  const problem = candidateAssetsProblem(version, fs.readdirSync(dir), fs.readFileSync(path.join(dir, "latest.yml"), "utf8"));
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  console.log(`Installer files OK for ${version}`);
} else {
  const { GITHUB_REPOSITORY, RUN_ID, SOURCE_SHA, GITHUB_OUTPUT } = process.env;
  // Asks for the branch, not its commit: a commit's answer carries its diff, which can pass execFileSync's 1 MB default.
  const api = <T>(route: string): T =>
    JSON.parse(
      execFileSync("gh", ["api", `repos/${GITHUB_REPOSITORY}/${route}`], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }),
    ) as T;
  const version = candidateVersion(
    SOURCE_SHA ?? "",
    api<{ object: { sha: string } }>("git/ref/heads/main").object.sha,
    api<{ artifacts: { name: string; expired: boolean }[] }>(`actions/runs/${RUN_ID}/artifacts`).artifacts,
  );
  console.log(version ? `Releasing ${version}` : "No release needed, or a newer main revision superseded this one");
  if (GITHUB_OUTPUT) fs.appendFileSync(GITHUB_OUTPUT, `version=${version}\n`);
}
