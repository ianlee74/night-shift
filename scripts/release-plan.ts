import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { collectChanges, plannedVersion, type PullRequestRef } from "../src/shared/release.js";

/**
 * Release now (.github/workflows/release-now.yml): the version the changes merged to main since the
 * latest GitHub Release add up to, written as `version=` to $GITHUB_OUTPUT ("" for no release).
 * Needs GH_TOKEN and GITHUB_REPOSITORY, and a full clone with tags.
 */
const run = (bin: string, ...args: string[]) =>
  execFileSync(bin, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
const api = <T>(route: string): T => JSON.parse(run("gh", "api", `repos/${process.env.GITHUB_REPOSITORY}/${route}`)) as T;

const tag = api<{ tag_name: string }>("releases/latest").tag_name;
// Throws (and fails the run) if the latest release isn't on main's history.
run("git", "merge-base", "--is-ancestor", tag, "HEAD");
const history = run("git", "rev-list", "--first-parent", `${tag}..HEAD`);
const commits = history
  ? history.split("\n").map((sha) => ({ sha, message: run("git", "show", "-s", "--format=%B", sha) }))
  : [];
const changes = collectChanges(commits, (c) => api<PullRequestRef[]>(`commits/${c.sha}/pulls`));
const version = plannedVersion(tag, changes);
console.log(`Published: ${tag}. Changes: ${changes.length}. Next: ${version || "no release"}.`);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
