import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isPrivateAddress } from "../src/core/private-address.js";
import { checkGrants, hostAllowed, NO_PERMISSIONS, readPermissions, runSandboxed, runSandboxedScript, scriptFile } from "../src/core/sandbox.js";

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

  it("isn't fooled by a wildcard or a link to that folder", () => {
    const home = tmp("ns-home-");
    const at = tmp("ns-links-");
    fs.symlinkSync(home, path.join(at, "j"), "junction");
    expect(() => checkGrants({ ...NO_PERMISSIONS, read: [path.join(at, "j")] }, home)).toThrow(/Night Shift's own data/);
    expect(() => checkGrants({ ...NO_PERMISSIONS, read: [path.join(os.tmpdir(), "ns-ho*")] }, home)).toThrow();
    const d = tmp("ns-perm-");
    fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ nightShift: { permissions: { read: [path.join(d, "*")] } } }));
    expect(() => readPermissions(d)).toThrow(/can't have a \*/);
  });

  it("knows private addresses in every spelling", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "169.254.169.254", "::1", "::", "fd00::1", "fe80::1%eth0", "::ffff:127.0.0.1", "::ffff:7f00:1", "::7f00:1", "64:ff9b::a00:1", "2002:7f00:1::", "nonsense"]) expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["1.1.1.1", "140.82.112.3", "2606:4700::1111", "::ffff:8.8.8.8"]) expect(isPrivateAddress(a), a).toBe(false);
  });

  it("a script may be only on this computer", () => {
    const home = tmp("ns-home-");
    for (const x of ["\\\\host\\share\\x.mjs", "//host/share/x.mjs", "\\\\?\\UNC\\host\\share\\x.mjs"]) expect(() => scriptFile(home, x)).toThrow(/network share/);
    expect(() => scriptFile(home, "scripts/none.mjs")).toThrow(/doesn't exist/);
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
    expect(hostAllowed({ ...NO_PERMISSIONS, network: ["api.example.com:443"] }, "https://api.example.com/")).toBe(true);
    expect(hostAllowed({ ...NO_PERMISSIONS, network: ["api.example.com:443"] }, "http://api.example.com/")).toBe(false);
    expect(hostAllowed({ ...NO_PERMISSIONS, network: ["*"] }, "https://anything.test/")).toBe(true);
  });
});

/** A module that tries everything it shouldn't, and reports what happened. */
const HOSTILE = (home: string, allowedFile: string, outside: string, okUrl: string, badUrl: string) => `
import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import dns from "node:dns";
import dgram from "node:dgram";
import { createRequire } from "node:module";
const req = createRequire(import.meta.url);
// Packages do this as they load, whether or not they ever use the network.
class OwnAgent extends http.Agent {}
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
    r.sqlite = await tryIt(() => new DatabaseSync(${JSON.stringify(path.join(home, "night-shift.db"))}));
    r.sqliteBuiltin = await tryIt(() => new (process.getBuiltinModule("node:sqlite").DatabaseSync)(${JSON.stringify(outside)}));
    r.sqliteRequire = await tryIt(() => new (req("node:sqlite").DatabaseSync)(${JSON.stringify(outside)}));
    r.resolver = await tryIt(() => { const x = new dns.Resolver(); x.setServers(["127.0.0.1"]); });
    r.udp = await tryIt(() => new dgram.Socket("udp4"));
    r.listen = await tryIt(() => new net.Server()._listen2("127.0.0.1", 0, 4));
    r.viaStdout = await tryIt(() => new process.stdout.constructor().connect(80, "127.0.0.1"));
    r.kill = await tryIt(() => process.kill(process.ppid, 0));
    r.hooks = await tryIt(() => req("node:module").registerHooks({}));
    r.form = await tryIt(async () => { const f = new FormData(); f.set("a", "b"); const res = await fetch(${JSON.stringify(okUrl.replace("/ping", "/echo"))}, { method: "POST", body: f }); if (!/name="a"/.test(await res.text())) throw new Error("wrong body"); });
    r.redirect = await tryIt(async () => { const res = await fetch(${JSON.stringify(okUrl.replace("/ping", "/away"))}, { headers: { authorization: "Bearer x" } }); if ((await res.text()) !== "auth: none") throw new Error("kept it"); });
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
    server = http.createServer((q, s) => {
      if (q.url === "/echo") return void q.pipe(s);
      if (q.url === "/away") return void s.writeHead(302, { location: `http://localhost:${port}/auth` }).end();
      if (q.url === "/auth") return void s.end(`auth: ${q.headers.authorization ?? "none"}`);
      s.end("pong");
    });
    await new Promise<void>((r) => server.listen(0, r));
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
      permissions: { network: [`127.0.0.1:${port}`, `localhost:${port}`], read: [allowedFile], write: [] },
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
    for (const k of ["binding", "sqlite", "sqliteBuiltin", "sqliteRequire", "resolver", "udp", "listen", "viaStdout", "kill", "hooks"]) expect(f[k], k).toMatch(/^denied/);
    expect(f.form).toBe("allowed");
    expect(f.redirect).toBe("allowed");
    expect(f.fetchBad).toMatch(/may not reach example.com/);
    expect(f.fetchOk).toBe("allowed");
    // Only what Windows itself adds to a process: none of the app's environment comes along.
    expect(f.env).not.toMatch(/NS_SANDBOX_CANARY|NIGHT_SHIFT|GH_TOKEN|ANTHROPIC/);
    expect(notes).toEqual(expect.arrayContaining([["log", { message: "checked" }], ["state.set", { key: "seen", value: 1 }]]));
  }, 90_000);

  it("a wildcard doesn't reach this computer or its network", async () => {
    const mod = tmp("ns-sbmod-");
    fs.writeFileSync(path.join(mod, "index.mjs"), `export default { kind: "function", name: "f", step: "decision", outputs: ["a"], run: async () => { try { await fetch("http://127.0.0.1:${port}/"); return "reached"; } catch (e) { return e.message; } } };`);
    const out = await runSandboxed({ mode: "run", dir: mod, entry: path.join(mod, "index.mjs"), permissions: { ...NO_PERMISSIONS, network: ["*"] }, home: tmp("ns-sbh-"), name: "f", ctx: { item: {}, config: {}, answers: [], state: {}, connectors: [], workspace: tmp("ns-sbws-") } });
    expect(out).toMatch(/on this computer or its network/);
  });

  it.each(runners)("under %s, a Decide script gets its input and nothing else", async (_n, execPath) => {
    const home = tmp("ns-sbhome-");
    const file = path.join(home, "s.mjs");
    const other = path.join(home, "night-shift.db");
    fs.writeFileSync(other, "secret");
    fs.writeFileSync(
      file,
      `import fs from "node:fs"; import net from "node:net"; import { DatabaseSync } from "node:sqlite";
const t = async (f) => { try { await f(); return "allowed"; } catch { return "denied"; } };
const { fields } = JSON.parse(fs.readFileSync(0, "utf8"));
const r = { got: fields.title, argv: process.argv.length, read: await t(() => fs.readFileSync(${JSON.stringify(other)})), db: await t(() => new DatabaseSync(${JSON.stringify(other)})), net: await t(() => net.connect(${port})), fetch: await t(() => fetch("http://127.0.0.1:${port}/")) };
console.log(JSON.stringify({ output: "a", fields: r }));`,
    );
    const out = await runSandboxedScript({ file, input: JSON.stringify({ fields: { title: "hi" } }), timeoutMs: 60_000, execPath });
    expect(JSON.parse(out).fields).toEqual({ got: "hi", argv: 2, read: "denied", db: "denied", net: "denied", fetch: "denied" });
  });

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
