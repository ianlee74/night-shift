import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { migrate } from "../src/core/store.js";

let dir = "";
afterEach(() => dir && fs.rmSync(dir, { recursive: true, force: true }));

describe("migration 9", () => {
  it("renames saved triage steps to decision", () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-mig-"));
    const db = new DatabaseSync(path.join(dir, "t.db"));
    const v = migrate(db);
    // Put rows saved before the rename, then run migration 9 again.
    const pipeline = JSON.stringify({ id: "p", steps: [{ id: "k", kind: "triage", method: "ai" }, { id: "b", kind: "build" }] });
    db.prepare("INSERT INTO config (kind, id, data, updated_at) VALUES ('pipeline', 'p', ?, 'x')").run(pipeline);
    db.prepare("INSERT INTO config (kind, id, data, updated_at) VALUES ('preset', 's', ?, 'x')").run(JSON.stringify({ id: "s", step: { kind: "triage" } }));
    db.prepare("INSERT INTO graph_versions (pipeline, version, hash, data, at) VALUES ('p', 1, 'h', ?, 0)").run(pipeline);
    db.prepare("INSERT INTO step_runs (work_id, pipeline, step, kind, started_at, status) VALUES (1, 'p', 'k', 'triage', 0, 'done')").run();
    db.prepare("UPDATE meta SET value = '8' WHERE key = 'schema'").run();
    expect(migrate(db)).toBe(v);
    const steps = JSON.parse((db.prepare("SELECT data FROM config WHERE kind = 'pipeline'").get() as { data: string }).data).steps;
    expect(steps.map((s: { kind: string }) => s.kind)).toEqual(["decision", "build"]);
    expect((db.prepare("SELECT data FROM config WHERE kind = 'preset'").get() as { data: string }).data).toContain('"kind":"decision"');
    expect((db.prepare("SELECT data FROM graph_versions").get() as { data: string }).data).toContain('"kind":"decision"');
    expect((db.prepare("SELECT kind FROM step_runs").get() as { kind: string }).kind).toBe("decision");
    db.close();
  });
});
