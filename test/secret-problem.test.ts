import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineProvider } from "../src/sdk/index.js";

/**
 * A provider saved before its key: its "needs its apiKey secret" problem goes once the key is set,
 * and the app is told so pages showing problems read them again (no restart needed).
 */

const keyed = defineProvider({
  kind: "provider",
  type: "k-keyed",
  title: "Keyed",
  secrets: ["apiKey"],
  create: (ctx) => ({
    ask: async () => ({ value: {}, usage: { costSource: "vendor" as const, costUsd: 0 } }),
    status: async () => ((await ctx.secret("apiKey")) ? { ok: true } : { ok: false, detail: `${ctx.name} needs its apiKey secret` }),
  }),
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

describe("a provider's missing secret", () => {
  it("stops being a problem once the secret is set, and the change is published", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-secret-"));
    dirs.push(dir);
    const db = new DatabaseSync(path.join(dir, "t.db"));
    dbs.push(db);
    const r = new Registry();
    r.register(keyed);
    const topics: { topic: string; data: any }[] = [];
    const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), publish: (topic, data) => topics.push({ topic, data }) });
    const run = async (name: string, args: unknown) =>
      (await dispatch(engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} }), name, args, { origin: "ui" })) as any;
    const problems = async () => ((await run("engine.attention", {})).result as { key: string }[]).filter((p) => p.key === "provider:ts");

    await run("provider.put", { config: { id: "ts", name: "TypeSafe", type: "k-keyed", config: {}, isDefault: true, failover: [] } });
    await run("provider.status", { name: "ts" });
    expect(await problems()).toHaveLength(1);

    topics.length = 0;
    await run("secret.set", { scope: "provider", id: "ts", name: "apiKey", value: "k" });
    expect(await problems()).toHaveLength(0);
    expect(topics).toContainEqual({ topic: "config.changed", data: { kind: "provider", id: "ts" } });
    expect((await run("provider.status", { name: "ts" })).result.ts.ok).toBe(true);

    topics.length = 0;
    await run("secret.delete", { scope: "provider", id: "ts", name: "apiKey" });
    expect(topics).toContainEqual({ topic: "config.changed", data: { kind: "provider", id: "ts" } });
  });
});
