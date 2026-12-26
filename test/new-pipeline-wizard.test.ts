import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { drawable, readDrawing } from "../src/renderer/pages/pipeline/drawable.js";
import { createEmpty, dropAnswers, leaveAnswers, leftAnswers, likelyId, oneAtATime, type WizardAnswers } from "../src/renderer/pages/pipeline/new-draft.js";

const root = path.join(import.meta.dirname, "..");
const page = (f: string) => fs.readFileSync(path.join(root, "src/renderer/pages/pipeline", f), "utf8").replace(/\r\n/g, "\n");

describe("drawing a file as it's typed (B12)", () => {
  const whole = `nightShift: 3
pipelines:
  - id: p
    name: P
    triggers:
      - {id: t, kind: schedule, everySec: 300, at: ["09:00"], days: [mon]}
    steps:
      - {id: a, name: Sort, kind: decision, method: rule, rules: [{if: "true", then: yes-it-is}], else: other, x: 300, y: 0}
      - {id: b, name: Fix, kind: build, prompt: hello, disabled: true}
    subpipelines:
      - {id: s, name: Errors, color: "#ff8a7a"}
    edges:
      - {from: t, to: a}
      - {from: a, output: other, to: b}
      - {from: b, output: error, to: s}
`;

  it("never throws, whatever has been typed so far", () => {
    for (let i = 0; i <= whole.length; i++) expect(() => readDrawing(whole.slice(0, i)), JSON.stringify(whole.slice(0, i).slice(-30))).not.toThrow();
    expect(drawable(whole)?.steps.map((s) => s.id)).toEqual(["a", "b"]);
    expect(readDrawing(whole).problem).toBeUndefined();
  });

  it("leaves out an empty step and says so", () => {
    const r = readDrawing("pipelines:\n  - steps:\n      - \n      - {id: a, kind: build}\n");
    expect(r.pipeline?.steps.map((s) => s.id)).toEqual(["a"]);
    expect(r.problem).toBe("Left out of the drawing: step 1 has no id.");
  });

  it("copes with any value of the wrong shape", () => {
    const doc = parse(whole) as Record<string, unknown>;
    const junk = [null, 7, "x", [], [null], {}, { a: 1 }, true];
    const walk = (at: Record<string, unknown> | unknown[]) => {
      for (const k of Object.keys(at)) {
        const o = at as Record<string, unknown>;
        const was = o[k];
        for (const j of junk) {
          o[k] = j;
          expect(() => readDrawing(JSON.stringify(doc)), `${k} = ${JSON.stringify(j)}`).not.toThrow();
        }
        o[k] = was;
        if (was && typeof was === "object") walk(was as Record<string, unknown>);
      }
    };
    walk(doc);
  });

  it("says why it can't draw what isn't a pipeline file", () => {
    expect(readDrawing("a: [").problem).toMatch(/isn't valid YAML yet/);
    expect(readDrawing("kind: project").problem).toMatch(/no pipeline in this yet/);
  });

  it("draws every sample whole", () => {
    for (const f of fs.readdirSync(path.join(root, "samples")).filter((x) => x.endsWith(".yaml"))) {
      const text = fs.readFileSync(path.join(root, "samples", f), "utf8");
      if (!(parse(text) as { pipelines?: unknown }).pipelines) continue;
      const r = readDrawing(text);
      expect(r.pipeline, f).not.toBeNull();
      expect(r.problem, f).toBeUndefined();
    }
  });
});

describe("making an empty pipeline (B1)", () => {
  it("asks the engine for a free id, and never saves under one it made up", async () => {
    const calls: [string, unknown][] = [];
    const id = await createEmpty(async (cmd, args) => (calls.push([cmd, args]), { pipeline: { id: "triage-2" } }), " Triage ", "work");
    expect(id).toBe("triage-2");
    expect(calls).toEqual([["pipeline.create", { name: "Triage", project: "work" }]]);
    expect(page("NewPipeline.tsx")).not.toContain('"pipeline.put"');
  });
  it("shows the id it will most likely get", () => {
    expect(likelyId("Triage", ["other"])).toBe("triage");
    expect(likelyId("Triage", ["triage", "triage-2"])).toBe("triage-3");
  });
});

describe("the wizard's last button (B17)", () => {
  it("does its work once, however often it's pressed", async () => {
    const only = oneAtATime();
    let made = 0;
    let done!: () => void;
    const first = only(() => (made++, new Promise<void>((r) => (done = r))));
    await only(async () => void made++);
    expect(made).toBe(1);
    done();
    await first;
    await only(async () => void made++);
    expect(made).toBe(2);
  });
  it("can be pressed again after a failure", async () => {
    const only = oneAtATime();
    await expect(only(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
    let made = 0;
    await only(async () => void made++);
    expect(made).toBe(1);
  });
  it("is left alone by Enter while busy or held down", () => {
    expect(page("NewPipeline.tsx")).toContain('e.key === "Enter" && !e.repeat && !keys.current.busy');
  });
});

describe("closing the wizard early (U12)", () => {
  const a = (o: Partial<WizardAnswers>): WizardAnswers => ({ at: 2, page: 0, start: "empty", project: { id: "p", name: "", fresh: false }, brief: "", name: "", from: "", copyName: "", yaml: "", cart: [], answers: { shared: {}, own: {} }, split: {}, ...o });
  beforeEach(dropAnswers);
  it("keeps answers somebody would have to give again", () => {
    for (const o of [{ start: "example", cart: ["x"] }, { start: "import", yaml: "a" }, { start: "copy", from: "p" }, { start: "assistant", brief: "do" }, { start: "empty", name: "N" }] as Partial<WizardAnswers>[]) {
      dropAnswers();
      leaveAnswers(a(o));
      expect(leftAnswers(), JSON.stringify(o)).toMatchObject(o);
    }
  });
  it("doesn't let an untouched wizard replace them", () => {
    leaveAnswers(a({ name: "N" }));
    leaveAnswers(a({ at: 0, start: null }));
    expect(leftAnswers()?.name).toBe("N");
    dropAnswers();
    expect(leftAnswers()).toBeNull();
  });
});

it("no failure in the wizard or Versions is swallowed (B37)", () => {
  expect(page("NewPipeline.tsx")).not.toContain(".catch(() => {})");
  expect(page("NewPipeline.tsx").match(/setDryFailed\(\(f\)/g)).toHaveLength(2);
  const v = page("Versions.tsx");
  expect(v).not.toMatch(/async \(v: VersionRow\)/);
  expect(v).toContain("if (!r) return;");
});
