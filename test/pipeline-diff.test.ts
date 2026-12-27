import { describe, expect, it } from "vitest";
import { MAX_DIFF_CHARS, diffSettings } from "../src/core/pipeline-diff.js";

const cfg = () => ({
  id: "inbox",
  name: "Inbox",
  project: "pj",
  running: false,
  triggers: [{ id: "new", kind: "schedule", at: ["08:00"], x: 0, y: 0 }],
  steps: [
    { id: "triage", name: "Triage", kind: "decision", method: "ai", prompt: "Is it a bug?", outputs: ["yes", "no"], x: 200, y: 0 },
    { id: "send", name: "Send", kind: "action", function: "reply-to-source", input: { text: "Hello", tone: "plain" }, x: 400, y: 0 },
  ],
  edges: [
    { from: "new", to: "triage" },
    { from: "triage", output: "yes", to: "send" },
  ],
  retries: [60],
});

type Cfg = any;
const edit = (f: (c: Cfg) => void): Cfg => {
  const c = cfg() as Cfg;
  f(c);
  return c;
};

describe("diffSettings", () => {
  it("reports added, removed and changed boxes, lines and pipeline settings with old and new values", () => {
    const after = edit((c) => {
      c.name = "Inbox 2";
      c.maxItems = 3;
      c.triggers[0].at = ["09:00"];
      c.triggers.push({ id: "other", kind: "schedule", everySec: 600 });
      c.steps[0].prompt = "Is it urgent?";
      c.steps[1].input.text = "Hi";
      c.steps.push({ id: "wait", name: "Wait", kind: "wait", waitSec: 60 });
      c.subpipelines = [{ id: "sub", name: "Tidy" }];
      c.edges = [
        { from: "new", to: "triage" },
        { from: "triage", output: "no", to: "send" },
      ];
    });
    const d = diffSettings(cfg(), after);
    expect(d.status).toBe("changed");
    expect(d.changes).toContainEqual({ change: "changed", what: "step", id: "triage", name: "Triage", fields: [{ field: "prompt", before: "Is it a bug?", after: "Is it urgent?" }] });
    expect(d.changes).toContainEqual({ change: "changed", what: "step", id: "send", name: "Send", fields: [{ field: "input.text", before: "Hello", after: "Hi" }] });
    expect(d.changes).toContainEqual({ change: "changed", what: "trigger", id: "new", fields: [{ field: "at", before: ["08:00"], after: ["09:00"] }] });
    expect(d.changes).toContainEqual(expect.objectContaining({ change: "added", what: "trigger", id: "other", settings: expect.objectContaining({ everySec: 600 }) }));
    expect(d.changes).toContainEqual(expect.objectContaining({ change: "added", what: "step", id: "wait", name: "Wait", settings: expect.objectContaining({ waitSec: 60 }) }));
    expect(d.changes).toContainEqual(expect.objectContaining({ change: "added", what: "sub-pipeline", id: "sub", name: "Tidy" }));
    expect(d.changes).toContainEqual({ change: "removed", what: "line", from: "triage", output: "yes", to: "send" });
    expect(d.changes).toContainEqual({ change: "added", what: "line", from: "triage", output: "no", to: "send" });
    expect(d.changes).toContainEqual({ change: "changed", what: "pipeline", fields: [{ field: "name", before: "Inbox", after: "Inbox 2" }, { field: "maxItems", after: 3 }] });
    const back = diffSettings(after, cfg());
    expect(back.changes).toContainEqual(expect.objectContaining({ change: "removed", what: "step", id: "wait" }));
    expect(back.counts).toEqual({ added: d.counts.removed, removed: d.counts.added, changed: d.counts.changed });
  });

  it("is same for equal configs, another key order, a line naming its only output and an old config without defaults", () => {
    expect(diffSettings(cfg(), cfg()).status).toBe("same");
    const reorderedKeys = edit((c) => (c.steps[1].input = { tone: "plain", text: "Hello" }));
    expect(diffSettings(cfg(), reorderedKeys).status).toBe("same");
    const named = edit((c) => {
      c.steps.push({ id: "wait", name: "Wait", kind: "wait" });
      c.edges.push({ from: "wait", to: "send" });
    });
    const namedOut = structuredClone(named);
    namedOut.edges.at(-1).output = "done";
    expect(diffSettings(named, namedOut).status).toBe("same");
    const full = edit((c) => {
      c.retries = [60, 600];
      Object.assign(c.steps[0], { rules: [], writes: {}, model: "auto", pauseBefore: false, join: "active", disabled: false });
    });
    const old = edit((c) => {
      delete c.retries;
      c.requirements = [];
      c.subpipelines = [];
    });
    expect(diffSettings(old, full)).toMatchObject({ status: "same", changes: [], ignored: [] });
  });

  it("is ignored-only for a move, a description, a changed order and the sample record", () => {
    expect(diffSettings(cfg(), edit((c) => (c.steps[0].x = 999)))).toMatchObject({ status: "ignored-only", ignored: ["positions"] });
    expect(diffSettings(cfg(), edit((c) => (c.steps[0].description = "Sorts.")))).toMatchObject({ status: "ignored-only", ignored: ["descriptions"] });
    expect(diffSettings(cfg(), edit((c) => (c.steps[0].customizationNote = "Ours.")))).toMatchObject({ status: "ignored-only", ignored: ["customization notes"] });
    expect(diffSettings(cfg(), edit((c) => (c.description = "All of it.")))).toMatchObject({ status: "ignored-only", ignored: ["descriptions"] });
    expect(diffSettings(cfg(), edit((c) => c.steps.reverse()))).toMatchObject({ status: "ignored-only", ignored: ["order"] });
    expect(diffSettings(cfg(), edit((c) => c.edges.reverse()))).toMatchObject({ status: "ignored-only", ignored: ["order"] });
    expect(diffSettings(cfg(), edit((c) => ((c.unreviewed = true), (c.origin = { sample: "s", version: 1 }), (c.running = true)))).ignored.sort()).toEqual(["review mark", "sample record"]);
  });

  it("doesn't throw on an invalid draft, and an invalid box doesn't make others look changed", () => {
    const bad = edit((c) => {
      c.name = "";
      c.steps[0].name = "";
      c.steps[0].rules = "nope";
      c.steps[0].outputs = null;
    });
    const d = diffSettings(cfg(), bad);
    expect(d.changes.map((c) => c.id ?? c.what)).not.toContain("send");
    expect(d.changes.find((c) => c.id === "triage")!.fields!.map((f) => f.field)).toContain("name");
    expect(() => diffSettings(undefined, { steps: [null, 1], edges: "x", triggers: {} })).not.toThrow();
    expect(() => diffSettings({}, { steps: [{ id: "a", kind: "decision", method: "rule", rules: [null] }], edges: [{ from: "a", to: "b" }] })).not.toThrow();
  });

  it("removes secrets everywhere and still reports a changed one", () => {
    const one = `ghp_${"a".repeat(30)}`;
    const two = `ghp_${"b".repeat(30)}`;
    const pem = "-----BEGIN PRIVATE KEY-----\nMIIBODYOFTHEKEY\n-----END PRIVATE KEY-----";
    const before = edit((c) => (c.steps[0].prompt = `Use ${one}`));
    const after = edit((c) => {
      c.steps[0].prompt = `Use ${two}`;
      c.steps[1].input = { [two]: pem };
      c.name = two;
    });
    const d = diffSettings(before, after);
    const json = JSON.stringify(d);
    expect(json).not.toContain("ghp_");
    expect(json).not.toContain("MIIBODY");
    expect(d.changes.find((c) => c.id === "triage")!.fields).toEqual([{ field: "prompt", before: "[secret]", after: "[secret]", secret: true }]);
    // Shortening can't leave part of a key.
    const long = diffSettings(before, edit((c) => (c.steps[0].prompt = `${"x".repeat(100)} ${two} ${"y".repeat(5000)}`)), 700);
    expect(long.incomplete).toBeTruthy();
    expect(JSON.stringify(long)).not.toMatch(/ghp_|aaaaaaaa|bbbbbbbb/);
  });

  it("gives a long multi-line text as a complete line diff", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `Line ${i} of the instructions.`);
    const before = edit((c) => (c.steps[0].prompt = lines.join("\n")));
    const after = edit((c) => (c.steps[0].prompt = lines.map((l, i) => (i === 100 ? "A new line." : l)).join("\n")));
    const d = diffSettings(before, after, 3_000);
    expect(d.incomplete).toBeUndefined();
    const f = d.changes[0]!.fields![0]!;
    expect(f.diff).toContain("- Line 100 of");
    expect(f.diff).toContain("+ A new line.");
    expect(f.diff).toContain("  Line 98 of");
    expect(f.diff).not.toContain("Line 97 of");
    expect(f.before).toBeUndefined();
  });

  it("shortens, names and leaves out in turn, always within the limit, with both excerpts showing the difference", () => {
    const before = edit((c) => (c.steps[0].prompt = `${"a".repeat(20_000)}OLD${"z".repeat(20_000)}`));
    const after = edit((c) => (c.steps[0].prompt = `${"a".repeat(20_000)}NEW${"z".repeat(19_000)}`));
    const d = diffSettings(before, after);
    expect(JSON.stringify(d).length).toBeLessThanOrEqual(MAX_DIFF_CHARS);
    expect(d.incomplete).toContain("shortened");
    const f = d.changes[0]!.fields![0]!;
    expect(f.before).toContain("OLD");
    expect(f.after).toContain("NEW");
    expect(f.before).toMatch(/^….*…$/);

    const many = edit((c) => {
      for (let i = 0; i < 80; i++) c.steps.push({ id: `s${i}`, name: `Step ${i}`, kind: "ask", question: "q".repeat(1000) });
    });
    const sizes = [60_000, 20_000, 7_000, 2_000, 600].map((max) => {
      const r = diffSettings(cfg(), many, max);
      expect(JSON.stringify(r).length).toBeLessThanOrEqual(max);
      expect(r.counts).toEqual({ added: 80, removed: 0, changed: 0 });
      return r;
    });
    expect(sizes[2]!.incomplete).toContain("values are left out");
    expect(sizes.at(-1)!.incomplete).toMatch(/\d+ of 80 changes are left out/);
    expect(sizes.at(-1)!.changes.length).toBeLessThan(80);
  });
});
