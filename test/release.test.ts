import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  candidateAssetsProblem,
  candidateVersion,
  collectChanges,
  compareVersions,
  nextVersion,
  plainVersionProblem,
  plannedVersion,
  releaseLevel,
  type PullRequestRef,
} from "../src/shared/release.js";

const root = path.join(import.meta.dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
type Step = { name?: string; run?: string; uses?: string; if?: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const workflow = (f: string) => parse(read(f)) as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const steps = (w: any): Step[] => Object.values<any>(w.jobs).flatMap((j) => j.steps ?? []);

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
  it("package.json has a plain version", () => {
    expect(plainVersionProblem(JSON.parse(read("package.json")).version as string)).toBeNull();
  });
});

describe("plainVersionProblem", () => {
  it("accepts plain X.Y.Z", () => expect(plainVersionProblem("1.99.0")).toBeNull());
  it("rejects anything else", () => {
    for (const v of ["", "v1.99.0", "1.99", "1.99.0-beta.1", "01.0.0"]) expect(plainVersionProblem(v), v).not.toBeNull();
  });
});

describe("automatic release plan", () => {
  it("releaseLevel: plain titles are patches, conventional prefixes and labels decide the rest", () => {
    expect(releaseLevel({ title: "Show the reference number in the list" })).toBe("patch");
    expect(releaseLevel({ title: "fix: a crash" })).toBe("patch");
    expect(releaseLevel({ title: "feat(ui): project icons" })).toBe("minor");
    expect(releaseLevel({ title: "feat!: new file format" })).toBe("major");
    expect(releaseLevel({ title: "refactor: tidy", body: "x\nBREAKING CHANGE: gone" })).toBe("major");
    for (const t of ["docs: guide", "chore: deps", "test: more", "ci: faster", "build: icons"]) {
      expect(releaseLevel({ title: t }), t).toBe("none");
    }
    expect(releaseLevel({ title: "Speed up CI", labels: ["release:none"] })).toBe("none");
    expect(releaseLevel({ title: "docs: guide", labels: ["release:minor", "bug"] })).toBe("minor");
    expect(() => releaseLevel({ title: "x", labels: ["release:minor", "release:major"] })).toThrow(/Conflicting/);
  });
  it("plannedVersion takes the highest bump since the tag, or none", () => {
    expect(plannedVersion("v2.0.0", [])).toBe("");
    expect(plannedVersion("v2.0.0", [{ title: "docs: x" }])).toBe("");
    expect(plannedVersion("v2.0.0", [{ title: "docs: x" }, { title: "Fix a thing" }])).toBe("2.0.1");
    expect(plannedVersion("v2.0.3", [{ title: "Fix" }, { title: "feat: y" }])).toBe("2.1.0");
    expect(plannedVersion("v2.0.3", [{ title: "Fix", labels: ["release:major"] }])).toBe("3.0.0");
    expect(() => plannedVersion("2.0.0", [])).toThrow();
    expect(() => plannedVersion("v2.0.0-beta.1", [])).toThrow();
  });
  it("collectChanges counts each merged PR into main once and keeps direct commits", () => {
    const pr = (number: number, extra: Partial<PullRequestRef> = {}): PullRequestRef => ({
      number,
      title: `PR ${number}`,
      body: null,
      merged_at: "2026-12-14",
      base: { ref: "main" },
      labels: [{ name: "release:minor" }],
      ...extra,
    });
    const pulls: Record<string, PullRequestRef[]> = {
      a: [pr(7)],
      b: [pr(7)],
      c: [pr(8, { merged_at: null }), pr(9, { base: { ref: "dev" } })],
    };
    const changes = collectChanges(
      [
        { sha: "a", message: "Merge pull request #7" },
        { sha: "b", message: "Merge again" },
        { sha: "c", message: "Hotfix\n\nBREAKING CHANGE: x" },
      ],
      (c) => pulls[c.sha] ?? [],
    );
    expect(changes).toEqual([
      { title: "PR 7", body: "", labels: ["release:minor"] },
      { title: "Hotfix", body: "\nBREAKING CHANGE: x" },
    ]);
  });
  it("candidateVersion releases only main's head and checks the artifact", () => {
    const art = [{ name: "night-shift-installer-2.0.1" }];
    expect(candidateVersion("s", "s", art)).toBe("2.0.1");
    expect(candidateVersion("s", "newer", art)).toBe("");
    expect(candidateVersion("s", "s", [])).toBe("");
    expect(candidateVersion("s", "s", [{ name: "night-shift-installer-2.0.1", expired: true }])).toBe("");
    expect(() => candidateVersion("s", "s", [...art, { name: "night-shift-installer-2.0.2" }])).toThrow();
    expect(() => candidateVersion("s", "s", [{ name: "night-shift-installer-abc123" }])).toThrow();
  });
  it("candidateAssetsProblem checks latest.yml against the files", () => {
    const exe = "Night-Shift-Setup-2.0.1.exe";
    const yml = `version: 2.0.1\nfiles:\n  - url: ${exe}\n    sha512: x\npath: ${exe}\nsha512: x\n`;
    const files = [exe, `${exe}.blockmap`, "latest.yml"];
    expect(candidateAssetsProblem("2.0.1", files, yml)).toBeNull();
    expect(candidateAssetsProblem("2.0.2", files, yml)).toMatch(/isn't for 2.0.2/);
    expect(candidateAssetsProblem("2.0.1", [exe, "latest.yml"], yml)).toMatch(/blockmap/);
    expect(candidateAssetsProblem("2.0.1", files, yml.replace(/path: .*/, ""))).toMatch(/no path/);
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

  it("Release now plans on every push to main, waits 30 quiet minutes, rechecks, then builds a candidate", () => {
    const w = workflow(".github/workflows/release-now.yml");
    expect(w.on.push.branches).toEqual(["main"]);
    expect("workflow_dispatch" in w.on).toBe(true);
    expect(w.on.push.tags).toBeUndefined();
    expect(w.concurrency["cancel-in-progress"]).toBe(true);
    expect(w.permissions.contents).toBe("read");
    const s: Step[] = w.jobs.plan.steps;
    const plan = s.findIndex((x) => x.run?.includes("release:plan"));
    const wait = s.findIndex((x) => x.run === "sleep 1800");
    const recheck = s.findIndex((x, i) => i > wait && x.run?.includes("release:plan"));
    expect(plan).toBeGreaterThanOrEqual(0);
    expect(wait).toBeGreaterThan(plan);
    expect(recheck).toBeGreaterThan(wait);
    expect(s[wait]!.if).toContain("workflow_dispatch");
    expect(w.jobs.plan.outputs.version).toContain("steps.final.outputs.version");
    expect(w.jobs.candidate.uses).toBe("./.github/workflows/build.yml");
    expect(w.jobs.candidate.with).toEqual({ target: "candidate", version: "${{ needs.plan.outputs.version }}" });
    expect(JSON.stringify(w)).not.toMatch(/gh release|git push|"contents":"write"/);
    expect(w.jobs.candidate.permissions).toEqual({ contents: "read", "id-token": "write" });
  });

  it("Build checks, signs once signing is set up, smoke tests and never publishes", () => {
    const w = workflow(".github/workflows/build.yml");
    expect(Object.keys(w.on)).toEqual(["workflow_call"]);
    const job = w.jobs.build;
    const first = w.jobs.prepare;
    expect(job.environment).toBe("release");
    // Install scripts and tests run where nothing can be signed; the job that signs runs neither.
    expect(w.permissions).toEqual({ contents: "read" });
    expect(first.permissions).toEqual({ contents: "read" });
    expect(first.environment).toBeUndefined();
    expect(job.needs).toBe("prepare");
    expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
    expect((first.steps as Step[]).some((x) => x.run === "npm ci")).toBe(true);
    expect((job.steps as Step[]).map((x) => x.run ?? "").filter((r) => /npm (ci|install|test)|vitest/.test(r))).toEqual(["npm ci --ignore-scripts"]);
    const s: Step[] = [...first.steps, ...job.steps];
    const given = (first.steps as any[]).find((x) => x.uses?.startsWith("actions/upload-artifact@"));
    const taken = (job.steps as any[]).find((x) => x.uses?.startsWith("actions/download-artifact@"));
    expect(taken.with).toEqual({ name: given.with.name, path: given.with.path });
    const node = s.find((x) => x.uses?.startsWith("actions/setup-node@")) as any;
    expect(node.with.cache).toBeUndefined();
    const at = (re: RegExp) => s.findIndex((x) => re.test(x.run ?? ""));
    expect(at(/npm version "\$VERSION"/)).toBeLessThan(at(/electron-vite build/));
    expect(at(/npm run typecheck/)).toBeLessThan(at(/electron-builder/));
    expect(at(/npm test/)).toBeLessThan(at(/electron-builder/));
    const build = s.find((x) => x.run?.includes("electron-builder"))!;
    expect(build.run).toContain("--publish never");
    expect(build.run).toContain("forceCodeSigning=true");
    expect(build.run).toContain("azureSignOptions.publisherName");
    expect(build.run).toContain('if [ "$SIGNED" = "true" ]');
    // dry-run always signs, unsigned never; a candidate and test-feed sign once any SIGN_* variable is set
    const signed = w.env.SIGNED as string;
    expect(signed).toContain("inputs.target == 'dry-run'");
    expect(signed).toContain("inputs.target != 'unsigned'");
    for (const v of ["SIGN_ENDPOINT", "SIGN_ACCOUNT", "SIGN_PROFILE", "SIGN_PUBLISHER"]) expect(signed).toContain(`vars.${v} != ''`);
    for (const name of ["Check signing is set up", "Sign in to Azure", "Check the signatures"]) {
      expect(s.find((x) => x.name === name)?.if, name).toBe("env.SIGNED == 'true'");
    }
    expect(at(/release:smoke/)).toBeGreaterThan(at(/electron-builder/));
    const upload = (job.steps as any[]).find((x) => x.uses?.startsWith("actions/upload-artifact@"));
    expect(upload.with.name).toBe("night-shift-installer-${{ inputs.version || github.sha }}");
    expect(JSON.stringify(w)).not.toMatch(/gh release|GH_TOKEN|secrets\./);
  });

  it("Release (manual) offers dry-run, unsigned and test-feed, and only test-feed uploads", () => {
    const w = workflow(".github/workflows/release.yml");
    expect(Object.keys(w.on)).toEqual(["workflow_dispatch"]);
    expect(w.on.workflow_dispatch.inputs.target.options).toEqual(["dry-run", "unsigned", "test-feed"]);
    expect(w.jobs.build.uses).toBe("./.github/workflows/build.yml");
    expect(w.jobs["test-feed"].if).toBe("inputs.target == 'test-feed'");
    const up = (w.jobs["test-feed"].steps as Step[]).find((x) => x.run?.includes("gh release create"))!;
    expect(up.run).toContain("--repo ianlee74/night-shift-test-feed");
  });

  it("Publish releases a finished candidate only if main hasn't moved, after committing its version", () => {
    const w = workflow(".github/workflows/publish.yml");
    expect(w.on.workflow_run.workflows).toEqual(["Release now"]);
    expect(w.on.workflow_run.branches).toEqual(["main"]);
    expect(w.concurrency["cancel-in-progress"]).toBe(false);
    const job = w.jobs.publish;
    expect(job.if).toContain("conclusion == 'success'");
    expect(job.if).toContain("head_repository.full_name == github.repository");
    expect(job.permissions).toEqual({ actions: "read", contents: "write" });
    const s: Step[] = job.steps;
    const find = s.findIndex((x) => x.run?.includes("release:candidate") && !x.run.includes("assets"));
    const assets = s.findIndex((x) => x.run?.includes("release:candidate -- assets"));
    const create = s.findIndex((x) => x.run?.includes("gh release create"));
    expect(find).toBeGreaterThanOrEqual(0);
    expect(assets).toBeGreaterThan(find);
    expect(create).toBeGreaterThan(assets);
    const run = s[create]!.run!;
    expect(run).toContain('!= "$SOURCE_SHA"');
    expect(run.indexOf("git push origin HEAD:main")).toBeLessThan(run.indexOf("gh release create"));
    expect(run).toContain("--no-git-tag-version");
    expect(run).toContain("[skip ci]");
    expect(run).toContain("--generate-notes");
    expect(s.findIndex((x) => x.name === "Check the release")).toBeGreaterThan(create);
    expect(JSON.stringify(w)).not.toMatch(/--publish always|electron-builder/);
  });

  it("only Publish creates releases or pushes to main", () => {
    for (const f of fs.readdirSync(path.join(root, ".github/workflows")).filter((n) => /\.ya?ml$/.test(n))) {
      const text = read(`.github/workflows/${f}`);
      if (f !== "publish.yml") expect(text, f).not.toContain("HEAD:main");
      if (f !== "publish.yml" && f !== "release.yml") expect(text, f).not.toContain("gh release create");
    }
  });

  it("GH_TOKEN is only on steps that talk to GitHub", () => {
    for (const f of ["release-now.yml", "build.yml", "release.yml", "publish.yml"]) {
      for (const x of steps(workflow(`.github/workflows/${f}`)) as any[]) {
        if (x.env?.GH_TOKEN) expect(x.run, `${f}: ${x.name}`).toMatch(/gh release|gh workflow run|release:(plan|candidate)/);
      }
    }
  });

  it("every action is pinned to a commit SHA", () => {
    for (const f of fs.readdirSync(path.join(root, ".github/workflows")).filter((n) => /\.ya?ml$/.test(n))) {
      for (const s of steps(workflow(`.github/workflows/${f}`))) {
        if (s.uses) expect(s.uses, `${f}: ${s.uses}`).toMatch(/@[0-9a-f]{40}$/);
      }
    }
  });

  it("Publish submits to winget only after a published release", () => {
    const w = workflow(".github/workflows/publish.yml");
    const job = w.jobs.winget;
    expect(job.needs).toContain("publish");
    expect(job.if).toContain("needs.publish.outputs.version != ''");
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
