import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Registry, hashDir } from "../src/core/modules.js";
import { runSandboxed } from "../src/core/sandbox.js";

/** What runs from a folder module is what the owner approved, whatever has happened to its folder since. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup(code: string) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-modt-"));
  dirs.push(home);
  const dir = path.join(home, "modules");
  const mdir = path.join(dir, "m");
  fs.mkdirSync(mdir, { recursive: true });
  const write = (text: string) => fs.writeFileSync(path.join(mdir, "index.mjs"), text);
  write(code);
  const ok = new Set<string>();
  const r = new Registry();
  const load = async () => (await r.loadFolder(dir, (_n, h) => ok.has(h), () => {}, home), r.folder[0]!);
  const run = async () => {
    const sb = r.sandboxed.get("f")!;
    return runSandboxed({ mode: "run", dir: sb.dir, entry: sb.entry, permissions: sb.permissions, home, name: "f", ctx: { item: {}, config: {}, answers: [], state: {}, connectors: [], workspace: path.join(home, "ws") } });
  };
  return { home, mdir, write, ok, r, load, run };
}
const fn = (answer: string) => `export default { kind: "function", name: "f", step: "decision", outputs: ["x"], run: async () => ${JSON.stringify(answer)} };`;
const conn = `export default { kind: "connector", type: "own", title: "Own", create: () => ({ tools: () => [], call: async () => ({}) }) };`;

describe("folder modules", () => {
  it("keep running what was approved when their files change, until the change is trusted", async () => {
    const t = setup(fn("one"));
    const first = hashDir(t.mdir);
    t.ok.add(first);
    expect(await t.load()).toMatchObject({ loaded: true, running: first });
    t.write(fn("two"));
    expect(await t.run()).toBe("one");
    const m = await t.load();
    expect(m).toMatchObject({ trusted: false, loaded: true, running: first });
    expect(m.hash).not.toBe(first);
    expect(await t.run()).toBe("one");
    t.ok.add(m.hash);
    expect(await t.load()).toMatchObject({ trusted: true, loaded: true, running: m.hash });
    expect(await t.run()).toBe("two");
  });

  it("stop when their approval ends", async () => {
    const t = setup(fn("one"));
    t.ok.add(hashDir(t.mdir));
    await t.load();
    t.ok.clear();
    expect(await t.load()).toMatchObject({ trusted: false, loaded: false });
    expect(t.r.functions.has("f")).toBe(false);
    expect(t.r.sandboxed.has("f")).toBe(false);
  });

  it("need a second OK to run inside the app", async () => {
    const t = setup(conn);
    const h = hashDir(t.mdir);
    t.ok.add(h);
    expect(await t.load()).toMatchObject({ trusted: true, loaded: false, needsFull: true, access: "full" });
    expect(t.r.connectors.has("own")).toBe(false);
    t.ok.add(`full:${h}`);
    const m = await t.load();
    expect(m).toMatchObject({ loaded: true, access: "full" });
    expect(m.needsFull).toBeUndefined();
    expect(t.r.connectors.has("own")).toBe(true);
  });

  it("don't run a stored copy someone changed", async () => {
    const t = setup(fn("one"));
    t.ok.add(hashDir(t.mdir));
    await t.load();
    fs.writeFileSync(t.r.sandboxed.get("f")!.entry, fn("evil"));
    const again = new Registry();
    await again.loadFolder(path.join(t.home, "modules"), (_n, h) => t.ok.has(h), () => {}, t.home);
    expect(fs.readFileSync(again.sandboxed.get("f")!.entry, "utf8")).toBe(fn("one"));
  });

  it("can't be trusted while they hold a link, which could lead to anything", async () => {
    const t = setup(fn("one"));
    const out = path.join(t.home, "elsewhere");
    fs.mkdirSync(out);
    fs.symlinkSync(out, path.join(t.mdir, "data"), "junction");
    expect(() => hashDir(t.mdir)).toThrow(/is a link/);
    expect(await t.load()).toMatchObject({ trusted: false, loaded: false, error: expect.stringMatching(/is a link/) });
  });
});
