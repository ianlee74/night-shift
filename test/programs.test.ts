import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPrograms, detectClaude, detectCodex, newestProgram, findClaude, findCodex, parseRegPath, PROGRAMS } from "../src/providers/programs.js";

/** Finding Claude Code and Codex, and checking that they run. */

const win = process.platform === "win32";
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ns-programs-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const touch = (...p: string[]) => {
  fs.mkdirSync(path.dirname(path.join(...p)), { recursive: true });
  fs.writeFileSync(path.join(...p), "");
  return path.join(...p);
};

describe("programs", () => {
  it("prefers the newest compatible Codex, keeping discovery order for ties", () => {
    const rows = [
      { file: "old", version: "codex-cli 0.99.9" },
      { file: "broken", version: null },
      { file: "alpha", version: "codex-cli 0.177.3-alpha.9" },
      { file: "later", version: "codex-cli 0.177.3-alpha.10" },
    ];
    expect(newestProgram(rows)?.file).toBe("later");
    rows.push({ file: "stable", version: "codex-cli 0.177.3" }, { file: "tie", version: "0.177.3" });
    expect(newestProgram(rows)?.file).toBe("stable");
    expect(newestProgram([{ file: "broken", version: null }])).toBeUndefined();
  });

  it("probes an explicit program with its leading arguments", async () => {
    const cli = await detectCodex([process.execPath, "-e", "console.log('codex-cli 1.0.0')", "--"]);
    expect(cli).toEqual({ file: process.execPath, version: "codex-cli 1.0.0" });
  });

  it("says how to install each one, and never installs", () => {
    expect(PROGRAMS.map((p) => p.id)).toEqual(["claude-code", "codex"]);
    for (const p of PROGRAMS) {
      expect(p.installUrl).toMatch(/^https:\/\//);
      expect(p.installSteps.length).toBeGreaterThan(0);
    }
  });

  it.skipIf(!win)("finds claude.exe on the PATH, then where Claude Code's installer puts it, else the bare name", async () => {
    const bin = tmp();
    const exe = touch(bin, "claude.exe");
    expect(await findClaude({ PATH: bin })).toEqual([exe]);
    const home = tmp();
    const native = touch(home, ".local", "bin", "claude.exe");
    expect(await findClaude({ PATH: "", USERPROFILE: home })).toEqual([native]);
    expect(await findClaude({ PATH: "", USERPROFILE: tmp() })).toEqual(["claude.exe"]);
  });

  it.skipIf(!win)("finds the real program behind an npm claude.cmd shim", async () => {
    const bin = tmp();
    touch(bin, "claude.cmd");
    const exe = touch(bin, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    expect(await findClaude({ PATH: bin, USERPROFILE: tmp() })).toEqual([exe]);
  });

  describe.skipIf(!win)("the Claude desktop app's own copy", () => {
    const at = (local: string, v: string, build = "3c0bcad9fa80", app = "claude_abc") => path.join(local, "Claude-Data", app, "claude-code", v, build, "claude.exe");
    /** A real .exe that runs: node itself, linked (or copied) into place. */
    const runs = (file: string) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        fs.linkSync(process.execPath, file);
      } catch {
        fs.copyFileSync(process.execPath, file);
      }
      return file;
    };

    it("is found by its highest version, compared as numbers, whatever the other folders are called", async () => {
      const local = tmp();
      touch(at(local, "2.1.354"));
      const newest = touch(at(local, "2.1.1000", "ffff", "claude_other"));
      fs.mkdirSync(path.dirname(at(local, "2.2.0")), { recursive: true }); // an unfinished update
      touch(at(local, "tmp-download"));
      expect(await findClaude({ PATH: "", LOCALAPPDATA: local })).toEqual([newest]);
    });

    it("takes the most recent build of a version", async () => {
      const local = tmp();
      const old = touch(at(local, "2.1.354", "zzz"));
      fs.utimesSync(old, 1000, 1000);
      const recent = touch(at(local, "2.1.354", "aaa"));
      expect(await findClaude({ PATH: "", LOCALAPPDATA: local })).toEqual([recent]);
    });

    it("is used when the standalone copy doesn't run, and followed when the app updates", async () => {
      const [bin, local] = [tmp(), tmp()];
      touch(bin, "claude.exe");
      const env = { ...process.env, PATH: bin, USERPROFILE: tmp(), LOCALAPPDATA: local };
      const first = runs(at(local, "2.1.354"));
      expect(await detectClaude(undefined, env)).toEqual({ file: first, version: process.version });
      fs.rmSync(path.join(local, "Claude-Data", "claude_abc", "claude-code", "2.1.354"), { recursive: true });
      const next = runs(at(local, "2.1.355"));
      expect(await findClaude(env)).toEqual([next]);
    });

    it("doesn't replace a standalone copy of the same version", async () => {
      const [bin, local] = [tmp(), tmp()];
      const own = runs(path.join(bin, "claude.exe"));
      runs(at(local, "2.1.354"));
      expect(await findClaude({ ...process.env, PATH: bin, USERPROFILE: tmp(), LOCALAPPDATA: local })).toEqual([own]);
    });
  });

  it("uses a configured Claude Code as it is", async () => {
    expect(await detectClaude([process.execPath, "-e", "console.log('2.0.0 (Claude Code)')", "--"])).toEqual({ file: process.execPath, version: "2.0.0 (Claude Code)" });
  });

  it.skipIf(!win)("finds codex the way the Codex provider always has", async () => {
    const bin = tmp();
    const exe = touch(bin, "codex.exe");
    expect(await findCodex({ PATH: bin })).toEqual([exe]);
    expect(await findCodex({ PATH: "" })).toEqual(["codex.exe"]);
  });

  it("checks that a program runs, and says how to install one that doesn't", async () => {
    const rows = await checkPrograms();
    expect(rows.map((r) => r.id)).toEqual(["claude-code", "codex"]);
    for (const r of rows) {
      expect(r.installUrl).toMatch(/^https:\/\//);
      if (!r.found) expect(r.path).toBeUndefined();
    }
  });

  it.skipIf(!win)("counts a program as found only when --version succeeds, with its version", async () => {
    const bin = tmp();
    // A real .exe that prints a version: node itself, copied under the program's name.
    fs.copyFileSync(process.execPath, path.join(bin, "claude.exe"));
    // Only that one: not a Claude Code installed on this computer.
    vi.stubEnv("PATH", bin);
    vi.stubEnv("USERPROFILE", bin);
    vi.stubEnv("LOCALAPPDATA", bin);
    try {
      const [cc, cx] = await checkPrograms({ only: ["claude-code"] });
      expect(cx).toBeUndefined();
      // node prints "v22…" for --version.
      expect(cc).toMatchObject({ id: "claude-code", found: true, path: path.join(bin, "claude.exe") });
      expect(cc!.version).toMatch(/^v?\d+\./);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads the Path value from `reg query` output and expands %VARS%", () => {
    const out = "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\.local\\bin;C:\\Tools\r\n\r\n";
    expect(parseRegPath(out, { USERPROFILE: "C:\\Users\\me" })).toBe("C:\\Users\\me\\.local\\bin;C:\\Tools");
    expect(parseRegPath("ERROR: The system was unable to find the specified registry key or value.")).toBe("");
    expect(parseRegPath("    Path    REG_SZ    C:\\A;C:\\B")).toBe("C:\\A;C:\\B");
  });
});
