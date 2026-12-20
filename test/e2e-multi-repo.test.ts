import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import github from "../src/connectors/github.js";
import { ProjectConfig } from "../src/core/config.js";
import { setGitHubFactoryForTests } from "../src/github/client.js";
import { defineProvider, type ProviderRunRequest } from "../src/sdk/index.js";
import { FakeGitHub } from "./github/fakes.js";
import { disposeHarness, git, makeHarness, makeRepo } from "./helpers/e2e-harness.js";

/**
 * The SDLC samples on an issue whose change is in another of the project's repos: real git, the real
 * GitHub connector over an in-memory GitHub, and a fake AI that calls add_repo as a real one would.
 */

let gh: FakeGitHub;
type Run = (req: ProviderRunRequest, add: (repo: string) => Promise<string>) => Promise<string>;
let onRun: Run;
let prompts: string[];

beforeEach(() => {
  gh = new FakeGitHub("bot");
  gh.prDefaults = { mergeable: "MERGEABLE", checks: "SUCCESS" };
  // As GitHub answers when a pull request can merge at once.
  gh.autoMergeError = "Pull request is in clean status";
  setGitHubFactoryForTests(() => gh.asGitHub());
  prompts = [];
});
afterEach(() => {
  setGitHubFactoryForTests(null);
  disposeHarness();
});

const commit = (dir: string, file: string, text: string, message: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
};
const treeIn = (said: string) => /ready at (.+?), on/.exec(said)![1]!;
const HOME = "org/game";
const OTHER = "org/content";
const B = "sdlc/issue-12";

async function setup(labels: string[]) {
  let t: ReturnType<typeof makeHarness>;
  const ai = defineProvider({
    kind: "provider",
    type: "fake-ai",
    title: "Fake AI",
    create: () => ({
      ask: async () => ({ value: {} }),
      run: async (req) => {
        prompts.push(req.prompt);
        const token = req.mcpServers.nightshift?.env?.NIGHT_SHIFT_BRIDGE_TOKEN;
        return { text: await onRun(req, async (repo) => String(await t.e.bridges.call(token, "add_repo", { repo }))), sessionId: req.sessionId };
      },
    }),
  });
  t = makeHarness([github, ai]);
  const game = makeRepo(t.home, "game");
  const content = makeRepo(t.home, "content");
  await t.call("provider.put", { config: { id: "ai", name: "AI", type: "fake-ai", config: {}, isDefault: true } });
  await t.call("connector.put", { config: { id: "github", name: "GitHub", type: "github", config: {}, enabled: true } });
  t.s.putConfig(
    "project",
    ProjectConfig.parse({
      id: "p",
      name: "Game",
      workspace: { repos: [["org/game", game.checkout], ["org/content", content.checkout]].map(([repo, p]) => ({ connector: "github", repo, access: "merge", path: p, defaultBranch: "main" })), worktrees: { where: "folder", folder: path.join(t.home, "wt") } },
    }),
  );
  gh.addIssue(HOME, 12, { title: "Kibble is refused", labels });
  // What SDLC 2 left: the spec on the shared branch, and its draft pull request.
  git(game.checkout, "checkout", "-qb", B);
  commit(game.checkout, "docs/specs/12/spec.md", "Fix it in org/content\n", "Spec for #12");
  git(game.checkout, "push", "-q", "origin", B);
  git(game.checkout, "checkout", "-q", "main");
  gh.addPR({ repo: HOME, number: 40, title: "#12: Kibble is refused", headRefName: B, baseRefName: "main", isDraft: true, body: `Closes ${HOME}#12`, mergeable: "MERGEABLE", checks: "SUCCESS" });
  const add = async (id: string) => {
    await t.call("example.add", { id, answers: { github: "github", repo: HOME, checkout: game.checkout }, project: "p" });
    t.s.putConfig("pipeline", { ...(t.s.getConfig("pipeline", id) as object), running: true } as never);
  };
  const has = (r: { origin: string }, branch: string) => git(r.origin, "branch", "--list", branch) !== "";
  const pr = (repo: string) => gh.prs.filter((p) => p.repo === repo).at(-1)!;
  const questions = () => t.s.listNeeds({ open: true }).map((n) => n.question);
  return { ...t, game, content, add, has, pr, questions };
}

/** SDLC 3's two agent steps: the build (in `where`), then the decision record in the issue's repo. */
const building =
  (change: (dir: string, add: (repo: string) => Promise<string>) => Promise<void>): Run =>
  async (req, add) => {
    if (req.prompt.startsWith("Build GitHub issue")) {
      await change(req.cwd, add);
      return 'Built it.\n{"build_summary": "Kibble is marked.", "owner_question": ""}';
    }
    commit(req.cwd, "docs/decisions/0012-kibble.md", "Why\n", "Decision record");
    return "Recorded.";
  };
const inContent = building(async (_dir, add) => commit(treeIn(await add(OTHER)), "kibble.json", "{}\n", "Mark kibble"));

describe("an issue whose change is in another repo", () => {
  it("SDLC 3 opens a pull request in each repo, turns no auto-merge on, and SDLC 4 merges the issue's repo last", async () => {
    const t = await setup(["stage:spec-ready"]);
    onRun = inContent;
    gh.autoMergeError = null;
    await t.add("sdlc-build");
    await t.settle(25);
    gh.autoMergeError = "Pull request is in clean status";
    expect(t.questions()).toEqual([]);
    expect(t.has(t.content, `${B}-game`)).toBe(true);
    expect(gh.prs.map((p) => [p.repo, p.headRefName, p.isDraft])).toEqual([[HOME, B, false], [OTHER, `${B}-game`, false]]);
    // Only the issue's own pull request closes it: the other would close it too early.
    expect(t.pr(OTHER).body).toMatch(/Part of org\/game#12/);
    expect(t.pr(OTHER).body).not.toMatch(/Closes/);
    expect(gh.bodies(HOME, 40).join()).toMatch(/Pull requests for this change: \S+org\/content\S+, \S+org\/game/);
    expect(gh.writes.filter((w) => w.startsWith("auto-merge"))).toEqual([]);
    expect(gh.issues.get(`${HOME}#12`)!.labels).toEqual(["stage:built"]);

    // The other repo can merge, but the issue's can't yet: nothing merges.
    t.pr(HOME).checks = "PENDING";
    await t.add("sdlc-mergeable");
    await t.settle(15);
    expect(gh.merges).toEqual([]);
    t.pr(HOME).checks = "SUCCESS";
    await t.settle(25);
    expect(gh.merges.map((m) => m.repo)).toEqual([OTHER, HOME]);
    expect(t.questions()).toEqual([]);
    expect(gh.issues.get(`${HOME}#12`)!.labels).toEqual([]);
  });

  it("SDLC 4 fixes failing checks in the other repo, in a worktree of its branch", async () => {
    const t = await setup(["stage:spec-ready"]);
    onRun = inContent;
    await t.add("sdlc-build");
    await t.settle(25);
    t.pr(OTHER).checks = "FAILURE";
    onRun = async (req) => {
      if (req.prompt.startsWith("The checks on pull request") && req.prompt.includes("Find out why")) return 'A real failure.\n{"failure": "kibble.json is invalid"}';
      const dir = /also have worktrees of org\/content at ([^ ]+?)\.(?: |$)/.exec(req.system ?? "")![1]!;
      // It has what the build pushed, though another item made it.
      expect(fs.existsSync(path.join(dir, "kibble.json"))).toBe(true);
      commit(dir, "kibble.json", '{"craftable":false}\n', "Fix kibble");
      t.pr(OTHER).checks = "SUCCESS";
      return "Fixed.";
    };
    await t.add("sdlc-mergeable");
    await t.settle(40);
    expect(prompts.at(-1)).toMatch(/\(branch sdlc\/issue-12-game of org\/content\) failed/);
    expect(git(t.content.origin, "show", `${B}-game:kibble.json`)).toBe('{"craftable":false}');
    expect(gh.prs).toHaveLength(2);
    expect(gh.merges.map((m) => m.repo)).toEqual([OTHER, HOME]);
  });

  it("stops and asks, saying what has merged, when the second can't follow or one is closed", async () => {
    const t = await setup(["stage:spec-ready"]);
    onRun = inContent;
    await t.add("sdlc-build");
    await t.settle(25);
    // The other repo is in; the issue's repo then refuses.
    const real = gh.asGitHub();
    let refuse = true;
    setGitHubFactoryForTests(() => ({ ...real, mergePR: async (repo, n, o) => (repo === HOME && refuse ? Promise.reject(new Error("Merging is blocked")) : real.mergePR(repo, n, o)) }));
    await t.add("sdlc-mergeable");
    await t.settle(60);
    expect(gh.merges.map((m) => m.repo)).toEqual([OTHER]);
    expect(t.questions()).toEqual([expect.stringMatching(/Merging is blocked[\s\S]*Already merged: org\/content#\d+\. Still open: org\/game#40\./)]);
    refuse = false;
    t.e.answer(t.s.listNeeds({ open: true })[0]!.id, { choice: "try again" });
    await t.settle(30);
    expect(gh.merges.map((m) => m.repo)).toEqual([OTHER, HOME]);
  });

  it("asks when the other repo's is closed without merging, and merges nothing", async () => {
    const t = await setup(["stage:spec-ready"]);
    onRun = inContent;
    await t.add("sdlc-build");
    await t.settle(25);
    t.pr(HOME).checks = "PENDING";
    await t.add("sdlc-mergeable");
    await t.settle(6);
    t.pr(OTHER).state = "CLOSED";
    t.pr(HOME).checks = "SUCCESS";
    await t.settle(10);
    expect(gh.merges).toEqual([]);
    expect(t.questions()).toEqual([expect.stringMatching(/is stuck on \S+org\/content[\s\S]*Closed without merging: org\/content#/)]);
    t.pr(OTHER).state = "OPEN";
    t.e.answer(t.s.listNeeds({ open: true })[0]!.id, { choice: "try again" });
    await t.settle(25);
    expect(gh.merges.map((m) => m.repo)).toEqual([OTHER, HOME]);
  });

  it("asks when the issue's own is closed after the other has merged, rather than ending", async () => {
    const t = await setup(["stage:spec-ready"]);
    onRun = inContent;
    await t.add("sdlc-build");
    await t.settle(25);
    t.pr(HOME).checks = "PENDING";
    await t.add("sdlc-mergeable");
    await t.settle(6);
    t.pr(OTHER).state = "MERGED";
    t.pr(HOME).state = "CLOSED";
    await t.settle(8);
    expect(t.questions()).toEqual([expect.stringMatching(/Already merged: org\/content#\d+\. Closed without merging: org\/game#40\./)]);
  });

  it("SDLC Reset closes both pull requests and deletes both branches", async () => {
    const t = await setup(["stage:spec-ready"]);
    onRun = inContent;
    await t.add("sdlc-build");
    await t.settle(25);
    gh.label(HOME, 12, "sdlc:reset", "owner");
    await t.add("sdlc-reset");
    await t.settle(25);
    expect(gh.prs.map((p) => p.state)).toEqual(["CLOSED", "CLOSED"]);
    expect(gh.writes).toEqual(expect.arrayContaining([`delete-branch ${OTHER} ${B}-game`, `delete-branch ${HOME} ${B}`]));
    expect(gh.issues.get(`${HOME}#12`)!.labels).toEqual(["needs-triage"]);
  });
});

describe("an issue whose change is in its own repo", () => {
  const here = building(async (dir) => commit(dir, "fix.txt", "x\n", "Fix"));

  it("goes as before: one pull request, auto-merge on, and SDLC 4 follows it", async () => {
    const t = await setup(["stage:spec-ready"]);
    gh.autoMergeError = null;
    onRun = here;
    await t.add("sdlc-build");
    await t.settle(25);
    expect(gh.prs).toHaveLength(1);
    expect(gh.prs[0]!.isDraft).toBe(false);
    expect(gh.writes.filter((w) => w.startsWith("auto-merge"))).toHaveLength(1);
    expect(t.has(t.content, `${B}-game`)).toBe(false);
  });

  it("SDLC 3 leaves auto-merge off with review:code", async () => {
    const t = await setup(["stage:spec-ready", "review:code"]);
    gh.autoMergeError = null;
    onRun = here;
    await t.add("sdlc-build");
    await t.settle(25);
    expect(gh.bodies(HOME, 40).join()).toMatch(/waits for a code review/);
    expect(gh.writes.filter((w) => w.startsWith("auto-merge"))).toEqual([]);
    expect(gh.issues.get(`${HOME}#12`)!.labels.sort()).toEqual(["review:code", "stage:built"]);
  });
});
