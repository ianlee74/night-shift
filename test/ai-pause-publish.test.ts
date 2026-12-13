import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";

const dirs: string[] = [];
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function gateway() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-pause-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: Date.parse("2026-12-02T15:00:00Z") };
  const e = new Engine({ db, home: dir, registry: new Registry(), secrets: new MemorySecrets(), clock: () => clock.now });
  const seen: string[] = [];
  e.ai.onLimits = (id) => seen.push(id);
  return { ai: e.ai as any, seen, clock };
}

const limit = (resetsAt?: string) => ({ code: "usage_limit", message: "limit", resetsAt });

describe("AI pause publishes", () => {
  it("a usage-limit error always publishes, even inside the 5 s throttle", () => {
    const { ai, seen, clock } = gateway();
    ai.noteError("a", limit(new Date(clock.now + 3_600_000).toISOString()));
    expect(seen).toEqual(["a"]);
    clock.now += 1000;
    ai.noteError("a", limit(new Date(clock.now + 7_200_000).toISOString()));
    expect(seen).toEqual(["a", "a"]);
    // Same readings again: noteLimits sees no change, yet the pause is still pushed.
    clock.now += 1000;
    ai.noteError("a", limit(new Date(clock.now + 7_200_000).toISOString()));
    ai.noteError("a", limit(new Date(clock.now + 7_200_000).toISOString()));
    expect(seen).toEqual(["a", "a", "a"]);
  });

  it("clearPause publishes", () => {
    const { ai, seen } = gateway();
    ai.clearPause("a");
    expect(seen).toEqual(["a"]);
  });
});
