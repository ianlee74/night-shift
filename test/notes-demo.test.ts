import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Registry } from "../src/core/modules.js";
import type { ConnectorImpl, ConnectorType } from "../src/sdk/index.js";
import { disposeHarness, makeHarness } from "./helpers/e2e-harness.js";

/** docs/examples/notes-demo: the module the connector tutorial builds on, and its pipeline file. */

const demo = path.join(import.meta.dirname, "..", "docs", "examples", "notes-demo");
const dirs: string[] = [];
const impls: ConnectorImpl[] = [];
afterEach(async () => {
  for (const i of impls.splice(0)) await i.close?.();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  disposeHarness();
});

async function load(): Promise<ConnectorType[]> {
  const mod = (await import(/* @vite-ignore */ path.join(demo, "index.mjs").replace(/\\/g, "/"))) as { default: ConnectorType[] };
  return mod.default;
}

async function open(dir: string): Promise<ConnectorImpl> {
  const type = (await load())[0]!;
  const impl = await type.create({ id: "n", name: "N", config: type.configSchema!(z).parse({ dir }), secret: async () => undefined, log: () => {}, z });
  impls.push(impl);
  return impl;
}

function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ns-notes-"));
  dirs.push(d);
  return d;
}

describe("docs/examples/notes-demo", () => {
  it("exports one connector, and the module loader accepts it", async () => {
    const all = await load();
    expect(all.map((m) => [m.kind, m.type])).toEqual([["connector", "demo-notes"]]);
    const reg = new Registry();
    for (const m of all) reg.register(m as never);
  });

  it("lists, reads and saves notes, and refuses unsafe names", async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "inbox"));
    fs.writeFileSync(path.join(dir, "inbox", "a.txt"), "Hello there");
    fs.writeFileSync(path.join(dir, "inbox", "skip.md"), "not a note");
    const c = await open(dir);
    expect((await c.tools()).map((t) => [t.name, t.access])).toEqual([
      ["list_notes", "read"],
      ["read_note", "read"],
      ["save_summary", "write"],
    ]);
    expect(await c.call("list_notes", {})).toEqual(["a.txt"]);
    expect(await c.call("read_note", { name: "a.txt" })).toBe("Hello there");
    expect(await c.call("save_summary", { name: "a.txt", summary: "- hi" })).toEqual({ saved: "a.summary.md" });
    expect(fs.readFileSync(path.join(dir, "summaries", "a.summary.md"), "utf8")).toBe("- hi");
    await expect(c.call("save_summary", { name: "../x.txt", summary: "x" })).rejects.toThrow(/Only \.txt/);
    await expect(c.call("save_summary", { name: "a.md", summary: "x" })).rejects.toThrow(/Only \.txt/);
    await expect(c.call("read_note", { name: "..\\a.txt" })).rejects.toThrow();
    expect(fs.existsSync(path.join(dir, "x.summary.md"))).toBe(false);
  });

  it("offers each note as an item, and reports its folder in status", async () => {
    const dir = tmp();
    const c = await open(dir);
    expect(await c.intake!.poll({ cursor: null } as never)).toMatchObject({ items: [] });
    fs.mkdirSync(path.join(dir, "inbox"));
    fs.writeFileSync(path.join(dir, "inbox", "a.txt"), "Hello");
    const polled = await c.intake!.poll({ cursor: null } as never);
    expect(polled.items).toHaveLength(1);
    expect(polled.items[0]).toMatchObject({ ref: "a.txt", title: "a.txt", body: "Hello" });
    expect(await c.status!()).toMatchObject({ ok: true });
    const gone = await open(path.join(dir, "missing"));
    expect((await gone.status!()).ok).toBe(false);
  });

  it("pipeline.yaml passes the import check", async () => {
    const h = makeHarness(await load());
    const yaml = fs.readFileSync(path.join(demo, "pipeline.yaml"), "utf8").replace('"NOTES_DIR"', `"${tmp().replace(/\\/g, "/")}"`);
    const r = await h.call("pipeline.import", { yaml, dryRun: true });
    expect(r.pipelines.map((p: any) => p.id)).toEqual(["notes"]);
  });
});
