import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemorySecrets } from "../src/core/gateway.js";
import { maskOldLogs, OLD_LOGS_KEY } from "../src/core/old-logs.js";
import { Store } from "../src/core/store.js";
import { act, engineWith, line } from "./engine-harness.js";

/** Logs from before Night Shift hid saved secrets are masked once, after an update. */

const KEY = 'old"key\\with-odd-characters';
const dirs: string[] = [];
afterEach(() => {
  Store.secretValues.clear();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function withOldLogs() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-old-"));
  dirs.push(home);
  const t = engineWith({ steps: [act("a", { input: { id: "a", text: `with ${KEY}` } })], edges: line("a") });
  t.does.a = () => ({ said: `back ${KEY}` });
  await t.settle();
  const file = (...p: string[]) => {
    const f = path.join(home, ...p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    return f;
  };
  const one = file("transcripts", "7", "s.jsonl");
  const plain = file("transcripts", "8", "s.jsonl");
  const log = file("logs", "host.log");
  fs.writeFileSync(one, `${JSON.stringify({ a: 1, text: `it is ${KEY}`, deep: JSON.stringify({ k: KEY }) })}\n{"b":  2}\n`);
  fs.writeFileSync(plain, '{"nothing":  "here"}\n');
  fs.writeFileSync(log, `x ${KEY} y\n`);
  const old = new Date(Date.now() - 86_400_000);
  for (const f of [one, plain, log]) fs.utimesSync(f, old, old);
  const secrets = new MemorySecrets();
  await secrets.set("connector:x:key", KEY);
  await secrets.set("connector:x:short", "with");
  const db = t.e.store.db;
  const rows = () => JSON.stringify(["timeline", "ai_logs", "step_runs", "tool_calls"].map((n) => db.prepare(`SELECT * FROM ${n}`).all()));
  const run = (busy: (id: number) => boolean = () => false, stopping = () => false) => maskOldLogs({ db, store: t.e.store, secrets, home, busy, stopping, retryMs: 5 });
  return { t, one, plain, log, old, rows, run };
}

describe("old logs", () => {
  it("hides saved secrets in the database, transcripts and host log, once", async () => {
    const { t, one, plain, log, old, rows, run } = await withOldLogs();
    const inJson = JSON.stringify(JSON.stringify(KEY)).slice(3, -3);
    expect(rows()).toContain(inJson);
    expect(await run()).toMatchObject({ files: 2, left: 0 });
    expect(rows()).not.toContain("odd-characters");
    // A short value would garble ordinary text, so it stays.
    expect(rows()).toMatch(/with \[secret\]/);
    for (const r of t.e.store.db.prepare("SELECT input, result FROM step_runs").all() as { input: string; result: string }[]) for (const v of [r.input, r.result]) if (v) JSON.parse(v);
    const lines = fs.readFileSync(one, "utf8").split("\n");
    expect(JSON.parse(lines[0]!)).toEqual({ a: 1, text: "it is [secret]", deep: '{"k":"[secret]"}' });
    expect(lines.slice(1)).toEqual(['{"b":  2}', ""]);
    expect(fs.readFileSync(plain, "utf8")).toBe('{"nothing":  "here"}\n');
    expect(fs.readFileSync(log, "utf8")).toBe("x [secret] y\n");
    expect(fs.statSync(one).mtimeMs).toBeCloseTo(old.getTime(), -2);
    expect(await run()).toBeNull();
  });

  it("leaves the transcript of a running step until the step ends", async () => {
    const { one, run } = await withOldLogs();
    let asked = 0;
    const r = await run((id) => id === 7 && ++asked < 3 && fs.readFileSync(one, "utf8").includes("odd-characters"));
    expect(asked).toBe(3);
    expect(r).toMatchObject({ files: 2, left: 0 });
    expect(fs.readFileSync(one, "utf8")).not.toContain("odd-characters");
  });

  it("carries on at the next start when it's stopped on the way", async () => {
    const { t, run } = await withOldLogs();
    let n = 0;
    expect(await run(undefined, () => ++n > 2)).toBeNull();
    expect(t.e.store.setting(OLD_LOGS_KEY, false)).toBe(false);
    expect(await run()).toMatchObject({ left: 0 });
  });
});
