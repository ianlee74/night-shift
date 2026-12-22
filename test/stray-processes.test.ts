import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { namesPathIn, type Proc, stopStrayProcesses, strayRoots } from "../src/core/stray-processes.js";

vi.setConfig({ testTimeout: 60_000 });

const win = process.platform === "win32";
const WT = win ? "D:\\worktrees\\rr\\705-build\\rr" : "/work/rr/705-build/rr";
const at = (...p: string[]) => path.join(WT, ...p);

describe("namesPathIn", () => {
  it("matches the folder and paths under it, not a folder that only starts the same", () => {
    expect(namesPathIn(`node ${at("server", "main.mjs")}`, WT)).toBe(true);
    expect(namesPathIn(`godot --path "${WT}"`, WT)).toBe(true);
    expect(namesPathIn(`node ${WT}2${path.sep}main.mjs`, WT)).toBe(false);
    expect(namesPathIn("node tools/play.mjs", WT)).toBe(false);
  });
});

describe("strayRoots", () => {
  const ENGINE = 35260;
  it("finds the tree an AI run left behind: a dev server's supervisor started with relative paths, and its children", () => {
    // What item 705 left: `node tools/with-content.mjs tools/play.mjs` (its parent, the run's shell, gone),
    // with servers and a headless Godot that name the worktree. A live agent in another worktree, under the engine.
    const procs: Proc[] = [
      { pid: ENGINE, ppid: 1, name: "Night Shift.exe", cmd: "Night Shift.exe" },
      { pid: 44200, ppid: 76856, name: "node.exe", cmd: "node  tools/with-content.mjs tools/play.mjs --host-only" },
      { pid: 60420, ppid: 44200, name: "node.exe", cmd: `node ${at("server", "node", "main.mjs")}` },
      { pid: 23212, ppid: 44200, name: "node.exe", cmd: `node ${at("server", "node", "main.mjs")}` },
      { pid: 46412, ppid: 44200, name: "godot.exe", cmd: `${at("ai-work", "godot.exe")} --headless --path ${at("game")}` },
      { pid: 60588, ppid: ENGINE, name: "claude.exe", cmd: `claude ${WT} --permission-mode dontAsk` },
      { pid: 60600, ppid: 60588, name: "node.exe", cmd: `node ${at("tools", "check.mjs")}` },
      { pid: 999, ppid: 1, name: "pwsh.exe", cmd: "pwsh" },
    ];
    expect(strayRoots(procs, WT, [ENGINE])).toEqual([44200]);
  });

  it("never picks this app or a process under it", () => {
    const procs: Proc[] = [
      { pid: ENGINE, ppid: 1, name: "node.exe", cmd: `node ${at("x.mjs")}` },
      { pid: 2, ppid: ENGINE, name: "node.exe", cmd: `node ${at("y.mjs")}` },
    ];
    expect(strayRoots(procs, WT, [ENGINE])).toEqual([]);
  });

  it("doesn't climb into a parent of another program, such as the shell that started it", () => {
    const procs: Proc[] = [
      { pid: 10, ppid: 1, name: "pwsh.exe", cmd: "pwsh" },
      { pid: 11, ppid: 10, name: "node.exe", cmd: `node ${at("serve.mjs")}` },
    ];
    expect(strayRoots(procs, WT, [ENGINE])).toEqual([11]);
  });

  it("doesn't take a parent of the same program whose own parent still runs (a tool that is still working)", () => {
    const procs: Proc[] = [
      { pid: 1, ppid: 0, name: "init", cmd: "init" },
      { pid: 20, ppid: 1, name: "node.exe", cmd: "node vitest" },
      { pid: 21, ppid: 20, name: "node.exe", cmd: "node worker" },
      { pid: 22, ppid: 21, name: "node.exe", cmd: `node ${at("hold.js")}` },
    ];
    expect(strayRoots(procs, WT, [ENGINE])).toEqual([22]);
  });
});

describe("stopStrayProcesses", () => {
  it("stops a process left running from inside a folder, so the folder can be deleted", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-stray-"));
    const script = path.join(dir, "hold.js");
    fs.writeFileSync(script, "setInterval(() => {}, 1000);\n");
    const child = spawn(process.execPath, [script], { cwd: dir, stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 500));
    const exited = new Promise((r) => child.once("exit", r));
    // This test process is its parent, so nothing is protected here.
    expect(await stopStrayProcesses(dir, [])).toBe(1);
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
    expect(fs.existsSync(dir)).toBe(false);
  });
});
