import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { BUILTINS } from "../src/builtin/index.js";
import folder from "../src/connectors/folder.js";
import { Engine } from "../src/core/engine.js";
import { TEMPLATES } from "../src/core/templates.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import type { FlowGraph } from "../src/host/flow.js";
import { startPipeServer } from "../src/host/pipe.js";
import type { ConnectorImpl } from "../src/sdk/index.js";
import { pipeName } from "../src/shared/home.js";

/**
 * The folder path end to end: the Folder connector on its own (paths, tools, intake, claims), then
 * the "Folder to documents" template with the generic triage, document builder and file outlet,
 * through the real Claude Code provider (a fake `claude`) and the real MCP bridge.
 */

const FAKE = path.resolve("test/fixtures/fake-claude.mjs");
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

  it("claims with a file: once per holder, released only by its holder, stale claims taken over", async () => {
    const dir = tmp("ns-folder-");
    const f = await open({ dir, watch: false, claimStaleHours: 1 });
    expect(f.claimMethods).toEqual(["claim-file"]);
    expect(await f.claim!("inbox/a.txt", "claim-file", "m1")).toBe(true);
    expect(await f.claim!("inbox/a.txt", "claim-file", "m1")).toBe(true);
    expect(await f.claim!("inbox/a.txt", "claim-file", "m2")).toBe(false);
    await f.release!("inbox/a.txt", "claim-file", "m2");
    expect(await f.claim!("inbox/a.txt", "claim-file", "m2")).toBe(false);
    await f.release!("inbox/a.txt", "claim-file", "m1");
    expect(await f.claim!("inbox/a.txt", "claim-file", "m2")).toBe(true);
    // m2's claim goes stale (its machine went away): m3 takes it over.
    const file = path.join(dir, ".night-shift", "claims", fs.readdirSync(path.join(dir, ".night-shift", "claims"))[0]!);
    fs.writeFileSync(file, JSON.stringify({ ref: "inbox/a.txt", holder: "m2", at: new Date(Date.now() - 2 * 3600_000).toISOString() }));
    expect(await f.claim!("inbox/a.txt", "claim-file", "m3")).toBe(true);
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
  return { home, dir, engine, s: engine.store, call, until };
}

describe("Folder to documents", () => {
  it("takes a dropped file through triage, the document builder and the file outlet", async () => {
    const t = await app();
    {
      await t.call("provider.put", { config: { id: "cc", name: "Claude Code", type: "claude-code", config: { command: [process.execPath, FAKE] }, isDefault: true } });
      const made = await t.call("template.apply", { template: "folder-to-documents", id: "docs", values: { dir: t.dir } });
      // Everything a template makes starts with automation off.
      expect(made.workers.every((w: any) => w.automation === false)).toBe(true);
      expect(made.pipelines[0].automation).toBe(false);
      expect(made.pipelines[0].intake[0].query).toEqual({ exclude: ["out/**", "done/**"] });

      // Script the fake: triage answers "document", the builder writes out/notes.md through the bridge.
      const ask = { decision: "ready", kind: "document", title: "Meeting notes", description: "Write a document from the notes.", reason: "notes", question: null };
      const tri = await t.call("worker.show", { id: "docs-triage" });
      await t.call("worker.put", { config: { ...tri, automation: true, config: { ...tri.config, instructions: `${tri.config.instructions}\nASK:${JSON.stringify(ask)}` } } });
      const b = await t.call("worker.show", { id: "docs-builder" });
      const write = { path: "out/notes.md", content: "# Notes\n- point" };
      await t.call("worker.put", { config: { ...b, automation: true, config: { ...b.config, instructions: `${b.config.instructions}\nCALL:docs_folder__write:${JSON.stringify(write)}` } } });
      const o = await t.call("worker.show", { id: "docs-outlet" });
      await t.call("worker.put", { config: { ...o, automation: true } });
      const c = await t.call("connector.show", { id: "docs-folder" });
      await t.call("connector.put", { config: { ...c, config: { ...c.config, settleMs: 0 } } });
      await t.call("pipeline.automation", { id: "docs", on: true });
    }

    const stages: string[] = [];
    t.s.onMove = (_id, stage) => stages.push(stage);
    put(t.dir, "notes.txt", "Standup notes: the release moves to Friday.");
    await t.until(() => t.s.listWork({}).some((w) => w.stage === "done" || w.stage === "failed"));
    const [w] = t.s.listWork({});
    expect(w!.stage, w!.reason ?? "").toBe("done");
    expect(stages).toEqual(expect.arrayContaining(["triaging", "ready", "building", "delivering", "done"]));
    expect(stages.indexOf("delivering")).toBeGreaterThan(stages.indexOf("building"));

    // The document was written through the folder grant, and the original moved by the outlet's steps.
    expect(fs.readFileSync(path.join(t.dir, "out", "notes.md"), "utf8")).toContain("# Notes");
    expect(fs.existsSync(path.join(t.dir, "notes.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(t.dir, "done", "notes.txt"), "utf8")).toContain("Friday");
    const result = JSON.parse(w!.result!);
    expect(result).toMatchObject({ kind: "document", data: { touched: [{ connector: "docs-folder", tool: "write", path: "out/notes.md" }] } });
    expect(w!.outcome).toBe("moved notes.txt to done/notes.txt");
    expect(w!.title).toBe("Meeting notes");

    // The pipeline's own output and moved files don't come back in as work.
    await t.engine.checkNow("docs");
    expect(t.s.listWork({}).length).toBe(1);

    // A new file at a path already taken in is ignored (the path is the file's identity).
    put(t.dir, "notes.txt", "A different file with the same name.");
    await t.engine.checkNow("docs");
    expect(t.s.listWork({}).length).toBe(1);

    const g = await t.call<FlowGraph>("flow.graph");
    expect(g.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: "connector:docs-folder", to: "triage:docs-triage", kind: "intake" }),
        expect.objectContaining({ from: "triage:docs-triage", to: "builder:docs-builder", kind: "route", label: "document", implied: false }),
        expect.objectContaining({ from: "builder:docs-builder", to: "outlet:docs-outlet", kind: "deliver", implied: false }),
      ]),
    );
    expect(g.nodes.find((n) => n.key === "outlet:docs-outlet")!.counts.done24h).toBe(1);
    expect(g.totals).toMatchObject({ active: 0, done24h: 1 });
  });

  it("cancel undoes what the work did: the builder's new file goes to the trash", async () => {
    const t = await app();
    await t.call("provider.put", { config: { id: "cc", name: "Claude Code", type: "claude-code", config: { command: [process.execPath, FAKE] }, isDefault: true } });
    await t.call("template.apply", { template: "folder-to-documents", id: "docs", values: { dir: t.dir } });
    const ask = { decision: "ready", kind: "document", title: "Notes", description: "Write it up.", reason: "notes", question: null };
    const tri = await t.call("worker.show", { id: "docs-triage" });
    await t.call("worker.put", { config: { ...tri, automation: true, config: { ...tri.config, instructions: `${tri.config.instructions}
ASK:${JSON.stringify(ask)}` } } });
    const b = await t.call("worker.show", { id: "docs-builder" });
    const write = { path: "out/notes.md", content: "# Notes" };
    await t.call("worker.put", { config: { ...b, automation: true, config: { ...b.config, instructions: `${b.config.instructions}
CALL:docs_folder__write:${JSON.stringify(write)}` } } });
    // The outlet stays off, so the work waits after the build.
    const c = await t.call("connector.show", { id: "docs-folder" });
    await t.call("connector.put", { config: { ...c, config: { ...c.config, settleMs: 0 } } });
    await t.call("pipeline.automation", { id: "docs", on: true });

    put(t.dir, "notes.txt", "Standup notes.");
    await t.until(() => fs.existsSync(path.join(t.dir, "out", "notes.md")) && !!t.s.listWork({})[0]?.result);
    const id = t.s.listWork({})[0]!.id;
    const plan = await t.call("work.undo-plan", { id });
    expect(plan.undo).toEqual([expect.objectContaining({ summary: "Remove out/notes.md" })]);

    await t.call("work.cancel", { id });
    await t.until(() => !fs.existsSync(path.join(t.dir, "out", "notes.md")));
    await t.until(() => t.s.timeline(id).some((e: any) => String(e.text).includes("Undone: Remove out/notes.md")));
    // The original stays where it was; only the work's own change is reversed.
    expect(fs.existsSync(path.join(t.dir, "notes.txt"))).toBe(true);
  });

  it("lets triage choose only kinds of work the pipeline can route", async () => {
    const t = await app();
    await t.call("provider.put", { config: { id: "cc", name: "Claude Code", type: "claude-code", config: { command: [process.execPath, FAKE] }, isDefault: true } });
    await t.call("template.apply", { template: "folder-to-documents", id: "docs", values: { dir: t.dir } });
    // Another pipeline's builder (not granted this folder) is never offered to this pipeline's triage.
    await t.call("worker.put", { config: { id: "other", name: "Other builder", role: "builder", module: "document-builder", automation: true, accepts: [{ type: "summary" }], config: { instructions: "x" } } });
    expect(t.engine.routesFor("docs")).toEqual([{ type: "document", description: "Write a document from a file in the folder" }]);
    const g = await t.call<FlowGraph>("flow.graph");
    expect(g.edges.filter((e) => e.to === "builder:other")).toEqual([]);
    put(t.dir, "a.txt", "hello there");
    await t.engine.checkNow("docs");
    const [w] = t.s.listWork({});
    // Automation is off: nothing runs until the owner starts it.
    t.engine.tick();
    expect(t.s.work(w!.id)!.stage).toBe("intake");
    // The answer's schema lists only routable kinds: an invented one is refused (and retried), never routed.
    const tri = await t.call("worker.show", { id: "docs-triage" });
    const ask = { decision: "ready", kind: "document", title: "x", description: "y", reason: "z", question: null };
    await t.call("worker.put", { config: { ...tri, config: { ...tri.config, instructions: `ASK:${JSON.stringify({ ...ask, kind: "invented" })}` } } });
    t.engine.startNow(w!.id);
    await t.until(() => t.s.work(w!.id)!.attempts > 0 || !["intake", "triaging"].includes(t.s.work(w!.id)!.stage));
    expect(t.s.work(w!.id)!).toMatchObject({ stage: "triaging", type: null });
  });

  it("refuses to apply a template over existing configs, and saves nothing when a value is missing", async () => {
    const t = await app();
    await expect(t.call("template.apply", { template: "folder-to-documents", id: "docs", values: {} })).rejects.toThrow(/Folder is needed/);
    expect(t.s.listConfig("connector")).toEqual([]);
    await t.call("template.apply", { template: "folder-to-documents", id: "docs", values: { dir: t.dir } });
    await expect(t.call("template.apply", { template: "folder-to-documents", id: "docs", values: { dir: t.dir } })).rejects.toThrow(/Already exists/);
    const presets = await t.call<any[]>("worker.presets");
    expect(presets.map((p) => `${p.module}/${p.name}`)).toEqual(expect.arrayContaining(["generic-triage/folder-intake", "document-builder/summarise-to-out", "file-outlet/move-to-done"]));
  });

  it("every template makes its pipelines and workers with automation off", async () => {
    const t = await app();
    for (const [i, tpl] of TEMPLATES.entries()) {
      const values = Object.fromEntries(tpl.fields.filter((f) => f.required).map((f) => [f.name, f.name === "dir" ? t.dir : f.name.includes("repo") ? "owner/repo" : "x"]));
      const made = await t.call<any>("template.apply", { template: tpl.id, id: `t${i}`, values });
      expect(made.pipelines.length, tpl.id).toBeGreaterThan(0);
      expect(made.workers.every((w: any) => w.automation === false), tpl.id).toBe(true);
      expect(made.pipelines.every((p: any) => p.automation === false), tpl.id).toBe(true);
    }
  });

  it("exports a pipeline without secret values and imports it elsewhere with automation off", async () => {
    const a = await app();
    await a.call("template.apply", { template: "folder-to-documents", id: "docs", values: { dir: a.dir } });
    await a.call("pipeline.automation", { id: "docs", on: true });
    await a.call("secret.set", { scope: "connector", id: "docs-folder", name: "apiKey", value: "SECRET-VALUE-123" });
    const ex = await a.call<any>("pipeline.export", { id: "docs" });
    expect(ex.yaml).not.toContain("SECRET-VALUE-123");
    expect(ex.yaml).toContain("nightShift: 1");
    expect(ex.secrets).toEqual([{ scope: "connector", id: "docs-folder", name: "apiKey" }]);

    const b = await app();
    const dry = await b.call<any>("pipeline.import", { yaml: ex.yaml, dryRun: true });
    expect(dry.pipelines.map((p: any) => p.id)).toEqual(["docs"]);
    expect(b.s.listConfig("pipeline")).toEqual([]);
    const made = await b.call<any>("pipeline.import", { yaml: ex.yaml });
    expect(made.workers.length).toBe(3);
    expect(made.connectors.map((c: any) => c.id)).toEqual(["docs-folder"]);
    expect(b.s.listConfig("pipeline").map((p) => p.automation)).toEqual([false]);
    expect(b.s.listConfig("worker").every((w) => w.automation === false)).toBe(true);
    expect(made.secrets).toEqual(ex.secrets);
    await expect(b.call("pipeline.import", { yaml: ex.yaml })).rejects.toThrow(/Already exists/);
    await expect(b.call("pipeline.import", { yaml: "foo: 1" })).rejects.toThrow(/nightShift: 1/);
  });
});