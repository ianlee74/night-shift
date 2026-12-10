import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { releaseTagProblem } from "../src/shared/release.js";

const root = path.join(import.meta.dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
type Step = { run?: string; uses?: string; if?: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const workflow = (f: string) => parse(read(f)) as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const steps = (w: any): Step[] => Object.values<any>(w.jobs)[0].steps;

describe("releaseTagProblem", () => {
  it("accepts a matching plain tag", () => expect(releaseTagProblem("v2.0.0", "2.0.0")).toBeNull());
  it("rejects a mismatch", () =>
    expect(releaseTagProblem("v2.0.1", "2.0.0")).toBe(
      "Tag v2.0.1 doesn't match package.json version 2.0.0. Bump package.json and tag that commit.",
    ));
  it("rejects malformed tags", () => {
    const cases: [string, string][] = [["2.0.0", "2.0.0"], ["v2.0", "2.0"], ["v02.0.0", "02.0.0"]];
    for (const [t, v] of cases) {
      expect(releaseTagProblem(t, v)).toBe("Release tags look like v1.2.3.");
    }
  });
  it("rejects prerelease and build tags", () => {
    for (const t of ["v2.0.0-beta.1", "v2.0.0+build"]) {
      expect(releaseTagProblem(t, t.slice(1))).toBe("Prerelease tags aren't released yet: use vX.Y.Z.");
    }
  });
});

describe("workflows", () => {
  it("CI runs typecheck and tests on PRs and main, on Windows", () => {
    const w = workflow(".github/workflows/ci.yml");
    expect(w.on.pull_request).toBeDefined();
    expect(w.on.push.branches).toEqual(["main"]);
    expect(w.jobs.test["runs-on"]).toMatch(/windows/);
    expect(steps(w).map((s) => s.run)).toEqual(expect.arrayContaining(["npm ci", "npm run typecheck", "npm test"]));
  });

  it("Release runs on tags and dry runs, checks the tag first and publishes only on push", () => {
    const w = workflow(".github/workflows/release.yml");
    expect(w.on.push.tags).toEqual(["v*"]);
    expect("workflow_dispatch" in w.on).toBe(true);
    expect(w.permissions.contents).toBe("write");
    const s = steps(w);
    const check = s.findIndex((x) => x.run?.includes("release:check"));
    const build = s.findIndex((x) => /electron-(vite|builder)/.test(x.run ?? ""));
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(build);
    const always = s.filter((x) => x.run?.includes("--publish always"));
    expect(always).toHaveLength(1);
    expect(always[0]!.if).toContain("== 'push'");
  });

  it("nothing else publishes", () => {
    expect(read("package.json")).not.toContain("--publish always");
    expect(read("package.json")).toContain("--publish never");
  });

  it("electron-builder publishes to GitHub Releases", () => {
    const y = parse(read("electron-builder.yml"));
    expect(y.publish.provider).toBe("github");
    expect(`${y.publish.owner}/${y.publish.repo}`).toBe("ianlee74/night-shift");
  });
});
