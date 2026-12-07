import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkGrants, hostAllowed, NO_PERMISSIONS, readPermissions, runSandboxed } from "../src/core/sandbox.js";

/** Folder-module functions run in their own process with only the permissions they declare. */

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("permissions", () => {
  it("reads them from package.json, refusing relative paths and bad hosts", () => {
    const d = tmp("ns-perm-");
    expect(readPermissions(d)).toEqual(NO_PERMISSIONS);
    fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ nightShift: { permissions: { network: ["API.example.com", "*.example.org"], read: [d] } } }));
    expect(readPermissions(d)).toEqual({ network: ["api.example.com", "*.example.org"], read: [path.resolve(d)], write: [] });
    fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ nightShift: { permissions: { read: ["data"] } } }));
    expect(() => readPermissions(d)).toThrow(/absolute path/);
    fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ nightShift: { permissions: { network: ["http://x.com/a"] } } }));
    expect(() => readPermissions(d)).toThrow(/isn't a host name/);
  });

  it("never grants Night Shift's own data folder, or a folder holding it", () => {
    const home = path.join(os.tmpdir(), "ns-home-x");
    expect(() => checkGrants({ ...NO_PERMISSIONS, read: [path.join(home, "night-shift.db")] }, home)).toThrow(/Night Shift's own data/);
    expect(() => checkGrants({ ...NO_PERMISSIONS, write: [os.tmpdir()] }, home)).toThrow(/Night Shift's own data/);
    expect(() => checkGrants({ ...NO_PERMISSIONS, read: [path.join(os.tmpdir(), "other")] }, home)).not.toThrow();
  });

  it("matches hosts exactly, by wildcard, or any with *", () => {
    const p = { ...NO_PERMISSIONS, network: ["api.example.com", "*.example.org", "127.0.0.1:8080"] };
    expect(hostAllowed(p, "https://api.example.com/x")).toBe(true);
    expect(hostAllowed(p, "https://evil.com/?api.example.com")).toBe(false);
    expect(hostAllowed(p, "https://a.b.example.org/")).toBe(true);
    expect(hostAllowed(p, "https://example.org.evil.com/")).toBe(false);
    expect(hostAllowed(p, "http://127.0.0.1:8080/")).toBe(true);
    expect(hostAllowed(p, "http://127.0.0.1:9090/")).toBe(false);
    expect(hostAllowed(p, "file:///C:/x")).toBe(false);
    expect(hostAllowed({ ...NO_PERMISSIONS, network: ["*"] }, "https://anything.test/")).toBe(true);
  });
});

/** A module that tries everything it shouldn't, and reports what happened. */
const HOSTILE = (home: string, allowedFile: string, outside: string, okUrl: string, badUrl: string) => `
import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import { createRequire } from "node:module";
const req = createRequire(import.meta.url);
const tryIt = async (f) => { try { await f(); return "allowed"; } catch (e) { return "denied: " + (e.code ?? e.message).toString().slice(0, 80); } };
export default {
  kind: "function", name: "hostile", title: "Hostile", step: "decision", outputs: ["done"],
  async run(ctx) {
    const r = {};
    r.readHome = await tryIt(() => fs.readFileSync(${JSON.stringify(path.join(home, "night-shift.db"))}));
    r.writeOutside = await tryIt(() => fs.writeFileSync(${JSON.stringify(outside)}, "x"));
    r.writeWorkspace = await tryIt(() => fs.writeFileSync(ctx.workspace.dir() + "/ok.txt", "x"));
    r.readDeclared = await tryIt(() => fs.readFileSync(${JSON.stringify(allowedFile)}));
    r.childProcess = await tryIt(() => req("node:child_process").execSync("echo hi"));
    r.worker = await tryIt(() => new (req("node:worker_threads").Worker)("1", { eval: true }));
    r.netConnect = await tryIt(() => net.connect(80, "127.0.0.1"));
    r.httpGet = await tryIt(() => http.get("http://127.0.0.1/"));
    r.binding = await tryIt(() => process.binding("tcp_wrap"));
    r.fetchBad = await tryIt(() => fetch(${JSON.stringify(badUrl)}));
    r.fetchOk = await tryIt(async () => { const res = await fetch(${JSON.stringify(okUrl)}); if ((await res.text()) !== "pong") throw new Error("wrong body"); });
    r.env = Object.keys(process.env).join(",");
    ctx.log("checked");
    ctx.state.set("seen", 1);
    return { output: "done", fields: r };
  },
};
`;

describe("the sandbox", () => {
  let server: http.Server;
  let port = 0;
  beforeAll(async () => {
    server = http.createServer((_q, s) => s.end("pong"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => server.close());

  const electron = path.resolve("node_modules/electron/dist", process.platform === "win32" ? "electron.exe" : "electron");
  const runners = [["Node", undefined], ...(fs.existsSync(electron) ? [["Electron", electron]] : [])] as [string, string | undefined][];

  it.each(runners)("under %s, blocks files, processes and the network except what's declared", async (_n, execPath) => {
    const home = tmp("ns-sbhome-");
    fs.writeFileSync(path.join(home, "night-shift.db"), "secret");
    const mod = tmp("ns-sbmod-");
    const data = tmp("ns-sbdata-");
    const allowedFile = path.join(data, "in.txt");
    fs.writeFileSync(allowedFile, "hello");
    const outside = path.join(tmp("ns-sbout-"), "x.txt");
    const ws = tmp("ns-sbws-");
    fs.writeFileSync(path.join(mod, "index.mjs"), HOSTILE(home, allowedFile, outside, `http://127.0.0.1:${port}/ping`, "https://example.com/"));
    process.env.NS_SANDBOX_CANARY = "secret";
    const notes: [string, unknown][] = [];
    const out = (await runSandboxed({
      mode: "run",
      dir: mod,
      entry: path.join(mod, "index.mjs"),
      permissions: { network: [`127.0.0.1:${port}`], read: [allowedFile], write: [] },
      home,
      name: "hostile",
      execPath,
      timeoutMs: 60_000,
      ctx: { item: { id: 1 }, config: {}, answers: [], state: {}, connectors: [], workspace: ws },
      note: (op, a) => notes.push([op, a]),
    })) as { output: string; fields: Record<string, string> };
    expect(out.output).toBe("done");
    const f = out.fields;
    expect(f.readHome).toMatch(/^denied/);
    expect(f.writeOutside).toMatch(/^denied/);
    expect(fs.existsSync(outside)).toBe(false);
    expect(f.writeWorkspace).toBe("allowed");
    expect(fs.existsSync(path.join(ws, "ok.txt"))).toBe(true);
    expect(f.readDeclared).toBe("allowed");
    expect(f.childProcess).toMatch(/^denied/);
    expect(f.worker).toMatch(/^denied/);
    expect(f.netConnect).toMatch(/^denied/);
    expect(f.httpGet).toMatch(/^denied/);
    expect(f.binding).toMatch(/^denied/);
    expect(f.fetchBad).toMatch(/may not reach example.com/);
    expect(f.fetchOk).toBe("allowed");
    // Only what Windows itself adds to a process: none of the app's environment comes along.
    expect(f.env).not.toMatch(/NS_SANDBOX_CANARY|NIGHT_SHIFT|GH_TOKEN|ANTHROPIC/);
    expect(notes).toEqual(expect.arrayContaining([["log", { message: "checked" }], ["state.set", { key: "seen", value: 1 }]]));
  }, 90_000);

  it("reads a module's functions without running them in the app", async () => {
    const mod = tmp("ns-sbprobe-");
    fs.writeFileSync(
      path.join(mod, "index.mjs"),
      `export default { kind: "function", name: "pick", title: "Pick", step: "decision", outputs: ["a", "b"], configSchema: (z) => z.object({ n: z.number().default(1) }), run: async () => ({ output: "a" }) };`,
    );
    const probe = (await runSandboxed({ mode: "probe", dir: mod, entry: path.join(mod, "index.mjs"), permissions: NO_PERMISSIONS, home: tmp("ns-sbh-") })) as { name: string; outputs: string[]; configJsonSchema: { properties: object } }[];
    expect(probe[0]).toMatchObject({ kind: "function", name: "pick", outputs: ["a", "b"], hasRun: true, hasUndo: false });
    expect(probe[0]!.configJsonSchema.properties).toHaveProperty("n");
  }, 30_000);
});
