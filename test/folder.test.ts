import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { BUILTINS } from "../src/builtin/index.js";
import folder, { FolderFs, folderTools, inside } from "../src/connectors/folder.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { startPipeServer } from "../src/host/pipe.js";
import type { ConnectorImpl } from "../src/sdk/index.js";
import { pipeName } from "../src/shared/home.js";

/**
 * The folder path end to end: the Folder connector on its own (paths, tools, intake, claims), then
 * a pipeline that takes dropped files in and writes and moves files with folder actions.
 */

const BRIDGE = path.resolve("src/bridge/main.ts");
const TSX = import.meta.resolve("tsx");

let dirs: string[] = [];
let cleanup: (() => void | Promise<void>)[] = [];
const saved = { ...process.env };
afterEach(async () => {
  for (const c of cleanup) await c();
  cleanup = [];
  process.env = { ...saved };
  await new Promise((r) => setTimeout(r, 100));
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  dirs = [];
});

function tmp(prefix: string) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}

async function open(config: Record<string, unknown>, changed?: () => void): Promise<ConnectorImpl> {
  const impl = await folder.create({
    id: "f",
    name: "F",
    config: folder.configSchema!(z).parse(config),
    secret: async () => undefined,
    log: () => {},
    z,
    changed,
  });
  cleanup.push(() => impl.close?.());
  return impl;
}

/** A call's input as the gateway hands it over: with only what the tool declares. */
const declared = (tool: string, input: unknown) => folderTools().find((t) => t.name === tool)!.input!(z).parse(input);

/** Back-dates a file so it counts as settled. */
function settle(file: string) {
  const t = new Date(Date.now() - 60_000);
  fs.utimesSync(file, t, t);
}

function put(dir: string, rel: string, content: string | Buffer, settled = true) {
  const f = path.join(dir, ...rel.split("/"));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
  if (settled) settle(f);
  return f;
}

describe("Folder connector", () => {
  it("keeps every tool path inside the folder", async () => {
    const dir = tmp("ns-folder-");
    const outside = tmp("ns-outside-");
    fs.writeFileSync(path.join(outside, "secret.txt"), "nope");
    const f = await open({ dir, watch: false });
    const bad = [
      ["read", { path: path.join(outside, "secret.txt") }],
      ["read", { path: "C:/Windows/win.ini" }],
      ["read", { path: "../x.txt" }],
      ["read", { path: "a/../../x.txt" }],
      ["write", { path: "a.txt:stream", content: "x" }],
      ["write", { path: ".night-shift/claims/x.json", content: "{}" }],
      ["write", { path: ".Night-Shift/x", content: "{}" }],
      ["move", { from: "a.txt", to: "../a.txt" }],
      ["rename", { path: "a.txt", name: "../b.txt" }],
    ] as const;
    put(dir, "a.txt", "hello");
    for (const [tool, input] of bad) await expect(f.call(tool, input), `${tool} ${JSON.stringify(input)}`).rejects.toThrow();
    // A junction (no admin needed on Windows) that points outside the folder.
    fs.symlinkSync(outside, path.join(dir, "link"), "junction");
    await expect(f.call("read", { path: "link/secret.txt" })).rejects.toThrow(/outside the folder/);
    await expect(f.call("write", { path: "link/new.txt", content: "x" })).rejects.toThrow(/outside the folder/);
    expect(fs.existsSync(path.join(outside, "new.txt"))).toBe(false);
  });

  it("lists, reads, writes, appends, moves, copies, renames and deletes into its trash", async () => {
    const dir = tmp("ns-folder-");
    const f = await open({ dir, watch: false });
    await f.call("write", { path: "out/a.md", content: "one" });
    await f.call("append", { path: "out/a.md", content: " two" });
    expect(await f.call("read", { path: "out/a.md" })).toMatchObject({ content: "one two", size: 7 });
    await f.call("copy", { from: "out/a.md", to: "copy/a.md" });
    await f.call("move", { from: "out/a.md", to: "done/a.md" });
    await expect(f.call("move", { from: "copy/a.md", to: "done/a.md" })).rejects.toThrow(/already exists/);
    await f.call("rename", { path: "copy/a.md", name: "b.md" });
    await f.call("delete", { path: "done/a.md" });
    const listed = (await f.call("list", {})) as { files: { path: string }[] };
    expect(listed.files.map((x) => x.path)).toEqual(["copy/b.md"]);
    // Deleted files land in .night-shift/trash, which listings and intake never show.
    const trash = fs.readdirSync(path.join(dir, ".night-shift", "trash"), { recursive: true }) as string[];
    expect(trash.some((p) => p.endsWith("a.md"))).toBe(true);
    await expect(f.call("write", { path: "copy/b.md", content: "x", overwrite: false })).rejects.toThrow();
    put(dir, "bin.dat", Buffer.from([1, 0, 2]));
    expect(await f.call("read", { path: "bin.dat" })).toMatchObject({ binary: true });
  });

  it("says how to undo each write, and restore puts files back from its trash", async () => {
    const dir = tmp("ns-folder-");
    const f = await open({ dir, watch: false });
    const run = async (r: any) => {
      for (const h of [...(Array.isArray(r.undo) ? r.undo : [r.undo])].reverse()) await f.call(h.tool, h.input);
    };
    put(dir, "a.md", "original");
    const w = (await f.call("write", { path: "a.md", content: "changed" }, { workId: 1 })) as any;
    expect(w.undo).toMatchObject({ tool: "restore" });
    await run(w);
    expect(fs.readFileSync(path.join(dir, "a.md"), "utf8")).toBe("original");

    const n = (await f.call("write", { path: "new.md", content: "x" }, { workId: 1 })) as any;
    expect(n.undo).toMatchObject({ tool: "delete", input: { path: "new.md" } });
    await run(n);
    expect(fs.existsSync(path.join(dir, "new.md"))).toBe(false);

    put(dir, "b.md", "replaced");
    const m = (await f.call("move", { from: "a.md", to: "b.md", overwrite: true }, { workId: 1 })) as any;
    await run(m);
    expect(fs.readFileSync(path.join(dir, "a.md"), "utf8")).toBe("original");
    expect(fs.readFileSync(path.join(dir, "b.md"), "utf8")).toBe("replaced");

    const d = (await f.call("delete", { path: "a.md" }, { workId: 1 })) as any;
    await run(d);
    expect(fs.readFileSync(path.join(dir, "a.md"), "utf8")).toBe("original");
    await expect(f.call("restore", { backup: "../outside", path: "a.md" })).rejects.toThrow(/trash/);
  });

  it("undoing leaves a file alone when someone has changed it since, and keeps a copy of what it replaces", async () => {
    const dir = tmp("ns-folder-");
    const f = await open({ dir, watch: false });
    const work = { workId: 1 };
    const text = (rel: string) => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), "utf8") : null);
    const undo = async (r: any) => {
      for (const h of [...(Array.isArray(r.undo) ? r.undo : [r.undo])].reverse()) await f.call(h.tool, declared(h.tool, h.input), work);
    };
    put(dir, "a.md", "v1");
    const one = await f.call("append", { path: "a.md", content: "+1" }, work);
    const two = await f.call("append", { path: "a.md", content: "+2" }, work);
    // Two changes by the same work undo one after the other; running one again does nothing.
    await undo(two);
    await undo(two);
    expect(text("a.md")).toBe("v1+1");
    await undo(one);
    expect(text("a.md")).toBe("v1");

    const again = await f.call("write", { path: "a.md", content: "v2" }, work);
    put(dir, "a.md", "the owner's");
    await expect(undo(again)).rejects.toThrow(/a\.md has been changed since/);
    expect(text("a.md")).toBe("the owner's");

    const made = await f.call("write", { path: "new.md", content: "x" }, work);
    put(dir, "new.md", "x and more");
    await expect(undo(made)).rejects.toThrow(/changed since/);
    expect(text("new.md")).toBe("x and more");
    fs.rmSync(path.join(dir, "new.md"));
    await undo(made);

    const gone = await f.call("delete", { path: "a.md" }, work);
    put(dir, "a.md", "a new one");
    await expect(undo(gone)).rejects.toThrow(/there again/);

    put(dir, "b.md", "b");
    const copied = await f.call("copy", { from: "a.md", to: "b.md", overwrite: true }, work);
    put(dir, "b.md", "edited");
    await expect(undo(copied)).rejects.toThrow(/changed since/);
    expect(text("b.md")).toBe("edited");

    // An undo noted before files were checked still works, and what it replaces is kept.
    const { expect: _, ...old } = (again as any).undo.input;
    const r = (await f.call("restore", old, work)) as any;
    expect(text("a.md")).toBe("v1");
    expect(text(r.undo.input.backup)).toBe("a new one");
  });

  it("refuses links to nowhere, and on Windows names that mean a device or its own folder", async () => {
    const dir = tmp("ns-folder-");
    const outside = path.join(tmp("ns-outside-"), "not-yet");
    const f = await open({ dir, watch: false });
    fs.symlinkSync(outside, path.join(dir, "link"), "junction");
    await expect(f.call("write", { path: "link", content: "x" })).rejects.toThrow(/link/);
    await expect(f.call("write", { path: "link/a.txt", content: "x" })).rejects.toThrow(/link/);
    expect(fs.existsSync(outside)).toBe(false);
    if (process.platform !== "win32") return;
    for (const p of ["NUL", "a/nul.txt", "Con .md", "com1", "LPT9.tar.gz", "aux/x.txt", "CONOUT$"]) await expect(f.call("write", { path: p, content: "x" }), p).rejects.toThrow(/device/);
    await expect(f.call("write", { path: ".night-shift. /x", content: "x" })).rejects.toThrow(/Night Shift's own/);
    // The name it gets is the one it's known by.
    expect(await f.call("write", { path: "console.md. ", content: "x" })).toMatchObject({ path: "console.md" });
  });

  it("works on a whole drive or share, whose path ends in a separator", () => {
    const root = path.parse(process.cwd()).root;
    expect(inside(root, path.join(root, "a", "b"))).toBe(true);
    expect(inside(root, root)).toBe(true);
    expect(new FolderFs(root).abs("no-such-folder-ns/a.txt")).toBe(path.join(root, "no-such-folder-ns", "a.txt"));
    if (process.platform === "win32") {
      expect(inside("\\\\srv\\share\\", "\\\\srv\\share\\a.txt")).toBe(true);
      expect(inside("\\\\srv\\share\\", "\\\\srv\\other\\a.txt")).toBe(false);
      expect(inside("C:\\", "D:\\a")).toBe(false);
    }
    const dir = tmp("ns-folder-");
    expect(inside(dir, `${dir}-2`)).toBe(false);
    expect(inside(dir, path.join(dir, "..a"))).toBe(true);
  });

  it("offers settled files that match the globs, with a content hash, and skips its own folder", async () => {
    const dir = tmp("ns-folder-");
    const f = await open({ dir, watch: false, settleMs: 5000, maxBodyKb: 1 });
    put(dir, "inbox/a.txt", "alpha");
    put(dir, "inbox/big.txt", "x".repeat(2000));
    put(dir, "out/a.md", "made by us");
    put(dir, ".night-shift/claims/z.json", "{}");
    put(dir, "inbox/fresh.txt", "still copying", false);
    put(dir, "inbox/new.txt", "");
    const r = await f.intake!.poll({ exclude: ["out/**"] }, null);
    const refs = r.items.map((i) => i.ref).sort();
    // An empty file (just created, not yet saved) isn't offered.
    expect(refs).toEqual(["inbox/a.txt", "inbox/big.txt"]);
    const a = r.items.find((i) => i.ref === "inbox/a.txt")!;
    expect(a.body).toBe("alpha");
    expect(a.version).toMatch(/^[0-9a-f]{64}$/);
    // Too big for the description: no body, but still offered (tools can read it).
    expect(r.items.find((i) => i.ref === "inbox/big.txt")!.body).toBeUndefined();
    // Once settled, the file being copied is offered too; a changed file gets a new version.
    settle(path.join(dir, "inbox", "fresh.txt"));
    put(dir, "inbox/a.txt", "alpha 2");
    put(dir, "inbox/new.txt", "saved now");
    const r2 = await f.intake!.poll({ include: ["inbox/**"] }, null);
    expect(r2.items.map((i) => i.ref).sort()).toEqual(["inbox/a.txt", "inbox/big.txt", "inbox/fresh.txt", "inbox/new.txt"]);
    expect(r2.items.find((i) => i.ref === "inbox/a.txt")!.version).not.toBe(a.version);
  });

  it("tells Night Shift when the folder changes", async () => {
    const dir = tmp("ns-folder-");
    let woke = 0;
    await open({ dir, settleMs: 0 }, () => woke++);
    fs.writeFileSync(path.join(dir, "new.txt"), "hi");
    const end = Date.now() + 3000;
    while (!woke && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    expect(woke).toBeGreaterThan(0);
  });

  it("opens from an old config that still has the claim setting, and claims nothing", async () => {
    // Claims went with the old engine: pipelines don't claim items in the source.
    const dir = tmp("ns-folder-");
    put(dir, "inbox/a.txt", "hello");
    const f = await open({ dir, watch: false, claimStaleHours: 1 });
    expect("claim" in f || "claimMethods" in f).toBe(false);
    expect(await f.status!()).toMatchObject({ ok: true });
    expect(fs.existsSync(path.join(dir, ".night-shift", "claims"))).toBe(false);
  });
});

async function app() {
  const home = tmp("ns-flow-");
  const dir = tmp("ns-docs-");
  const log = path.join(home, "fake.log");
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.FAKE_CLAUDE_SESSIONS = path.join(home, "sessions");
  const db = new DatabaseSync(path.join(home, "t.db"));
  const pipe = pipeName(home, true);
  const reg = new Registry();
  for (const m of BUILTINS) reg.register(m);
  const engine = new Engine({
    db,
    home,
    registry: reg,
    secrets: new MemorySecrets(),
    bridge: () => ({ command: process.execPath, args: ["--import", TSX, BRIDGE], env: { NIGHT_SHIFT_PIPE: pipe } }),
  });
  const server: net.Server = await startPipeServer(pipe, "install-token", () => ({}), async (tok, op, a: any) =>
    op === "list" ? engine.bridges.list(tok) : engine.bridges.call(tok, a.name, a.args),
  );
  cleanup.push(async () => {
    await engine.shutdown(0);
    await engine.gateway.closeAll();
    server.close();
    if (db.isOpen) db.close();
  });
  const table = engineCommands({ engine, home, modulesDir: path.join(home, "modules"), reloadModules: async () => {} });
  const call = async <T = any>(cmd: string, args: unknown = {}): Promise<T> => {
    const r = await dispatch(table, cmd, args, { origin: "cli" });
    if (!r.ok) throw new Error(`${cmd}: ${r.error.message}`);
    return r.result as T;
  };
  const until = async (f: () => boolean, ms = 20_000) => {
    const end = Date.now() + ms;
    while (!f()) {
      if (Date.now() > end) throw new Error("timed out waiting");
      engine.tick();
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  engine.store.putConfig("project", { id: "office", name: "Office" });
  return { home, dir, engine, s: engine.store, call, until };
}

/** A pipeline over the folder: a dropped file comes in; actions write a document and move the file. */
async function docsPipeline(t: Awaited<ReturnType<typeof app>>, opts: { hold?: boolean } = {}) {
  await t.call("connector.put", { config: { id: "docs-folder", name: "Docs folder", type: "folder", config: { dir: t.dir, settleMs: 0 }, enabled: true } });
  const steps: unknown[] = [
    { id: "write", name: "Write the document", kind: "action", connector: "docs-folder", tool: "write", input: { path: "out/{{title}}.md", content: "# Notes\n{{body}}" } },
    opts.hold
      ? { id: "check", name: "Check it", kind: "ask", question: "Keep it?", outputs: ["yes", "no"] }
      : { id: "move", name: "Move it to done", kind: "action", connector: "docs-folder", tool: "move", input: { from: "{{ref}}", to: "done/{{ref}}" } },
  ];
  const r = await t.call("pipeline.put", {
    config: {
      id: "docs",
      name: "Docs",
      project: "office",
      triggers: [{ id: "drop", kind: "connector", connector: "docs-folder", query: { exclude: ["out/**", "done/**"] }, intervalSec: 60 }],
      steps,
      edges: [
        { from: "drop", to: "write" },
        { from: "write", to: opts.hold ? "check" : "move" },
      ],
    },
  });
  expect(r.problems.filter((x: any) => x.level === "error")).toEqual([]);
}

describe("Folder pipeline", () => {
  it("takes a dropped file in, writes a document and moves the original", async () => {
    const t = await app();
    await docsPipeline(t);
    await t.call("pipeline.start", { id: "docs" });
    put(t.dir, "notes.txt", "Standup notes: the release moves to Friday.");
    await t.until(() => t.s.listWork({}).some((w) => w.stage === "done" || w.stage === "failed"));
    const [w] = t.s.listWork({});
    expect(w!.stage, w!.reason ?? "").toBe("done");
    expect(fs.readFileSync(path.join(t.dir, "out", "notes.txt.md"), "utf8")).toContain("Friday");
    expect(fs.existsSync(path.join(t.dir, "notes.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(t.dir, "done", "notes.txt"), "utf8")).toContain("Friday");

    // The pipeline's own output and moved files don't come back in as work.
    await t.engine.checkNow("docs");
    expect(t.s.listWork({}).length).toBe(1);
  });

  it("doesn't take in a file it renamed itself", async () => {
    const t = await app();
    await t.call("connector.put", { config: { id: "docs-folder", name: "Docs folder", type: "folder", config: { dir: t.dir, settleMs: 0 }, enabled: true } });
    await t.call("pipeline.put", {
      config: {
        id: "docs",
        name: "Docs",
        project: "office",
        triggers: [{ id: "drop", kind: "connector", connector: "docs-folder", query: {}, intervalSec: 60 }],
        steps: [{ id: "rename", name: "Mark it done", kind: "action", connector: "docs-folder", tool: "rename", input: { path: "{{ref}}", name: "done-{{title}}" } }],
        edges: [{ from: "drop", to: "rename" }],
      },
    });
    await t.call("pipeline.start", { id: "docs" });
    put(t.dir, "a.txt", "hello");
    await t.until(() => fs.existsSync(path.join(t.dir, "done-a.txt")));
    for (let i = 0; i < 3; i++) await t.engine.checkNow("docs");
    expect(t.s.listWork({}).length).toBe(1);
    expect(fs.readdirSync(t.dir).filter((x) => x.endsWith(".txt"))).toEqual(["done-a.txt"]);
  });

  it("cancel undoes what the work did: the new file goes to the trash", async () => {
    const t = await app();
    await docsPipeline(t, { hold: true });
    await t.call("pipeline.start", { id: "docs" });
    put(t.dir, "notes.txt", "Standup notes.");
    await t.until(() => t.s.listWork({})[0]?.stage === "needs_you");
    expect(fs.existsSync(path.join(t.dir, "out", "notes.txt.md"))).toBe(true);
    const id = t.s.listWork({})[0]!.id;
    const plan = await t.call("work.undo-plan", { id });
    expect(plan.undo).toEqual([expect.objectContaining({ summary: "Remove out/notes.txt.md" })]);

    await t.call("work.cancel", { id });
    await t.until(() => !fs.existsSync(path.join(t.dir, "out", "notes.txt.md")));
    // The original stays where it was; only the work's own change is reversed.
    expect(fs.existsSync(path.join(t.dir, "notes.txt"))).toBe(true);
  });

  it("exports a pipeline without secret values and imports it elsewhere, stopped", async () => {
    const a = await app();
    await docsPipeline(a);
    await a.call("pipeline.start", { id: "docs" });
    await a.call("secret.set", { scope: "connector", id: "docs-folder", name: "apiKey", value: "SECRET-VALUE-123" });
    const ex = await a.call<any>("pipeline.export", { id: "docs" });
    expect(ex.yaml).not.toContain("SECRET-VALUE-123");
    expect(ex.yaml).toContain("nightShift: 3");
    expect(ex.secrets).toEqual([{ scope: "connector", id: "docs-folder", name: "apiKey" }]);

    const b = await app();
    const dry = await b.call<any>("pipeline.import", { yaml: ex.yaml, dryRun: true });
    expect(dry.pipelines.map((p: any) => p.id)).toEqual(["docs"]);
    expect(b.s.listConfig("pipeline")).toEqual([]);
    // A project the file names that isn't here is refused; a project given wins over the file's.
    b.s.putConfig("project", { id: "elsewhere", name: "Elsewhere" });
    await expect(b.call("pipeline.import", { yaml: ex.yaml.replace("project: office", "project: nowhere") })).rejects.toThrow(/nowhere/);
    const made = await b.call<any>("pipeline.import", { yaml: ex.yaml, project: "elsewhere" });
    expect(b.s.getConfig("pipeline", "docs")!.project).toBe("elsewhere");
    expect(made.connectors).toEqual(["docs-folder"]);
    expect(b.s.listConfig("pipeline").map((p) => p.running)).toEqual([false]);
    expect(made.pipelines[0].problems.filter((x: any) => x.level === "error")).toEqual([]);
    expect(made.secrets).toEqual(ex.secrets);
    await expect(b.call("pipeline.import", { yaml: ex.yaml })).rejects.toThrow(/Already exists/);
    await expect(b.call("pipeline.import", { yaml: "foo: 1" })).rejects.toThrow(/nightShift: 3/);
  });
});
