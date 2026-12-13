import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  bumpDecision,
  changelogSection,
  compareVersions,
  latestReleasedVersion,
  nextVersion,
  plainVersionProblem,
  prepareChangelog,
  releaseTagProblem,
} from "../src/shared/release.js";

const root = path.join(import.meta.dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
type Step = { name?: string; run?: string; uses?: string; if?: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const workflow = (f: string) => parse(read(f)) as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const steps = (w: any): Step[] => Object.values<any>(w.jobs).flatMap((j) => j.steps ?? []);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const firstJobSteps = (w: any): Step[] => Object.values<any>(w.jobs)[0].steps;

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

describe("changelogSection", () => {
  const log = "# Changelog\n\n## [2.0.1] - 2026-02-01\n\nFixed it.\n\n## [2.0.0]\n\nFirst.\n- a\n\n## [1.0.0]\n\nOld.\n\n## [3.0.0]\n";
  it("finds a section, with or without a date, and stops at the next heading", () => {
    expect(changelogSection(log, "2.0.0")).toBe("First.\n- a");
    expect(changelogSection(log, "2.0.1")).toBe("Fixed it.");
  });
  it("returns null for a missing section and empty for an empty one", () => {
    expect(changelogSection(log, "9.9.9")).toBeNull();
    expect(changelogSection(log, "3.0.0")).toBe("");
  });
  it("has an Unreleased section and no released version newer than package.json", () => {
    const v = JSON.parse(read("package.json")).version as string;
    const log = read("CHANGELOG.md");
    expect(log).toMatch(/^## \[Unreleased\]/m);
    expect(plainVersionProblem(v)).toBeNull();
    expect(compareVersions(latestReleasedVersion(log)!, v)).toBeLessThanOrEqual(0);
  });
});

describe("versions", () => {
  it("compareVersions orders plain versions and throws on others", () => {
    expect(compareVersions("2.0.10", "2.0.9")).toBe(1);
    expect(compareVersions("2.0.0", "2.0.0")).toBe(0);
    expect(compareVersions("1.9.9", "2.0.0")).toBe(-1);
    expect(() => compareVersions("v2.0.0", "2.0.0")).toThrow();
    expect(() => compareVersions("2.0", "2.0.0")).toThrow();
  });
  it("nextVersion", () => {
    expect(nextVersion("2.0.9", "patch")).toBe("2.0.10");
    expect(nextVersion("2.3.4", "minor")).toBe("2.4.0");
    expect(nextVersion("2.3.4", "major")).toBe("3.0.0");
  });
  it("bumpDecision", () => {
    expect(bumpDecision("2.0.0", "2.0.0")).toEqual({ kind: "bump" });
    expect(bumpDecision(null, "2.0.0").kind).toBe("skip");
    expect(bumpDecision("2.0.0", "2.1.0").kind).toBe("skip");
    expect(bumpDecision("2.0.5", "2.0.1")).toEqual({
      kind: "error",
      message: "package.json went from 2.0.5 to 2.0.1. Versions must only go up (updater, winget).",
    });
    expect(bumpDecision("2.0.0", "2.0.0-dev.1")).toEqual({
      kind: "error",
      message: "package.json version must be plain X.Y.Z on main.",
    });
  });
  it("prepareChangelog renames Unreleased and adds a new one", () => {
    const log = "# Changelog\n\n## [Unreleased]\n\n- Did a thing.\n\n## [2.0.0]\n\nFirst.\n";
    const r = prepareChangelog(log, "2.0.1", "2026-12-12");
    if (!("text" in r)) throw new Error("expected text");
    expect(r.text).toContain("## [Unreleased]\n\n## [2.0.1] - 2026-12-12\n\n- Did a thing.");
    expect(changelogSection(r.text, "2.0.1")).toBe("- Did a thing.");
    expect(changelogSection(r.text, "Unreleased")).toBe("");
  });
  it("prepareChangelog reports a missing or empty Unreleased", () => {
    expect(prepareChangelog("# C\n\n## [2.0.0]\n\nx\n", "2.0.1", "d")).toHaveProperty("problem");
    expect(prepareChangelog("# C\n\n## [Unreleased]\n\n## [2.0.0]\n\nx\n", "2.0.1", "d")).toHaveProperty("problem");
  });
  it("latestReleasedVersion skips Unreleased", () => {
    expect(latestReleasedVersion("## [Unreleased]\n\n## [2.0.1] - d\n\n## [2.0.0]\n")).toBe("2.0.1");
    expect(latestReleasedVersion("## [Unreleased]\n")).toBeNull();
  });
});

describe("plainVersionProblem", () => {
  it("accepts plain X.Y.Z", () => expect(plainVersionProblem("1.99.0")).toBeNull());
  it("rejects anything else", () => {
    for (const v of ["", "v1.99.0", "1.99", "1.99.0-beta.1", "01.0.0"]) expect(plainVersionProblem(v), v).not.toBeNull();
  });
});

describe("workflows", () => {
  it("CI runs typecheck and the test shards on PRs and main, on Windows, behind one required check", () => {
    const w = workflow(".github/workflows/ci.yml");
    expect(w.on.pull_request).toBeDefined();
    expect(w.on.push.branches).toEqual(["main"]);
    expect(w.jobs.typecheck["runs-on"]).toMatch(/windows/);
    expect(w.jobs.tests["runs-on"]).toMatch(/windows/);
    const shards: number[] = w.jobs.tests.strategy.matrix.shard;
    expect(steps(w).map((s) => s.run)).toEqual(expect.arrayContaining(["npm ci", "npm run typecheck", `npm test -- --shard=\${{ matrix.shard }}/${shards.length}`]));
    // main's ruleset requires the check "test": it must wait for every job and fail if any did.
    expect(w.jobs.test.needs).toEqual(["typecheck", "tests"]);
    expect(w.jobs.test.if).toBe("always()");
  });

  it("Release runs on tags and dry runs, checks the tag first and publishes only on push", () => {
    const w = workflow(".github/workflows/release.yml");
    expect(w.on.push.tags).toEqual(["v*"]);
    expect("workflow_dispatch" in w.on).toBe(true);
    expect(w.permissions.contents).toBe("write");
    const s = firstJobSteps(w);
    const check = s.findIndex((x) => x.run?.includes("release:check"));
    const build = s.findIndex((x) => /electron-(vite|builder)/.test(x.run ?? ""));
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(build);
    expect(s.filter((x) => x.run?.includes("--publish always"))).toHaveLength(0);
    const create = s.filter((x) => x.run?.includes("gh release create") && x.if?.includes("== 'push'"));
    expect(create).toHaveLength(1);
    const at = s.indexOf(create[0]!);
    expect(at).toBeGreaterThan(s.findIndex((x) => x.run?.includes("release:signatures")));
    expect(at).toBeGreaterThan(s.findIndex((x) => x.run?.includes("release:smoke")));
  });

  it("Release signs once signing is set up, is scoped to the release environment and keeps no npm cache", () => {
    const w = workflow(".github/workflows/release.yml");
    const job = Object.values<any>(w.jobs)[0];
    expect(job.environment).toBe("release");
    expect(w.permissions["id-token"]).toBe("write");
    const s = firstJobSteps(w);
    const node = s.find((x) => x.uses?.startsWith("actions/setup-node@")) as any;
    expect(node.with.cache).toBeUndefined();
    const build = s.find((x) => x.run?.includes("electron-builder"))!;
    expect(build.run).toContain("forceCodeSigning=true");
    expect(build.run).toContain("azureSignOptions.publisherName");
    expect(build.run).toContain('if [ "$SIGNED" = "true" ]');
    // dry-run always signs, unsigned never; a tag push signs once any SIGN_* variable is set
    const signed = job.env.SIGNED as string;
    expect(signed).toContain("inputs.target == 'dry-run'");
    expect(signed).toContain("inputs.target != 'unsigned'");
    for (const v of ["SIGN_ENDPOINT", "SIGN_ACCOUNT", "SIGN_PROFILE", "SIGN_PUBLISHER"]) expect(signed).toContain(`vars.${v} != ''`);
    for (const name of ["Check signing is set up", "Sign in to Azure", "Check the signatures"]) {
      expect(s.find((x) => x.name === name)?.if, name).toBe("env.SIGNED == 'true'");
    }
    expect(w.on.workflow_dispatch.inputs.target.options).toEqual(["dry-run", "unsigned", "test-feed"]);
    // GH_TOKEN only on the steps that upload, check or start a workflow
    for (const x of steps(w) as any[]) if (x.env?.GH_TOKEN) expect(x.run).toMatch(/gh release|gh workflow run/);
  });

  it("Version bumps on main only and never tags or releases", () => {
    const w = workflow(".github/workflows/version.yml");
    expect(w.on.push.branches).toEqual(["main"]);
    expect(w.on.pull_request).toBeUndefined();
    expect(w.on.push.tags).toBeUndefined();
    expect(w.permissions.contents).toBe("read");
    const job = Object.values<any>(w.jobs)[0];
    expect(job.permissions.contents).toBe("write");
    expect(JSON.stringify(w)).not.toMatch(/id-token|"environment"|"actions":"write"/);
    const run = steps(w).map((s) => s.run ?? "").join("\n");
    for (const s of ["--no-git-tag-version", "--ignore-scripts", "HEAD:main"]) expect(run).toContain(s);
    for (const s of ["git tag", "gh release", "--tags", "--follow-tags", "secrets."]) {
      expect(JSON.stringify(w)).not.toContain(s);
    }
  });

  it("every action is pinned to a commit SHA", () => {
    for (const f of fs.readdirSync(path.join(root, ".github/workflows")).filter((n) => /\.ya?ml$/.test(n))) {
      for (const s of steps(workflow(`.github/workflows/${f}`))) {
        if (s.uses) expect(s.uses, `${f}: ${s.uses}`).toMatch(/@[0-9a-f]{40}$/);
      }
    }
  });

  it("Release submits to winget only after a published release", () => {
    const w = workflow(".github/workflows/release.yml");
    const job = w.jobs.winget;
    expect(job.needs).toContain("release");
    expect(job.if).toContain("github.event_name == 'push'");
    expect(job.if).toContain("vars.WINGET_PACKAGE_ID");
    expect(job.environment).toBe("release");
    for (const [name, j] of Object.entries<any>(w.jobs)) {
      if (name !== "winget") expect(JSON.stringify(j), name).not.toContain("secrets.WINGET_TOKEN");
    }
    expect(JSON.stringify(job)).toContain("secrets.WINGET_TOKEN");
    const run = (job.steps as Step[]).map((x) => x.run ?? "").join("\n");
    expect(run).toContain("Get-FileHash -Algorithm SHA256");
    expect(run).toMatch(/\$expected = '[0-9A-Fa-f]{64}'/);
    expect(run).not.toContain("aka.ms/wingetcreate/latest");
    expect(run).toMatch(/microsoft\/winget-create\/releases\/download\/v\d+(\.\d+)+\/wingetcreate\.exe/);
    expect(JSON.stringify(job)).not.toContain("actions/checkout");
    expect(run).not.toMatch(/\bnpm\b/);
  });

  it("Dependabot keeps the actions fresh", () => {
    const d = parse(read(".github/dependabot.yml"));
    expect(d.updates.map((u: any) => u["package-ecosystem"])).toContain("github-actions");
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
