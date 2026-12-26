import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { callBridge } from "../src/bridge/client.js";
import { callPipe } from "../src/cli/client.js";
import { plain, table as textTable } from "../src/cli/format.js";
import { Bridges } from "../src/core/bridge.js";
import type { Gateway } from "../src/core/gateway.js";
import { ExportRefused, scanSecrets } from "../src/core/secret-scan.js";
import { exportDoc } from "../src/core/backup.js";
import { openTarget, revealPath } from "../src/host/files.js";
import { startPipeServer } from "../src/host/pipe.js";
import { ensureToken, ownerOnly } from "../src/host/token.js";
import { HostRestarts } from "../src/main/host-restarts.js";
import { currentPipe, files, newPipeName, pipeName } from "../src/shared/home.js";
import { linkify } from "../src/shared/links.js";
import { SECRET_VALUE, scrub } from "../src/shared/secrets-shape.js";

/** What comes in over the edges of the app: the command pipe, links in item text, the terminal, files that leave. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ns-edge-"));
const servers: net.Server[] = [];
afterAll(() => {
  for (const s of servers) s.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
const TOKEN = "a".repeat(64);
const serve = async (isBridge?: (t: string) => boolean) => {
  const pipe = newPipeName(tmp, true);
  servers.push(await startPipeServer(pipe, TOKEN, () => ({ echo: { access: "read", summary: "", run: (a: any) => ({ size: a.text.length }) } }) as never, async (_t, _op, a: any) => ({ size: a.args.text.length }), isBridge));
  return pipe;
};
const raw = (pipe: string, text: string) =>
  new Promise<string>((resolve, reject) => {
    const s = net.connect(pipe, () => s.write(text));
    let got = "";
    s.setEncoding("utf8").on("data", (d: string) => {
      got += d;
      if (got.includes("\n")) (s.destroy(), resolve(got));
    });
    s.on("error", reject);
  });

describe("the command pipe", () => {
  it("has a new name at each start, told only by the home", () => {
    const home = path.join(tmp, "h");
    fs.mkdirSync(home);
    const [a, b] = [newPipeName(home, false), newPipeName(home, false)];
    expect(a).not.toBe(b);
    expect(currentPipe(home, false)).toBe(pipeName(home, false));
    fs.writeFileSync(files.pipe(home), a);
    expect(currentPipe(home, false)).toBe(a);
  });

  it("takes a large request with a good token, and says so when one is too large", async () => {
    const pipe = await serve((t) => t === "run-token");
    const text = "x".repeat(5 * 1024 * 1024);
    expect(await callPipe(pipe, TOKEN, "echo", { text })).toEqual({ ok: true, result: { size: text.length } });
    expect(await callBridge(pipe, "run-token", "call", { args: { text } })).toEqual({ size: text.length });
    const r = await callPipe(pipe, "b".repeat(64), "echo", { text });
    expect(r).toMatchObject({ ok: false, error: { code: "too_large" } });
    await expect(callBridge(pipe, "other", "call", { args: { text } })).rejects.toThrow(/too large/);
  });

  it("answers a line that is JSON but no request", async () => {
    const pipe = await serve();
    for (const line of ["null", "7", '"x"']) expect(await raw(pipe, `${line}\n`)).toMatch(/bad_request/);
  });

  it("a caller hears at once that the app has gone", async () => {
    const pipe = newPipeName(tmp, true);
    const s = net.createServer((c) => c.once("data", () => c.destroy()));
    servers.push(s);
    await new Promise<void>((r) => s.listen(pipe, r));
    const t = Date.now();
    await expect(callPipe(pipe, TOKEN, "x", {}, 20_000)).rejects.toThrow();
    await expect(callBridge(pipe, "t", "list", {}, 20_000)).rejects.toThrow();
    expect(Date.now() - t).toBeLessThan(5000);
  });

  it("the token file stays readable by its owner after others are shut out", async () => {
    const f = path.join(tmp, "install-token");
    const t = ensureToken(f);
    await ownerOnly(f);
    expect(fs.readFileSync(f, "utf8")).toBe(t);
    expect(ensureToken(f)).toBe(t);
  });
});

describe("tool names of a run", () => {
  it("two long names that start the same stay apart", async () => {
    const long = "a_very_long_tool_name_that_goes_on_and_on_for_more_than_sixty_four_characters";
    const called: string[] = [];
    const gateway = {
      handle: () => ({ name: "C", tools: async () => [`${long}_one`, `${long}_two`, "short"].map((name) => ({ name, access: "read", description: "" })) }),
      call: async (_p: unknown, _connector: string, tool: string) => called.push(tool),
    } as unknown as Gateway;
    const b = new Bridges(gateway);
    const token = b.open({ worker: {} as never, dryRun: false, connectors: ["c"], workId: 1 });
    const names = (await b.list(token)).map((t) => t.name);
    expect(new Set(names).size).toBe(3);
    expect(names.every((n) => n.length <= 64)).toBe(true);
    expect(names[2]).toBe("c__short");
    await b.call(token, names[0]!, {});
    expect(called[0]).toBe(`${long}_one`);
    expect(b.known(token)).toBe(true);
    b.revoke(token);
    expect(b.known(token)).toBe(false);
  });
});

describe("links to other computers", () => {
  const REMOTE = ["\\\\evil\\share\\report.html", "//evil/share/report.html", "file:////evil/share/a.html", "\\\\?\\C:\\a.html"];
  it("are never made from item text", () => {
    for (const p of REMOTE) for (const text of [`see "${p}" now`, `see \`${p}\` now`, `see ${p} now`]) for (const t of linkify(text)) if (t.t === "path") expect(t.open, text).not.toMatch(/^[\\/]{2}/);
    expect(linkify('see "C:\\work\\a.html"').some((t) => t.t === "path")).toBe(true);
  });
  it("are refused before anything looks at them", () => {
    for (const p of REMOTE.filter((x) => !x.startsWith("file"))) {
      expect(() => openTarget([tmp], p)).toThrow(/another computer/);
      expect(() => revealPath([tmp], p, { execFile: () => {} })).toThrow(/another computer/);
    }
  });
});

describe("text in the terminal", () => {
  it("has no escape codes from outside", () => {
    const evil = "\u001b[2J\u001b]0;owned\u0007Fix\r\u009b1m it\u202e";
    expect(textTable(plain([{ title: evil }]), ["title"])).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/);
    expect(plain({ a: ["x\ny\tz"], n: 1, z: null })).toEqual({ a: ["x\ny\tz"], n: 1, z: null });
  });
});

describe("keys in what leaves the computer", () => {
  const key = `ghp_${randomBytes(15).toString("hex")}`;
  const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----";
  it("a private key is recognised, and hidden whole", () => {
    expect(SECRET_VALUE.test(pem)).toBe(true);
    expect(scrub(`a ${pem} b ${key}`)).toBe("a [secret] b [secret]");
    expect(scrub(JSON.stringify({ k: pem }))).toBe('{"k":"[secret]"}');
    expect(scanSecrets({ a: { b: [pem] }, c: "fine" })).toEqual(["a.b[0]"]);
  });
  it("a pipeline whose connection holds one isn't exported", () => {
    const conn = { id: "helper", name: "Helper", type: "mcp", config: { env: { TOKEN: key } }, enabled: true };
    const store = { getConfig: (kind: string) => (kind === "connector" ? conn : undefined) } as never;
    const registry = { connectors: new Map() } as never;
    const p = { id: "p", name: "Pipe", triggers: [{ id: "t", kind: "connector", connector: "helper" }], steps: [], edges: [] } as never;
    expect(() => exportDoc(store, registry, [], p)).toThrow(ExportRefused);
    expect(() => exportDoc(store, registry, [], p)).toThrow(/connections\.helper\.env\.TOKEN/);
    conn.config = { env: { TOKEN: "" } };
    expect(exportDoc(store, registry, [], p).yaml).toMatch(/helper/);
  });
});

describe("an engine that keeps stopping", () => {
  it("is started less and less often, then not at all until the owner says so", () => {
    const r = new HostRestarts();
    expect([1, 2, 3, 4, 5, 6].map(() => r.next(500))).toEqual([1000, 2000, 5000, 15_000, 30_000, null]);
    r.reset();
    expect(r.next(500)).toBe(1000);
    expect(r.next(500)).toBe(2000);
    expect(r.next(10 * 60_000)).toBe(1000);
  });
});
