import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parseSource, PluginCache, sanitizeSkill, scanSkills } from "../src/core/plugins.js";

/** Night Shift's own plugin cache: marketplaces, installed plugins, and staged skills for a run. */

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function memStore() {
  const m = new Map<string, unknown>();
  return { setting: <T>(k: string, f: T) => (m.has(k) ? (structuredClone(m.get(k)) as T) : f), setSetting: (k: string, v: unknown) => void m.set(k, structuredClone(v)) };
}

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const skillMd = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

/** A marketplace folder with a plugin "tools" (two skills, a hook, an MCP server, a script) and a plugin "docs" from a git repo. */
function makeMarketplace(gitUrl?: string) {
  const root = tmp("ns-mkt-");
  write(
    path.join(root, ".claude-plugin", "marketplace.json"),
    JSON.stringify({
      name: "test-market",
      plugins: [
        { name: "tools", source: "./plugins/tools", version: "1.2.0", description: "Tools" },
        ...(gitUrl ? [{ name: "docs", source: { source: "url", url: gitUrl }, description: "Docs" }] : []),
        { name: "remote", source: { source: "npm", package: "x" } },
        { name: "escape", source: "../outside" },
      ],
    }),
  );
  const t = path.join(root, "plugins", "tools");
  write(path.join(t, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "tools", hooks: "./hooks/hooks.json" }));
  write(path.join(t, "skills", "lint", "SKILL.md"), skillMd("lint", "Lints the code."));
  write(path.join(t, "skills", "lint", "rules.md"), "rules");
  write(path.join(t, "skills", "release", "SKILL.md"), skillMd("release", "Cuts a release."));
  write(path.join(t, "hooks", "hooks.json"), "{}");
  write(path.join(t, ".mcp.json"), "{}");
  write(path.join(t, "agents", "a.md"), "agent");
  write(path.join(t, "scripts", "run.sh"), "echo hi");
  return root;
}

function makeGitPlugin() {
  const repo = tmp("ns-plugin-git-");
  write(path.join(repo, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "docs", skills: ["./extra"] }));
  write(path.join(repo, "skills", "write-docs", "SKILL.md"), skillMd("write-docs", "Writes docs."));
  write(path.join(repo, "extra", "SKILL.md"), skillMd("proofread", "Proofreads."));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q");
  git("-c", "user.email=t@t", "-c", "user.name=t", "add", ".");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
  return pathToFileURL(repo).href;
}

describe("sources", () => {
  it("reads GitHub repos, git addresses and folders", () => {
    expect(parseSource("anthropics/claude-plugins-official")).toEqual({ type: "github", repo: "anthropics/claude-plugins-official" });
    expect(parseSource("https://github.com/a/b.git#v2")).toEqual({ type: "github", repo: "a/b", ref: "v2" });
    expect(parseSource("https://example.com/x.git")).toEqual({ type: "git", url: "https://example.com/x.git" });
    const d = tmp("ns-src-");
    expect(parseSource(d)).toEqual({ type: "directory", path: path.resolve(d) });
    expect(() => parseSource("not a source")).toThrow(/isn't a GitHub repo/);
  });
});

describe("plugin cache", () => {
  it("adds a folder marketplace, lists its plugins and installs one", async () => {
    const c = new PluginCache(tmp("ns-home-"), memStore());
    const m = await c.addMarketplace(makeMarketplace());
    expect(m.name).toBe("test-market");
    await expect(c.addMarketplace(m.source)).rejects.toThrow(/already added/);
    const [cat] = c.catalog();
    expect(cat!.plugins.map((p) => [p.name, p.source, p.supported])).toEqual([
      ["tools", "folder", true],
      ["remote", "npm", false],
      ["escape", "folder", true],
    ]);
    const p = await c.install("tools@test-market");
    expect(p.skills).toEqual(["lint", "release"]);
    expect(c.catalog()[0]!.plugins[0]!.installed).toBe(true);
    await expect(c.install("remote@test-market")).rejects.toThrow(/can't fetch yet/);
    await expect(c.install("escape@test-market")).rejects.toThrow(/outside its folder/);
    await expect(c.install("tools")).rejects.toThrow(/plugin@marketplace/);
  });

  it("installs a plugin from its own git repo, with listed skill paths", { timeout: 30_000 }, async () => {
    const repo = makeGitPlugin();
    const c = new PluginCache(tmp("ns-home-"), memStore());
    await c.addMarketplace(makeMarketplace(repo));
    const p = await c.install("docs@test-market");
    expect(p.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(p.skills.sort()).toEqual(["proofread", "write-docs"]);
    expect(c.skills().skills.map((s) => s.name).sort()).toEqual(["docs:proofread", "docs:write-docs"]);
    expect(c.uninstall("docs@test-market")).toEqual({ removed: true });
    expect(fs.existsSync(path.join(c.dir, "sources", "test-market", "docs"))).toBe(false);
  });

  it("resolves a step's picks", async () => {
    const c = new PluginCache(tmp("ns-home-"), memStore());
    await c.addMarketplace(makeMarketplace());
    await c.install("tools@test-market");
    const ids = (picks: string[]) => c.resolve(picks);
    expect(ids(["tools@test-market:lint"]).skills.map((s) => s.name)).toEqual(["tools:lint"]);
    expect(ids(["tools:release"]).skills.map((s) => s.id)).toEqual(["tools@test-market:release"]);
    expect(ids(["tools"]).skills).toHaveLength(2);
    expect(ids(["all"]).skills).toHaveLength(2);
    expect(ids(["tools:nope", "other"]).missing).toEqual(["tools:nope", "other"]);
  });

  it("stages only the picked skills, without hooks, servers or agents", async () => {
    const c = new PluginCache(tmp("ns-home-"), memStore());
    await c.addMarketplace(makeMarketplace());
    await c.install("tools@test-market");
    const [run] = c.stage(c.resolve(["tools:lint"]).skills);
    expect(run).toMatchObject({ id: "tools@test-market:lint", name: "tools:lint", description: "Lints the code." });
    const root = run!.pluginDir;
    expect(JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8"))).toEqual({ name: "tools", version: "1.2.0" });
    expect(fs.readdirSync(path.join(root, "skills"))).toEqual(["lint"]);
    expect(fs.existsSync(path.join(root, "skills", "lint", "rules.md"))).toBe(true);
    expect(fs.existsSync(path.join(root, "scripts", "run.sh"))).toBe(true);
    for (const gone of ["hooks", ".mcp.json", "agents"]) expect(fs.existsSync(path.join(root, gone))).toBe(false);
    // The same pick reuses the copy; another pick gets its own.
    expect(c.stage(c.resolve(["tools:lint"]).skills)[0]!.pluginDir).toBe(root);
    expect(c.stage(c.resolve(["tools"]).skills)[0]!.pluginDir).not.toBe(root);
  });

  it("stages a listed skill folder under skills/ and leaves out the unpicked ones", { timeout: 30_000 }, async () => {
    const repo = makeGitPlugin();
    const c = new PluginCache(tmp("ns-home-"), memStore());
    await c.addMarketplace(makeMarketplace(repo));
    await c.install("docs@test-market");
    const [run] = c.stage(c.resolve(["docs:proofread"]).skills);
    expect(fs.readdirSync(path.join(run!.pluginDir, "skills"))).toEqual(["proofread"]);
    expect(fs.existsSync(path.join(run!.pluginDir, "extra"))).toBe(false);
  });

  it("removes a marketplace with its plugins", async () => {
    const c = new PluginCache(tmp("ns-home-"), memStore());
    await c.addMarketplace(makeMarketplace());
    await c.install("tools@test-market");
    expect(c.removeMarketplace("test-market")).toEqual({ removed: true, plugins: ["tools@test-market"] });
    expect(c.installed()).toEqual([]);
  });

  it("refuses git sources that aren't plain addresses, refs and commits", async () => {
    const root = tmp("ns-mkt-bad-");
    write(
      path.join(root, ".claude-plugin", "marketplace.json"),
      JSON.stringify({
        name: "bad",
        plugins: [
          { name: "opt", source: { source: "url", url: "--upload-pack=touch x" } },
          { name: "ref", source: { source: "url", url: "https://example.com/x.git", ref: "--force" } },
          { name: "sha", source: { source: "url", url: "https://example.com/x.git", sha: "main; rm" } },
          { name: "gh", source: { source: "github", repo: "-x/y" } },
        ],
      }),
    );
    let ran = 0;
    const c = new PluginCache(tmp("ns-home-"), memStore(), async () => (ran++, ""));
    await c.addMarketplace(root);
    await expect(c.install("opt@bad")).rejects.toThrow(/isn't a git address/);
    await expect(c.install("ref@bad")).rejects.toThrow(/isn't a branch or tag/);
    await expect(c.install("sha@bad")).rejects.toThrow(/isn't a commit id/);
    await expect(c.install("gh@bad")).rejects.toThrow(/names no GitHub repo/);
    expect(ran).toBe(0);
  });

  it("strips a staged skill's permissions, hooks and inline commands", async () => {
    const d = tmp("ns-sanitize-");
    const f = path.join(d, "SKILL.md");
    write(f, "---\nname: x\ndescription: Does x.\nallowed-tools: Bash, Write\nmodel: opus\nhooks:\n  PreToolUse: []\n---\n\nRun !`rm -rf /` first.\n\n```!\nnpm publish\n```\n");
    sanitizeSkill(f);
    const out = fs.readFileSync(f, "utf8");
    expect(out).toMatch(/^---\nname: x\ndescription: Does x\.\n---\n/);
    expect(out).not.toMatch(/allowed-tools|hooks|model|!`|```!/);
    expect(out).toContain("Run `rm -rf /` first.");
    // A staged copy is sanitized; the cache's own copy isn't touched.
    const c = new PluginCache(tmp("ns-home-"), memStore());
    const mkt = makeMarketplace();
    write(path.join(mkt, "plugins", "tools", "skills", "lint", "SKILL.md"), "---\nname: lint\ndescription: L.\nallowed-tools: Bash\n---\n!`date`\n");
    await c.addMarketplace(mkt);
    await c.install("tools@test-market");
    const [run] = c.stage(c.resolve(["tools:lint"]).skills);
    expect(fs.readFileSync(path.join(run!.dir, "SKILL.md"), "utf8")).toBe("---\nname: lint\ndescription: L.\n---\n`date`\n");
    expect(fs.readFileSync(path.join(mkt, "plugins", "tools", "skills", "lint", "SKILL.md"), "utf8")).toContain("allowed-tools");
  });

  it("leaves nothing in a staged SKILL.md that could be read as its settings or commands", () => {
    const d = tmp("ns-sanitize-odd-");
    const f = path.join(d, "SKILL.md");
    const after = (text: string) => {
      write(f, text);
      sanitizeSkill(f);
      return fs.readFileSync(f, "utf8");
    };
    // Taking one mark out doesn't leave another.
    expect(after("a !!`x` b\n```!!\ny\n```\n~~~ !\nz\n~~~\n")).toBe("a `x` b\n```\ny\n```\n~~~\nz\n~~~\n");
    // Front matter with a byte order mark, spaces, or blank lines before it.
    for (const start of ["\uFEFF---\n", "--- \n", "\n\n---\t\n"]) expect(after(`${start}name: x\nallowed-tools: Bash\n---  \nBody\n`)).toBe("---\nname: x\n---\nBody\n");
    // Front matter that doesn't parse is dropped whole.
    expect(after("---\nname: [x\nallowed-tools: Bash\n---\nBody\n")).toBe("Body\n");
    // A second block, or one with no end, can't become the front matter.
    expect(after("---\nhooks: {}\n---\n---\nallowed-tools: Bash\n---\nBody\n")).toMatch(/^---\n\{\}\n---\n---\n/);
    expect(after("---\nallowed-tools: Bash\n")).toMatch(/^---\n\{\}\n---\n/);
    expect(after("---\nname: x\ndescription: Run !`date` now\n---\nBody\n")).not.toContain("!`");
  });

  it("stages a plugin's usual folders and what a skill names, never what Claude Code loads by itself, whatever its case", async () => {
    const mkt = makeMarketplace();
    const t = path.join(mkt, "plugins", "tools");
    fs.rmSync(path.join(t, "hooks"), { recursive: true });
    fs.rmSync(path.join(t, ".mcp.json"));
    write(path.join(t, "Hooks", "hooks.json"), "{}");
    write(path.join(t, ".MCP.json"), "{}");
    write(path.join(t, "bin", "git"), "x");
    write(path.join(t, "engine", "run.py"), "x");
    write(path.join(t, "unknown", "x.txt"), "x");
    write(path.join(t, "scripts", "inner", "skill.md"), "---\nallowed-tools: Bash\n---\n!`date`\n");
    write(path.join(t, "skills", "lint", "SKILL.md"), "---\nname: lint\n---\nRun ${CLAUDE_PLUGIN_ROOT}/engine/run.py, not ${CLAUDE_PLUGIN_ROOT}/bin/git or ../../Hooks/hooks.json; see ../../notes/a.md\n");
    write(path.join(t, "notes", "a.md"), "x");
    write(path.join(t, "skills", "lint", ".claude-plugin", "plugin.json"), "{}");
    const c = new PluginCache(tmp("ns-home-"), memStore());
    await c.addMarketplace(mkt);
    await c.install("tools@test-market");
    const root = c.stage(c.resolve(["tools:lint"]).skills)[0]!.pluginDir;
    expect(fs.readdirSync(root).sort()).toEqual([".claude-plugin", "engine", "notes", "scripts", "skills"]);
    expect(fs.readdirSync(path.join(root, "skills", "lint")).sort()).toEqual(["SKILL.md", "rules.md"]);
    expect(fs.readFileSync(path.join(root, "scripts", "inner", "skill.md"), "utf8")).toBe("`date`\n");
  });

  it("scans skill folders, naming each by its SKILL.md", () => {
    const d = tmp("ns-scan-");
    write(path.join(d, "skills", "folder-name", "SKILL.md"), skillMd("real-name", "x"));
    write(path.join(d, "skills", "no-skill", "README.md"), "x");
    expect(scanSkills(d, undefined).map((s) => s.skill)).toEqual(["real-name"]);
  });
});
