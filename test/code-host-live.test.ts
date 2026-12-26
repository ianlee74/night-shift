import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import azure from "../src/connectors/azure-devops.js";
import { setAzureDevOpsFetchForTests } from "../src/azure-devops/client.js";
import github from "../src/connectors/github.js";
import { ProjectConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets, secretName } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { createGitHub, setGitHubFactoryForTests } from "../src/github/client.js";
import { defineProvider } from "../src/sdk/index.js";

/**
 * The code host connectors and Cancel against the real services. They write issues, branches and pull
 * requests, so give them a private repo that is for nothing else (its name, or its project's, must
 * hold "live-test"), with a commit on main. Pushes use this computer's git sign-in.
 *   GitHub, signed in as `gh` is:   GITHUB_LIVE=owner/ns-live-test
 *   Azure DevOps:                   AZURE_LIVE_ORG=<organization> AZURE_LIVE=<project>/<repo>
 *     with AZURE_LIVE_TOKEN=<personal access token>, or none to use the Azure CLI's sign-in
 *   npx vitest run test/code-host-live.test.ts
 */

const azOrg = process.env.AZURE_LIVE_ORG ?? "";
const HOSTS = [
  {
    name: "GitHub",
    repo: process.env.GITHUB_LIVE ?? "",
    module: github,
    config: {} as Record<string, unknown>,
    url: (repo: string) => `https://github.com/${repo}.git`,
    query: (tag: string): Record<string, unknown> => ({ label: tag }),
    elsewhere: ["repo:cli/cli is:open", "org:cli bug", "user:torvalds x"],
    install: async () => {
      const real = await createGitHub();
      setGitHubFactoryForTests(() => real);
    },
  },
  {
    name: "Azure DevOps",
    repo: azOrg ? (process.env.AZURE_LIVE ?? "") : "",
    module: azure,
    config: { organization: azOrg, token: process.env.AZURE_LIVE_TOKEN ? "secret" : "az" } as Record<string, unknown>,
    url: (repo: string) => `https://dev.azure.com/${azOrg}/${repo.split("/").map(encodeURIComponent).join("/_git/")}`,
    query: (tag: string): Record<string, unknown> => ({ search: `label:${tag}` }),
    elsewhere: ["repo:other-project/other is:open"],
    install: async () => setAzureDevOpsFetchForTests(fetch),
  },
];

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const ai = defineProvider({
  kind: "provider",
  type: "fake-ai",
  title: "Fake AI",
  create: () => ({
    ask: async () => ({ value: {} }),
    run: async (req) => {
      fs.writeFileSync(path.join(req.cwd, `fix-${Date.now()}.txt`), "fix\n");
      return { text: "Fixed it.", sessionId: req.sessionId };
    },
  }),
});

describe.each(HOSTS)("$name, live", (host) => {
  const repo = host.repo;
  describe.skipIf(!repo)("on a throwaway repo", () => {
  let home: string;
  let db: DatabaseSync;
  let engine: Engine;
  let checkout: string;
  let skip = 0;
  const tag = `t${Date.now().toString(36)}`;
  const worker = { id: "t", name: "T", grants: [{ connector: "host", access: "write" as const }] };
  const call = (tool: string, input: unknown): Promise<any> => engine.gateway.call({ worker, pipeline: "fix" }, "host", tool, input);
  const again = async <T>(what: () => Promise<T>, ok: (v: T) => boolean) => {
    for (let i = 0; ; i++) {
      const v = await what();
      if (ok(v) || i > 20) return v;
      await new Promise((r) => setTimeout(r, 1500));
    }
  };
  /** A branch with one commit of its own, on GitHub. */
  const branch = (name: string, file = name) => {
    git(checkout, "fetch", "-q", "origin");
    git(checkout, "checkout", "-q", "-B", name, "origin/main");
    fs.writeFileSync(path.join(checkout, `${file}.txt`), `${file}\n`);
    git(checkout, "add", "-A");
    git(checkout, "commit", "-qm", file);
    git(checkout, "push", "-q", "origin", `HEAD:refs/heads/${name}`);
    const sha = git(checkout, "rev-parse", "HEAD");
    git(checkout, "checkout", "-q", "main");
    return sha;
  };
  const onGitHub = (name: string) => git(checkout, "ls-remote", "origin", `refs/heads/${name}`).split(/\s/)[0]!;

  beforeAll(async () => {
    if (!/live-test/.test(repo)) throw new Error('Name a throwaway repo with "live-test" in its name, or its project\'s');
    // Tests get no service unless they bring one; this one brings the real one, only when asked and only for that repo.
    await host.install();
    home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-gh-live-"));
    checkout = path.join(home, "co");
    git(home, "clone", "-q", host.url(repo), checkout);
    git(checkout, "config", "user.email", "night-shift@example.invalid");
    git(checkout, "config", "user.name", "Night Shift live test");
    db = new DatabaseSync(path.join(home, "t.db"));
    const secrets = new MemorySecrets();
    if (process.env.AZURE_LIVE_TOKEN) await secrets.set(secretName("connector", "host", "token"), process.env.AZURE_LIVE_TOKEN);
    const reg = new Registry();
    for (const m of [host.module, ai]) reg.register(m);
    engine = new Engine({ db, home, registry: reg, secrets, clock: () => Date.now() + skip });
    const s = engine.store;
    s.putConfig("provider", { id: "ai", name: "AI", type: "fake-ai", config: {}, isDefault: true });
    s.putConfig("connector", { id: "host", name: host.name, type: host.module.type, config: { ...host.config, repos: [{ repo }] }, enabled: true });
    s.putConfig("project", ProjectConfig.parse({ id: "p", name: "Live", workspace: { repos: [{ connector: "host", repo, access: "merge", path: checkout, defaultBranch: "main" }], worktrees: { where: "folder", folder: path.join(home, "wt"), branchPrefix: `ns/${tag}/` } } }));
    s.putConfig(
      "pipeline",
      PipelineConfig.parse({
        id: "fix",
        name: "Fix",
        project: "p",
        running: true,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "host", query: host.query(tag), intervalSec: 60 }],
        steps: [
          { id: "build", name: "Build", kind: "build", mode: "agent", prompt: "Fix {{title}}", workspace: { type: "git", connector: "host", repo } },
          { id: "push", name: "Push", kind: "action", function: "git-push" },
          { id: "prs", name: "PRs", kind: "action", function: "open-prs", input: { title: "{{title}}", body: "{{result}}" } },
          { id: "say", name: "Say", kind: "action", connector: "host", tool: "comment", input: { ref: "{{ref}}", body: "On it. <!here> & \"quotes\"" } },
          { id: "check", name: "Check", kind: "ask", question: "OK?", outputs: ["ok"] },
        ],
        edges: [["in", "build"], ["build", "push"], ["push", "prs"], ["prs", "say"], ["say", "check"]].map(([from, to]) => ({ from, to })),
      } as never),
    );
  }, 120_000);
  afterAll(async () => {
    setGitHubFactoryForTests(null);
    setAzureDevOpsFetchForTests(null);
    await engine?.shutdown(3000);
    db?.close();
    if (home) fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("writes and undoes on an issue, and searches only its own repo", async () => {
    const { login } = await call("viewer", {}).then((v) => (typeof v === "string" ? { login: v } : v));
    await call("create_label", { repo, name: `${tag}-x` });
    const issue = await call("create_issue", { repo, title: `${tag} plain`, body: "Body with `code` & <b>tags</b>", labels: [`${tag}-x`] });
    const ref = issue.ref as string;
    const c = await call("comment", { ref, body: "one" });
    await call("remove_label", { ref, label: `${tag}-x` });
    await call("assign", { ref, logins: [login] });
    await call("update_issue", { ref, title: `${tag} renamed` });
    const read = await again(() => call("get_issue", { ref }), (x) => x.title === `${tag} renamed`);
    expect(read).toMatchObject({ title: `${tag} renamed`, body: "Body with `code` & <b>tags</b>", labels: [] });
    expect((await call("list_comments", { ref })).comments).toHaveLength(1);
    await call("delete_comment", { ref, id: c.id });
    expect((await again(() => call("list_comments", { ref }), (x) => !x.comments.length)).comments).toHaveLength(0);
    for (const q of host.elsewhere) await expect(call("search_issues", { repo, query: q })).rejects.toThrow();
    await call("search_issues", { repo, query: `${tag} OR crash` });
    await call("close_issue", { ref, reason: "not_planned" });
    expect((await again(() => call("get_issue", { ref }), (x) => /closed/i.test(x.state))).state).toMatch(/closed/i);
  }, 120_000);

  it("merges, approves and deletes a branch only at the commit it was told", async () => {
    const [m, d] = [`${tag}-merge`, `${tag}-del`];
    const first = branch(m);
    const pr = await call("create_pr", { repo, head: m, title: `${tag} merge`, body: "x" });
    expect((await call("create_pr", { repo, head: m, title: `${tag} merge`, body: "x" })).ref).toBe(pr.ref);
    await again(() => call("get_pr", { ref: pr.ref }), (x) => x.mergeable === "MERGEABLE");
    // Somebody pushes after it was looked at.
    git(checkout, "checkout", "-q", m);
    git(checkout, "commit", "-q", "--allow-empty", "-m", "later");
    git(checkout, "push", "-q", "origin", `HEAD:refs/heads/${m}`);
    const second = git(checkout, "rev-parse", "HEAD");
    git(checkout, "checkout", "-q", "main");
    await again(async () => onGitHub(m), (x) => x === second);
    await expect(call("merge_pr", { ref: pr.ref, sha: first })).rejects.toThrow();
    expect(onGitHub(m)).toBe(second);
    await again(() => call("get_pr", { ref: pr.ref }), (x) => JSON.stringify(x).includes(second) && x.mergeable === "MERGEABLE");
    await call("merge_pr", { ref: pr.ref, sha: second });
    expect(await again(async () => onGitHub(m), (x) => !x)).toBe("");
    const at = branch(d);
    expect(await call("delete_branch", { repo, branch: d, sha: first })).toMatchObject({ deleted: null, head: at });
    expect(onGitHub(d)).toBe(at);
    await call("delete_branch", { repo, branch: d, sha: at });
    expect(await again(async () => onGitHub(d), (x) => !x)).toBe("");
    await expect(call("delete_branch", { repo, branch: "main" })).rejects.toThrow();
  }, 180_000);

  it("takes in labelled issues, opens pull requests, and Cancel puts back only what is its own", async () => {
    await call("create_label", { repo, name: tag });
    const issues = [await call("create_issue", { repo, title: `${tag} one`, body: "b", labels: [tag] }), await call("create_issue", { repo, title: `${tag} two`, body: "b", labels: [tag] })];
    const items = () => engine.store.listWork({ limit: 20 }) as { id: number; origin_ref: string; stage: string }[];
    const settled = () => items().length === 2 && items().every((w) => !!db.prepare("SELECT 1 FROM needs WHERE work_id = ? AND status = 'open'").get(w.id));
    for (let i = 0; i < 25 && !settled(); i++) {
      engine.tick();
      await engine.idle();
      skip += 61_000;
      await new Promise((r) => setTimeout(r, 1500));
    }
    const said = (id: number) => engine.store.timeline(id).map((e: any) => e.text).join("\n");
    if (!settled()) console.log(items(), items().map((w) => said(w.id)));
    expect(items().map((w) => w.origin_ref).sort()).toEqual(issues.map((x) => x.ref).sort());
    const link = (id: number, role: string) => engine.store.view(engine.store.work(id)!).links.filter((l: any) => l.role === role) as { ref: string }[];
    const [a, b] = items().map((w) => w.id) as [number, number];
    const branchOf = (id: number) => link(id, "branch")[0]!.ref.split("@")[1]!;
    const prOf = async (id: number) => call("find_pr", { repo, branch: branchOf(id) });
    const prs = [await prOf(a), await prOf(b)];
    expect(prs.every((p) => p?.ref)).toBe(true);
    // Somebody else's commit on b's branch.
    git(checkout, "fetch", "-q", "origin");
    const theirs = git(checkout, "commit-tree", `origin/${branchOf(b)}^{tree}`, "-p", `origin/${branchOf(b)}`, "-m", "mine");
    git(checkout, "push", "-q", "origin", `${theirs}:refs/heads/${branchOf(b)}`);
    const names = [branchOf(a), branchOf(b)];
    for (const id of [a, b]) engine.cancel(id);
    for (let i = 0; i < 6; i++) {
      engine.tick();
      await engine.idle();
      skip += 61_000;
    }
    console.log(said(a), "\n---\n", said(b));
    expect(await again(async () => onGitHub(names[0]!), (x) => !x)).toBe("");
    expect(onGitHub(names[1]!)).toBe(theirs);
    expect(said(b)).toContain(`Kept ${names[1]}: others pushed to it`);
    for (const p of prs) expect(JSON.stringify(await call("get_pr", { ref: p.ref }))).toMatch(/closed/i);
    for (const x of issues) expect((await call("list_comments", { ref: x.ref })).comments).toEqual([]);
    git(checkout, "push", "-q", "origin", `:refs/heads/${names[1]}`);
  }, 300_000);
});
});
