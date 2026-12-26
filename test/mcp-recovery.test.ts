import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpClient, httpTransport, stdioTransport } from "../src/connectors/mcp-client.js";
import mcp from "../src/connectors/mcp.js";
import { startOf } from "../src/connectors/program.js";
import script from "../src/connectors/script.js";
import { run } from "../src/github/exec.js";

/** An MCP server that restarts, isn't there yet, or keeps its answer's stream open; and Windows' `.cmd` programs. */

const FAKE = path.resolve("test/fixtures/fake-mcp.mjs");
const win = process.platform === "win32";
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-mcp-"));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}
const until = async (f: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; !f(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error("timed out");
};
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

describe("an MCP server at a web address", () => {
  /** `forget()` restarts it: it knows no session from before. */
  async function server(o: { gone?: number; sse?: boolean; forgetful?: number } = {}) {
    let sessions = new Set<string>();
    let n = 0;
    const calls: string[] = [];
    const s = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d)).on("end", () => {
        const m = JSON.parse(body || "{}");
        const sid = req.headers["mcp-session-id"] as string | undefined;
        calls.push(m.method ?? req.method);
        if (m.method === "initialize") {
          if (sid) return res.writeHead(400).end();
          const id = `s${++n}`;
          if (n === 1 || !o.forgetful || o.forgetful-- <= 0) sessions.add(id);
          return res.writeHead(200, { "content-type": "application/json", "mcp-session-id": id }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} }));
        }
        if (!sid || !sessions.has(sid)) return res.writeHead(o.gone ?? 404).end(o.gone === 400 ? "Bad Request: No valid session ID provided" : "");
        if (m.id === undefined) return res.writeHead(202).end();
        const answer = JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `ok ${sid}` }] } });
        if (!o.sse) return res.writeHead(200, { "content-type": "application/json" }).end(answer);
        // Stays open after the answer, which comes in two pieces.
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`: hello\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\ndata: ${answer.slice(0, 20)}`);
        setTimeout(() => res.write(`${answer.slice(20)}\r\n\r\n`), 30);
      });
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    cleanup.push(() => (s.closeAllConnections(), s.close()));
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`;
    return { client: new McpClient(httpTransport(url, async () => ({}))), calls, forget: () => (sessions = new Set()) };
  }
  const said = async (c: McpClient, ms?: number) => (await c.callTool("t", {}, ms)).content?.[0]?.text;

  it.each([404, 400])("starts a new session when a restarted server answers %i, and sends the call again once", async (gone) => {
    const { client, calls, forget } = await server({ gone });
    expect(await said(client)).toBe("ok s1");
    forget();
    calls.length = 0;
    // Both find the old session gone; they share the new one.
    expect(await Promise.all([said(client), said(client)])).toEqual(["ok s2", "ok s2"]);
    expect(calls.filter((c) => c === "initialize")).toHaveLength(1);
    expect(calls.filter((c) => c === "tools/call")).toHaveLength(4);
  });

  it("isn't stuck after the server forgot the new session too", async () => {
    const { client, forget } = await server({ forgetful: 1 });
    expect(await said(client)).toBe("ok s1");
    forget();
    await expect(said(client)).rejects.toThrow(/doesn't know the session/);
    expect(await said(client)).toBe("ok s3");
  });

  it("takes the answer from a stream the server keeps open", async () => {
    const { client } = await server({ sse: true });
    expect(await said(client, 3000)).toBe("ok s1");
  });
});

describe("an MCP server that is a program", () => {
  it("is started again once it exists", async () => {
    const dir = tmp();
    const exe = path.join(dir, win ? "srv.cmd" : "srv");
    const c = new McpClient(stdioTransport(path.join(dir, "srv"), [], {}, undefined, () => {}));
    cleanup.push(() => c.close());
    await expect(c.listTools()).rejects.toThrow(/Can't start the MCP server/);
    fs.writeFileSync(exe, win ? `@"${process.execPath}" "${FAKE}"\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${FAKE}"\n`, { mode: 0o755 });
    expect((await c.listTools()).map((t) => t.name)).toContain("echo");
    expect((await c.callTool("echo", { text: "hi" })).content?.[0]?.text).toBe("echo: hi");
  });

  it("starts one program however many ask at once, and closing ends what it started too", async () => {
    const dir = tmp();
    const file = path.join(dir, "parent.mjs");
    const pids = path.join(dir, "pids");
    // The server's real work is often in a child: npx, say, starts the server it fetched.
    fs.writeFileSync(file, `import { spawn } from "node:child_process";import fs from "node:fs";
const c = spawn(process.execPath, [${JSON.stringify(FAKE)}], { stdio: "inherit" });
const idle = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
fs.appendFileSync(${JSON.stringify(pids)}, [process.pid, c.pid, idle.pid].join(" ") + "\\n");`);
    const c = await mcp.create({ id: "m", name: "M", config: mcp.configSchema!(z).parse({ command: process.execPath, args: [file], secretEnv: { TOKEN: "token" } }), secret: async () => "x", log: () => {}, z });
    await Promise.all([c.status!(), c.status!(), c.tools()]);
    const lines = fs.readFileSync(pids, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const all = lines[0]!.split(" ").map(Number);
    expect(all.every(alive)).toBe(true);
    await c.close!();
    await until(() => !all.some(alive));
  });
});

describe("a program that takes too long", () => {
  it("is stopped with everything it started", async () => {
    const dir = tmp();
    const file = path.join(dir, "slow.mjs");
    const pid = path.join(dir, "pid");
    fs.writeFileSync(file, `import { spawn } from "node:child_process";import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(pid)}, String(spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }).pid));setInterval(() => {}, 1000);`);
    const c = await script.create({ id: "s", name: "S", config: script.configSchema!(z).parse({ command: process.execPath, args: [file], timeoutSec: 2 }), secret: async () => undefined, log: () => {}, z });
    await expect(c.intake!.poll({}, null)).rejects.toThrow(/took longer than 2 seconds/);
    await until(() => !alive(Number(fs.readFileSync(pid, "utf8"))));
  });
});

describe.runIf(win)("a .cmd program on Windows", () => {
  const shimFor = (js: string) =>
    `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${js}" %*\r\n`;
  const env = (dir: string) => ({ ...process.env, Path: undefined, PATH: `${dir};${process.env.PATH ?? process.env.Path}` });

  it("is started through node when npm wrote it, so any argument is safe", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "tool.js"), "");
    fs.writeFileSync(path.join(dir, "tool.cmd"), shimFor("tool.js"));
    const args = ['a "b" & c', "%PATH%"];
    expect(startOf("tool", args, env(dir))).toEqual({ file: "node", args: [path.join(dir, "tool.js"), ...args] });
    fs.writeFileSync(path.join(dir, "npx.cmd"), "whatever npm puts here next");
    fs.mkdirSync(path.join(dir, "node_modules/npm/bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules/npm/bin/npx-cli.js"), "");
    fs.writeFileSync(path.join(dir, "node.exe"), "");
    expect(startOf("npx", ["-y", "x"], env(dir))).toEqual({ file: path.join(dir, "node.exe"), args: [path.join(dir, "node_modules/npm/bin/npx-cli.js"), "-y", "x"] });
    // A program by that name comes first, and nothing by that name is left to fail as before.
    fs.writeFileSync(path.join(dir, "tool.exe"), "");
    expect(startOf("tool", args, env(dir))).toEqual({ file: "tool", args });
    expect(startOf("no-such-tool-ns", args, env(dir))).toEqual({ file: "no-such-tool-ns", args });
  });

  it("goes through cmd.exe otherwise, with its arguments as they are or not at all", async () => {
    const dir = path.join(tmp(), "with space");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "show.js"), "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
    fs.writeFileSync(path.join(dir, "show.cmd"), `@"${process.execPath}" "%~dp0show.js" %*\r\n`);
    const args = ["-y", "two words", "(x)", "end\\", "", "a,b;c=d"];
    const c = await script.create({ id: "s", name: "S", config: script.configSchema!(z).parse({ command: path.join(dir, "show.cmd"), args }), secret: async () => undefined, log: () => {}, z });
    await expect(c.intake!.poll({}, null)).rejects.toThrow(/item 1 isn't a JSON object/);
    const to = startOf(path.join(dir, "show"), args);
    expect(to.windowsVerbatimArguments).toBe(true);
    const { spawnSync } = await import("node:child_process");
    expect(JSON.parse(spawnSync(to.file, to.args, { windowsVerbatimArguments: true, encoding: "utf8" }).stdout)).toEqual(args);
    for (const bad of ["a&calc", 'a"b', "%PATH%", "a|b", "a\nb", "!x!"]) expect(() => startOf(path.join(dir, "show.cmd"), [bad]), bad).toThrow(/batch file/);
  });
});

it("a program that ends without reading what it's sent doesn't take the app with it", async () => {
  const r = await run(process.execPath, ["-e", "process.exit(3)"], { input: "x".repeat(5_000_000) });
  expect(r.code).toBe(3);
});
