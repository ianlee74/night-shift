import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { Store } from "../src/core/store.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";

/** `project.create` (ns project create): a new, empty project from a name. */

let cleanup: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
  Store.secretValues.clear();
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-pcreate-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  const e = new Engine({ db, home: dir, registry: new Registry(), secrets: new MemorySecrets(), clock: () => 1_800_000_000_000, publish: () => {} });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const table = engineCommands({ engine: e, home: dir, modulesDir: path.join(dir, "modules"), reloadModules: async () => {} } as Parameters<typeof engineCommands>[0]);
  const run = async (cmd: string, args: unknown = {}): Promise<any> => {
    const r = (await dispatch(table, cmd, args, { origin: "ui" })) as { ok: boolean; result?: unknown; error?: { message: string } };
    if (!r.ok) throw new Error(r.error?.message ?? "failed");
    return r.result;
  };
  return { e, run };
}

describe("project.create", () => {
  it("makes the id from the name, and a free one when it is taken", async () => {
    const t = setup();
    expect(await t.run("project.create", { name: "  Samples " })).toMatchObject({ id: "samples", name: "Samples" });
    expect(await t.run("project.create", { name: "Samples" })).toMatchObject({ id: "samples-2", name: "Samples" });
    expect(t.e.store.listConfig("project").map((p) => p.id).sort()).toEqual(["samples", "samples-2"]);
  });

  it("uses a given id, and never replaces an existing project", async () => {
    const t = setup();
    expect(await t.run("project.create", { name: "My game", id: "game" })).toMatchObject({ id: "game", name: "My game" });
    await expect(t.run("project.create", { name: "Other", id: "game" })).rejects.toThrow(/already/);
    expect(t.e.store.getConfig("project", "game")?.name).toBe("My game");
  });

  it("needs a name", async () => {
    const t = setup();
    await expect(t.run("project.create", { name: "   " })).rejects.toThrow(/name/);
  });
});
