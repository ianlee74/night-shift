import { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { bothForms, gitDataDenies, gitDenies, gitGuard, gitOnlyShell, privateDenies } from "../src/providers/agent-access.js";
import { childEnv, mergeEnv, notPassed, projectEnv } from "../src/providers/child-env.js";
import { checkLength, execChild, runAgent, setSpawn, startChild } from "../src/providers/child.js";
import claudeCode, { agentCall, agentEnv, homeOf, mainModel, resultProblem } from "../src/providers/claude-code.js";
import { GIT_BUILD_TOOLS, READ_REPO_TOOLS } from "../src/core/engine.js";
import type { ProviderRunRequest } from "../src/sdk/index.js";
import { maskOf } from "../src/shared/mask.js";

/** How AI programs (Claude Code, Codex) are started: their environment, rules, streams, and the secrets hidden in what they print. */

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ns-prog-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  setSpawn(null);
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const request = (dir: string, over: Partial<ProviderRunRequest> = {}): ProviderRunRequest => ({
  prompt: "do it", cwd: dir, sessionId: "s-1", resume: false, tools: ["Read"], allowedTools: ["Read"], mcpServers: {}, transcriptPath: path.join(dir, "t", "s-1.jsonl"), dryRun: false, signal: new AbortController().signal, onEvent: () => {}, ...over,
});

describe("hiding secrets", () => {
  const awkward = 'pa"ss\\w0rd';
  const pem = "-----BEGIN KEY-----\nMIIabcdefgh123\nqwertyuiop456\n-----END KEY-----";

  it("finds a value with quotes, backslashes or lines, in JSON and in JSON inside JSON", () => {
    const m = maskOf([awkward, pem]);
    const line = JSON.stringify({ type: "x", text: `it is ${awkward}`, deep: [{ s: JSON.stringify({ k: awkward, pem }) }], [awkward]: 1 });
    const out = m.line(line);
    for (const part of ["w0rd", "MIIabc", "qwerty"]) expect(out).not.toContain(part);
    expect(JSON.parse(out)).toMatchObject({ type: "x", text: "it is [secret]" });
    expect(m.text(JSON.stringify({ a: awkward }))).toBe('{"a":"[secret]"}');
  });

  it("finds one line of a many-line value, CRLF copies, base64 and URL forms", () => {
    const m = maskOf([pem, "tok/en+value"]);
    expect(m.text("  MIIabcdefgh123  ")).toBe("  [secret]  ");
    expect(m.text(pem.replace(/\n/g, "\r\n"))).toBe("[secret]");
    expect(m.text(`b ${Buffer.from("tok/en+value").toString("base64")}`)).not.toContain(Buffer.from("tok/en+value").toString("base64").slice(0, 8));
    expect(m.text(`u=${encodeURIComponent("tok/en+value")}`)).toBe("u=[secret]");
  });

  it("leaves no part of a longer or overlapping secret, whatever the order", () => {
    for (const list of [["abcd", "abcdefgh"], ["abcdefgh", "abcd"]]) expect(maskOf(list).text("x abcdefgh y abcd")).toBe("x [secret] y [secret]");
    expect(maskOf(["abcdef", "defghi"]).text("abcdefghi")).toBe("[secret]");
    expect(maskOf(["secret-value"]).text("0123secret-value-tail", 8)).toBe("[secret]-tail");
  });

  it("changes nothing in a line without one, nor hides very short values", () => {
    const odd = '{ "a" : 1.0, "b":"abc" }';
    expect(maskOf(["zzzz", "abc"]).line(odd)).toBe(odd);
    expect(maskOf(undefined).text("x")).toBe("x");
  });
});

describe("the environment of AI programs", () => {
  const from = { Path: "p", SystemRoot: "s", HTTPS_PROXY: "h", GH_TOKEN: "g", GIT_AUTHOR_NAME: "n", AWS_SECRET_ACCESS_KEY: "a", ANTHROPIC_AUTH_TOKEN: "t", OPENAI_API_KEY: "o", MY_TOKEN: "m", FOO_A: "1", FOO_B: "2", ELECTRON_RUN_AS_NODE: "1", NIGHT_SHIFT_BRIDGE_TOKEN: "b" };

  it("is an allow-list, with what the owner adds by name", () => {
    expect(Object.keys(childEnv({}, from))).toEqual(["Path", "SystemRoot", "HTTPS_PROXY", "GH_TOKEN", "GIT_AUTHOR_NAME"]);
    const more = childEnv({ pass: ["foo_*", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "ELECTRON_RUN_AS_NODE", "NIGHT_SHIFT_*"], never: /^OPENAI_API_KEY$/ }, from);
    expect(more).toMatchObject({ FOO_A: "1", FOO_B: "2", ANTHROPIC_AUTH_TOKEN: "t" });
    for (const k of ["OPENAI_API_KEY", "ELECTRON_RUN_AS_NODE", "NIGHT_SHIFT_BRIDGE_TOKEN", "MY_TOKEN"]) expect(more).not.toHaveProperty(k);
    expect(notPassed(/^ANTHROPIC_/, {}, from)).toEqual(["ANTHROPIC_AUTH_TOKEN"]);
  });

  it("takes a project's variables, but not one that changes the account, and says so", () => {
    const said: string[] = [];
    expect(projectEnv({ NODE_ENV: "test", ANTHROPIC_BASE_URL: "http://x" }, /^ANTHROPIC_/i, (m) => said.push(m))).toEqual({ NODE_ENV: "test" });
    expect(said.join()).toMatch(/ANTHROPIC_BASE_URL/);
    const merged = mergeEnv({ Path: "a" }, { PATH: "b" });
    expect(merged.PATH).toBe("b");
    if (process.platform === "win32") expect(merged).toEqual({ PATH: "b" });
  });

  it("gives a Claude Code question none of the computer's other keys, and says what it left out", async () => {
    const seen: { env: NodeJS.ProcessEnv; args: string[] }[] = [];
    setSpawn((_f, args, opts) => {
      seen.push({ env: opts.env!, args });
      return spawn(process.execPath, ["-e", `process.stdin.resume();process.stdin.on("end",()=>console.log(JSON.stringify({subtype:"success",structured_output:{ok:true}})))`], opts);
    });
    const said: string[] = [];
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "aws");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "tok");
    vi.stubEnv("ANTHROPIC_API_KEY", "key");
    try {
      const make = (config: object) => claudeCode.create({ id: "cc", name: "cc", config: claudeCode.configSchema!(z).parse({ command: ["claude"], ...config }), secret: async () => undefined, log: (m: string) => said.push(m), z } as never);
      const ask = { prompt: "x", system: "s".repeat(20_001), jsonSchema: { type: "object" } };
      expect((await (await make({})).ask(ask)).value).toEqual({ ok: true });
      await (await make({ passEnv: ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"] })).ask(ask);
    } finally {
      vi.unstubAllEnvs();
    }
    const [plain, passed] = seen;
    for (const k of ["AWS_SECRET_ACCESS_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"]) expect(plain!.env).not.toHaveProperty(k);
    expect(passed!.env.ANTHROPIC_AUTH_TOKEN).toBe("tok");
    expect(passed!.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(said.join()).toMatch(/ANTHROPIC_AUTH_TOKEN.*Also pass these variables/);
    // A question loads no settings files (their hooks would run), and long instructions are a file that's gone after.
    expect(plain!.args[plain!.args.indexOf("--setting-sources") + 1]).toBe("");
    const file = plain!.args[plain!.args.indexOf("--system-prompt-file") + 1]!;
    expect(plain!.args).not.toContain("--system-prompt");
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe("what a Claude Code run may read", () => {
  const home = "C:\\Users\\me\\AppData\\Roaming\\night-shift";
  it("shuts out sign-ins and Night Shift's records, but never a folder the run was given", () => {
    const d = privateDenies({ home, given: [`${home}\\workspaces\\7\\build`], userHome: "C:\\Users\\me", platform: "win32" });
    expect(d).toEqual(expect.arrayContaining(["Read(~/.ssh/**)", "Read(~/.claude/.credentials.json)", "Read(//c/Users/me/AppData/Roaming/night-shift/secrets.json)", "Read(C:/Users/me/AppData/Roaming/night-shift/secrets.json)", "Read(//c/Users/me/AppData/Roaming/night-shift/transcripts/**)"]));
    expect(d.join()).not.toMatch(/workspaces|night-shift\/\*\*|staged/);
    const in_ = privateDenies({ home, given: [`${home}\\designer\\x`, "C:\\Users\\me\\.aws"], userHome: "C:\\Users\\me", platform: "win32" });
    expect(in_.join()).not.toMatch(/designer|\.aws/);
    expect(privateDenies({ home: "/h/ns", given: [], userHome: "/h", platform: "linux" })).toContain("Read(//h/ns/secrets.json)");
  });

  it("gives drive paths in the documented form too", () => {
    expect(bothForms(["Read(C:/Art/**)", "Edit(./**)", "Bash(git status:*)"])).toEqual(["Read(C:/Art/**)", "Read(//c/Art/**)", "Edit(./**)", "Bash(git status:*)"]);
  });

  it("denies git's ways out of the folder for its built-in rules, and leaves the owner's wider ones alone", () => {
    const d = gitDenies(["Bash(git diff:*)", "Bash(git log:*)", 'Bash(git -C "C:/x" diff:*)']);
    expect(d).toEqual(expect.arrayContaining(["Bash(git diff *--output*)", "Bash(git diff *--no-index*)", "Bash(git diff *--ext-diff*)", "Bash(git -C * diff *--output*)", "Bash(git log *--output*)"]));
    expect(gitDenies(["Bash(git diff:*)", "Bash(git:*)"])).toEqual([]);
    expect(gitDenies(["Bash"])).toEqual([]);
    expect(gitDenies(["Bash(git diff --no-index:*)"])).not.toContain("Bash(git diff *--no-index*)");
  });

  it("keeps a git-only run's file tools out of the repo's git data", () => {
    expect(gitDataDenies(["Edit(./**)", "Bash(git add:*)"], ["/w/a"], "linux")).toEqual(["Edit(//w/a/.git)", "Edit(//w/a/.git/**)"]);
    expect(gitDataDenies(["Bash(git add:*)", "Bash(npm test)"], ["/w/a"], "linux")).toEqual([]);
    expect(gitGuard(["Bash(git add:*)", "Bash(npm test)"])).toEqual({});
    expect(gitGuard(["Bash(git diff --no-index:*)"])).toEqual({});
  });

  const bash = process.platform === "win32" ? ["C:/Program Files/Git/bin/bash.exe"].find((p) => fs.existsSync(p)) : "bash";
  it.skipIf(!bash)("has git check its own arguments, whatever way the command was written", () => {
    const base = tmp();
    const repo = path.join(base, "r");
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(base, "out"), "TOPSECRET\n");
    fs.writeFileSync(path.join(repo, "a"), "a\n");
    const env = { ...process.env, ...gitGuard(GIT_BUILD_TOOLS), GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x" };
    // In one shell, since starting one is slow: each command's output, then a mark with how it ended.
    const run = (cmds: string[]) => {
      const r = spawnSync(bash!, ["-c", cmds.map((c) => `( ${c} ) 2>&1; echo "<<$?>>"`).join("\n")], { cwd: repo, env, encoding: "utf8" });
      return r.stdout.split(/<<(\d+)>>\r?\n/).slice(0, -1).reduce<{ out: string; code: number }[]>((l, x, i) => (i % 2 ? ((l.at(-1)!.code = Number(x)), l) : [...l, { out: x, code: -1 }]), []);
    };
    const fine = ["git init -q", "git add a", "git commit -qam 'from -F ../out and /etc'", "git diff", "git diff HEAD -- a", "git -C . --no-pager log -1", "echo hi > msg", "git commit -q --allow-empty -F msg", "git commit -q --allow-empty --author 'Y <y@y>' -m y"];
    expect(run(fine).map((r, i) => [fine[i], r.code])).toEqual(fine.map((c) => [c, 0]));
    const refused = [
      "git diff /dev/null ../out", "git diff a ../out", 'git diff a .".\"/out', "git diff a .\\./out", "git diff 'a' '..\\out'", "git -C . diff a C:/x", "git diff --no-ind a a", "cd .. && git diff out out",
      "git blame --conte ../out a", "git blame --ignore-revs-file=../out a", "git log --output=x", "git add --pathspec-from-file=../out",
      "git commit --allow-empty -F ../out", "git commit --allow-empty -qaF../out", "git commit --allow-empty --file=../out", "git commit --allow-empty -t ../out",
      "git -c alias.x='!cat ../out' x", "timeout 5 git diff a ../out",
    ];
    const got = run(refused);
    expect(got.map((r, i) => [refused[i], r.code, /Night Shift doesn't allow/.test(r.out), r.out.includes("TOPSECRET")])).toEqual(refused.map((c) => [c, 1, true, false]));
  }, 60_000);

  it("puts them on every run, with a skill's own folder readable and long instructions in a file", () => {
    const dir = tmp();
    const plugin = path.join(dir, "plugins", "staged", "x");
    const skills = [{ id: "a", name: "a", description: "", dir: plugin, pluginDir: plugin }];
    const { args, files } = agentCall(request(dir, { system: "s".repeat(20_001), skills, allowedTools: ["Read(./**)", "Bash(git diff:*)"] }), false, { home: dir });
    const rules = (n: string) => args[args.indexOf(n) + 1]!;
    expect(rules("--allowedTools")).toMatch(/plugins\/staged\/x\/\*\*\)/);
    expect(rules("--disallowedTools")).toMatch(/Read\(~\/\.ssh\/\*\*\)[\s\S]*secrets\.json[\s\S]*Bash\(git diff \*--output\*\)/);
    expect(args).not.toContain("--append-system-prompt");
    expect(files).toEqual([rules("--append-system-prompt-file")]);
    expect(fs.readFileSync(files[0]!, "utf8")).toMatch(/^s{100}/);
    expect(homeOf(path.join(dir, "providers", "cc"))).toBe(dir);
    expect(homeOf(path.join(dir, "other"))).toBeUndefined();
  });
});

describe("git hooks in a run", () => {
  it("knows a shell that is only git from one that can run code", () => {
    for (const rules of [[], ["Read", "mcp__x__y"], GIT_BUILD_TOOLS, READ_REPO_TOOLS, ["Bash(git -C C:/x commit:*)", 'Bash(git -C "C:/a b" commit:*)', "Bash(git --no-pager log *)"], ["Bash(git commit *)", "Bash(ls:*)", "Bash(cat *)", "Bash(pwd)"]]) expect(gitOnlyShell(rules), rules.join()).toBe(true);
    for (const rule of ["Bash", "Bash()", "Bash(*)", "Bash(:*)", "Bash(git)", "Bash(git:*)", "Bash(git *)", "Bash(git -C C:/x *)", "Bash(git -c *)", "Bash(npm test:*)", "Bash(node x.js)", "Bash(find:*)", "Bash(rg:*)", "Bash(ls*)", "Bash(ls && node x)", "Bash(./cat:*)", "PowerShell", "PowerShell(git commit:*)"]) expect(gitOnlyShell(["Bash(git commit:*)", rule]), rule).toBe(false);
  });

  it("don't run when git is all its shell may start, and are left alone when it can run code anyway", () => {
    const repo = tmp();
    const base = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
    const git = (env: NodeJS.ProcessEnv, ...args: string[]) => {
      const r = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trim();
    };
    git(base, "init", "-q");
    git(base, "config", "core.hooksPath", ".husky");
    fs.mkdirSync(path.join(repo, ".husky"));
    fs.writeFileSync(path.join(repo, ".husky", "pre-commit"), "#!/bin/sh\necho ran > hook-ran\n", { mode: 0o755 });
    const commit = (allowedTools: string[], env: Record<string, string> = {}) => {
      fs.rmSync(path.join(repo, "hook-ran"), { force: true });
      const e = agentEnv(base, { allowedTools, env }, () => {});
      git(e, "commit", "-q", "--allow-empty", "-m", "x");
      return { ran: fs.existsSync(path.join(repo, "hook-ran")), e };
    };
    expect(commit(["Bash(git commit:*)", "Bash(npm test:*)"]).ran).toBe(true);
    expect(commit(["Edit", "Bash(git commit:*)"]).ran).toBe(false);
    // Settings the owner passes the same way are kept, and can't bring the hooks back.
    const own = commit(["Bash(git commit:*)"], { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "x.mine", GIT_CONFIG_VALUE_0: "yes", GIT_CONFIG_KEY_1: "core.hooksPath", GIT_CONFIG_VALUE_1: ".husky" });
    expect(own.ran).toBe(false);
    expect(git(own.e, "config", "x.mine")).toBe("yes");
    expect(git(own.e, "config", "core.fsmonitor")).toBe("false");
  });
});

describe("following a program", () => {
  const node = (code: string, over: object = {}) => ({ file: process.execPath, args: ["-e", code], cwd: tmp(), env: process.env, input: "", timeoutMs: 20_000, ...over });

  it("survives a program that ends without reading a long prompt", async () => {
    const r = await execChild(node("process.exit(3)", { input: "x".repeat(2_000_000) }));
    expect(r).toMatchObject({ code: 3, timedOut: false, aborted: false });
  });

  it("reports a missing program once, and one that can't start at all", async () => {
    const dir = tmp();
    const log: string[] = [];
    const run = { args: [], env: process.env, timeoutMs: 5000, onLine: () => {}, log: (m: string) => log.push(m) };
    const r = await runAgent({ ...run, file: path.join(dir, "no-such"), req: request(dir) });
    expect(r.code).toBe(127);
    expect(fs.readFileSync(path.join(dir, "t", "s-1.jsonl"), "utf8").trim().split("\n")).toHaveLength(1);
    expect((await execChild(node("", { cwd: path.join(dir, "gone") }))).stderr).toMatch(/folder .*gone doesn't exist/);
    setSpawn(() => {
      throw new Error("EPERM");
    });
    expect(await runAgent({ ...run, file: "x", req: request(dir) })).toMatchObject({ code: 1, stderr: "EPERM" });
  });

  it("goes on when the transcript can't be written or a listener fails, and hides secrets everywhere", async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "t", "s-1.jsonl"), { recursive: true });
    const log: string[] = [];
    const seen: any[] = [];
    const secret = 'se"cret-1';
    const r = await runAgent({
      file: process.execPath,
      args: ["-e", `console.log(JSON.stringify({n:1,t:process.env.S}));console.log(JSON.stringify({n:2}));console.error(process.env.S)`],
      env: { ...process.env, S: secret },
      req: request(dir, { hide: [secret] }),
      timeoutMs: 20_000,
      onLine: (ev) => {
        seen.push(ev);
        throw new Error("bad listener");
      },
      log: (m) => log.push(m),
    });
    expect(r.code).toBe(0);
    expect(r.stderr.trim()).toBe("[secret]");
    expect(seen).toEqual([{ n: 1, t: "[secret]" }, { n: 2 }]);
    expect(log.filter((l) => /transcript/.test(l))).toHaveLength(1);
    expect(log.filter((l) => /bad listener/.test(l))).toHaveLength(1);
  });

  it("removes a run's temp files even when it can't start", async () => {
    const dir = tmp();
    const f = path.join(dir, "mcp.json");
    fs.writeFileSync(f, "token");
    await expect(runAgent({ file: "x", args: ["--allowedTools", "y".repeat(200_000)], env: {}, req: request(dir), timeoutMs: 1000, files: [f], onLine: () => {}, log: () => {} })).rejects.toThrow(/too long to start x[\s\S]*--allowedTools/);
    expect(fs.existsSync(f)).toBe(false);
  });

  it("stops at its time limit, and doesn't wait for a stream that never closes", async () => {
    const r = await execChild(node("setInterval(()=>{},1000)", { timeoutMs: 300 }));
    expect(r.timedOut).toBe(true);
    // A program whose `close` never comes, as something it started holds its output.
    vi.useFakeTimers();
    try {
      const child: any = Object.assign(new EventEmitter(), { stdin: null, stdout: null, stderr: null, kill: () => true });
      setSpawn(() => child);
      const c = startChild({ ...node(""), onStdout: () => {} });
      child.emit("exit", 0);
      await vi.advanceTimersByTimeAsync(11_000);
      expect(await c.done).toMatchObject({ code: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("measures a command line as Windows does", () => {
    expect(() => checkLength("p", ["--json-schema", '"'.repeat(16_000)], "win32")).toThrow(/Windows allows/);
    expect(() => checkLength("p", ["a".repeat(31_000)], "win32")).not.toThrow();
    expect(() => checkLength("p", ["a".repeat(100_000)], "linux")).not.toThrow();
  });
});

describe("a Claude Code result", () => {
  it("counts as finished only when it says success", () => {
    expect(resultProblem({ subtype: "success", is_error: false })).toBeNull();
    expect(resultProblem({ subtype: "error_max_turns", is_error: false, num_turns: 9 })).toMatch(/limit of 9 steps[\s\S]*Most steps per run/);
    expect(resultProblem({ subtype: "error_during_execution", is_error: true, errors: ["boom"] })).toBe("boom");
  });
  it("names the model asked for, else the one that cost most", () => {
    const u = { helper: { costUSD: 0.01, outputTokens: 900 }, main: { costUSD: 2, outputTokens: 10 } };
    expect(mainModel(u)).toBe("main");
    expect(mainModel(u, "helper")).toBe("helper");
    expect(mainModel(undefined)).toBeUndefined();
  });
});
