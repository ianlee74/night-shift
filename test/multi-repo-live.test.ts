import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import github from "../src/connectors/github.js";
import { ProjectConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { setGitHubFactoryForTests } from "../src/github/client.js";
import { startPipeServer } from "../src/host/pipe.js";
import claudeCode from "../src/providers/claude-code.js";
import codex from "../src/providers/codex.js";
import { pipeName } from "../src/shared/home.js";
import { FakeGitHub } from "./github/fakes.js";

/**
 * A real agent changing two repos in one item, adding the second itself, on throwaway repos. Uses
 * your plan's usage, so it runs only when asked, with the provider to use:
 *   MULTI_REPO_LIVE=claude-code npx vitest run test/multi-repo-live.test.ts   (or codex)
 */

const BRIDGE = path.resolve("src/bridge/main.ts");
const TSX = import.meta.resolve("tsx");
const type = process.env.MULTI_REPO_LIVE;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

describe.skipIf(!type)("one item, several repos, live", () => {
  let home: string;
  let db: DatabaseSync;
  let engine: Engine;
  let server: net.Server;
  let skip = 0;
  const co: Record<string, string> = {};
  beforeAll(async () => {
    setGitHubFactoryForTests(() => new FakeGitHub("bot").asGitHub());
    home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-multi-live-"));
    const files: Record<string, Record<string, string>> = {
      game: {
        "package.json": '{"name":"game","scripts":{"test":"node test.mjs"}}\n',
        "sources.mjs": 'export const SHOP_SOURCES = ["provisioner"];\n',
        "test.mjs": 'import { SHOP_SOURCES } from "./sources.mjs";\nif (SHOP_SOURCES.length < 2) throw new Error("the new source is missing");\nconsole.log("game ok");\n',
      },
      content: {
        "package.json": '{"name":"content","scripts":{"test":"node test.mjs"}}\n',
        "kibble.json": '{ "id": "kibble", "type": "processed_material" }\n',
        "test.mjs": 'import fs from "node:fs";\nif (JSON.parse(fs.readFileSync("kibble.json", "utf8")).craftable !== false) throw new Error("Unproduced non-resource: kibble");\nconsole.log("content ok");\n',
      },
      docs: { "sources.md": "The source that loot from hounds uses is called hound-loot-7.\n" },
    };
    for (const [r, f] of Object.entries(files)) {
      const origin = path.join(home, `${r}.git`);
      co[r] = path.join(home, "co", r);
      git(home, "init", "-q", "--bare", "-b", "main", origin);
      git(home, "clone", "-q", origin, co[r]!);
      git(co[r]!, "config", "user.email", "test@example.test");
      git(co[r]!, "config", "user.name", "Test");
      for (const [n, text] of Object.entries(f)) fs.writeFileSync(path.join(co[r]!, n), text);
      git(co[r]!, "add", "-A");
      git(co[r]!, "commit", "-qm", "start");
      git(co[r]!, "push", "-q", "origin", "HEAD:main");
    }
    db = new DatabaseSync(path.join(home, "t.db"));
    const pipe = pipeName(home, true);
    const reg = new Registry();
    for (const m of [claudeCode, codex, github]) reg.register(m);
    engine = new Engine({ db, home, registry: reg, secrets: new MemorySecrets(), clock: () => Date.now() + skip, bridge: () => ({ command: process.execPath, args: ["--import", TSX, BRIDGE], env: { NIGHT_SHIFT_PIPE: pipe } }) });
    server = await startPipeServer(pipe, "install-token", () => ({}), async (tok, op, a: any) => (op === "list" ? engine.bridges.list(tok) : engine.bridges.call(tok, a.name, a.args)));
    const s = engine.store;
    s.putConfig("provider", { id: "ai", name: "AI", type: type!, config: {}, isDefault: true });
    s.putConfig("connector", { id: "github", name: "GitHub", type: "github", config: {}, enabled: true });
    s.putConfig(
      "project",
      ProjectConfig.parse({
        id: "p",
        name: "Game",
        workspace: {
          repos: ["game", "content", "docs"].map((r) => ({ connector: "github", repo: `org/${r}`, access: r === "docs" ? "read" : "pr", path: co[r], defaultBranch: "main" })),
          worktrees: { where: "folder", folder: path.join(home, "wt") },
        },
      }),
    );
    s.putConfig(
      "pipeline",
      PipelineConfig.parse({
        id: "fix",
        name: "Fix",
        project: "p",
        running: true,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "github", query: { label: "ready" }, intervalSec: 3600 }],
        steps: [
          {
            id: "build",
            name: "Build",
            kind: "build",
            mode: "agent",
            prompt: "Kibble is refused by the content repo's test: mark it \"craftable\": false there. The game repo's SHOP_SOURCES also needs the source that hound loot uses; its name is in the docs repo, in sources.md. Run npm test in each repo you change until it passes, and commit.",
            workspace: { type: "git", connector: "github", repo: "org/game", branch: "sdlc/issue-{{data.number}}" },
            tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash(git status:*)", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)", "Bash(git add:*)", "Bash(git commit:*)", "Bash(npm test:*)"],
          },
          { id: "push", name: "Push", kind: "action", function: "git-push" },
          { id: "prs", name: "PRs", kind: "action", function: "open-prs", input: { title: "{{title}}", body: "{{result}}" } },
        ],
        edges: [{ from: "in", to: "build" }, { from: "build", to: "push" }, { from: "push", to: "prs" }],
      }),
    );
  });
  afterAll(async () => {
    setGitHubFactoryForTests(null);
    await engine.shutdown(3000);
    server.close();
    db.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("adds the content repo itself, commits in both, reads the docs checkout, and both are pushed", async () => {
    const id = engine.testItem("fix", undefined, { title: "Kibble", data: { number: 12 } });
    engine.tick();
    await engine.idle();
    const tdir = path.join(home, "transcripts", String(id));
    const refused: string[] = [];
    if (fs.existsSync(tdir))
      for (const f of fs.readdirSync(tdir))
        for (const l of fs.readFileSync(path.join(tdir, f), "utf8").split("\n").filter(Boolean)) {
          const c = (() => { try { return JSON.parse(l); } catch { return null; } })()?.message?.content;
          for (const x of Array.isArray(c) ? c : []) {
            if (x.type === "tool_use") console.log("call:", x.name, JSON.stringify(x.input).slice(0, 260));
            if (x.type === "tool_result" && x.is_error) refused.push(JSON.stringify(x.content).slice(0, 160));
          }
        }
    console.log("refused or failed:", refused);
    // The checks ran in both repos: a change is never pushed there untested.
    const said = fs.readdirSync(tdir).map((f) => fs.readFileSync(path.join(tdir, f), "utf8")).join("\n");
    for (const ok of ["game ok", "content ok"]) expect(said.split(ok).length, ok).toBeGreaterThan(1);
    for (let i = 0; i < 4; i++) {
      // A test item's writes wait to be let go, once they're reached.
      for (const step of ["push", "prs"]) engine.release({ pipeline: "fix", step });
      skip += 61_000;
      engine.tick();
      await engine.idle();
    }
    console.log(engine.store.timeline(id).map((x: any) => x.text).join("\n"));
    for (const r of ["game", "content"]) git(co[r]!, "fetch", "-q", "origin");
    expect(git(co.game!, "show", "origin/sdlc/issue-12:sources.mjs")).toMatch(/hound-loot-7/);
    expect(JSON.parse(git(co.content!, "show", "origin/sdlc/issue-12-game:kibble.json")).craftable).toBe(false);
    for (const r of ["game", "content", "docs"]) expect([r, git(co[r]!, "status", "--porcelain"), git(co[r]!, "rev-parse", "--abbrev-ref", "HEAD"), git(co[r]!, "rev-list", "--count", "HEAD")]).toEqual([r, "", "main", "1"]);
  }, 600_000);
});
