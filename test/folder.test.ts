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

/** A pipeline over the folder: a dropped file comes in; actions write a document and move the file. */
async function docsPipeline(t: Awaited<ReturnType<typeof app>>, opts: { hold?: boolean } = {}) {
  await t.call("connector.put", { config: { id: "docs-folder", name: "Docs folder", type: "folder", config: { dir: t.dir, settleMs: 0 }, enabled: true } });
  const steps: unknown[] = [
    { id: "write", name: "Write the document", kind: "action", connector: "docs-folder", tool: "write", input: { path: "out/{title}.md", content: "# Notes\n{body}" } },
    opts.hold
      ? { id: "check", name: "Check it", kind: "ask", question: "Keep it?", outputs: ["yes", "no"] }
      : { id: "move", name: "Move it to done", kind: "action", connector: "docs-folder", tool: "move", input: { from: "{ref}", to: "done/{ref}" } },
  ];
  const r = await t.call("pipeline.put", {
    config: {
      id: "docs",
      name: "Docs",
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
    expect(ex.yaml).toContain("nightShift: 2");
    expect(ex.secrets).toEqual([{ scope: "connector", id: "docs-folder", name: "apiKey" }]);

    const b = await app();
    const dry = await b.call<any>("pipeline.import", { yaml: ex.yaml, dryRun: true });
    expect(dry.pipelines.map((p: any) => p.id)).toEqual(["docs"]);
    expect(b.s.listConfig("pipeline")).toEqual([]);
    const made = await b.call<any>("pipeline.import", { yaml: ex.yaml });
    expect(made.connectors).toEqual(["docs-folder"]);
    expect(b.s.listConfig("pipeline").map((p) => p.running)).toEqual([false]);
    expect(made.pipelines[0].problems.filter((x: any) => x.level === "error")).toEqual([]);
    expect(made.secrets).toEqual(ex.secrets);
    await expect(b.call("pipeline.import", { yaml: ex.yaml })).rejects.toThrow(/Already exists/);
    await expect(b.call("pipeline.import", { yaml: "foo: 1" })).rejects.toThrow(/nightShift: 2/);
  });
});
