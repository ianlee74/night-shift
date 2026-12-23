import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { FUNCTION_CONTRACT, STEP_CONTRACT, contractOf, repeatable } from "../src/core/step-contract.js";
import { markCallError, marksOf, outageOf } from "../src/core/step-errors.js";
import { BUILT_IN_FUNCTIONS } from "../src/core/validate.js";
import { STEP_KINDS } from "../src/core/graph.js";

/** docs/STEP-STANDARD.md against the code. When one of these fails, decide which of the two is right; don't just edit the test. */

const doc = fs.readFileSync("docs/STEP-STANDARD.md", "utf8").replace(/\r\n/g, "\n");
const section = (title: string) => doc.split(`\n## ${title}\n`)[1]?.split("\n## ")[0] ?? "";
const rows = (title: string) =>
  Object.fromEntries(
    section(title)
      .split("\n")
      .filter((l) => /^\| `/.test(l))
      .map((l) => l.split("|").slice(1, -1).map((c) => c.trim()))
      .map(([name, ...rest]) => [name!.replace(/`/g, ""), rest]),
  );

describe("the step standard", () => {
  it("has a row for every step kind that says what the engine does", () => {
    const words = {
      restart: { rerun: "runs again", ask: "asks you" },
      stopped: { abort: "stops at once", finish: "finishes first" },
      limit: { engine: "Night Shift's", provider: "the AI account's", none: "none: it only waits" },
    };
    const want = Object.fromEntries(Object.entries(STEP_CONTRACT).map(([k, c]) => [k, [c.writes ? "yes" : "no", words.restart[c.restart], words.stopped[c.stopped], words.limit[c.limit]]]));
    expect(rows("Step kinds")).toEqual(want);
    expect(Object.keys(STEP_CONTRACT).sort()).toEqual([...STEP_KINDS].sort());
  });

  it("has a row for every built-in function", () => {
    const got = Object.fromEntries(Object.entries(rows("Built-in functions")).map(([k, r]) => [k, r.slice(0, 2)]));
    expect(got).toEqual(Object.fromEntries(Object.entries(FUNCTION_CONTRACT).map(([k, c]) => [k, [c.repeatable ? "yes" : "no", c.restart === "ask" ? "asks you" : "runs again"]])));
    expect(Object.keys(FUNCTION_CONTRACT).sort()).toEqual(Object.keys(BUILT_IN_FUNCTIONS).sort());
  });

  it("numbers its rules, and the code refers to rules that exist", () => {
    const rules = [...section("The rules").matchAll(/^### (\d+)\. /gm)].map((m) => Number(m[1]));
    expect(rules).toEqual(rules.map((_, i) => i + 1));
    for (const f of ["engine", "join-failure", "step-errors", "step-contract"]) {
      const src = fs.readFileSync(`src/core/${f}.ts`, "utf8");
      for (const m of src.matchAll(/STEP-STANDARD\.md, rules? (\d+)(?: to (\d+))?/g)) for (const n of [m[1], m[2]]) if (n) expect(rules).toContain(Number(n));
    }
  });

  it("CLAUDE.md sends whoever changes a step here", () => {
    expect(fs.readFileSync("CLAUDE.md", "utf8")).toContain("docs/STEP-STANDARD.md");
  });

  it("an action that could do something twice is never rerun by itself", () => {
    expect(STEP_CONTRACT.action.restart).toBe("ask");
    expect(contractOf({ kind: "action", function: "someones-module" }).restart).toBe("ask");
    expect(contractOf({ kind: "action", function: "reply-to-source" }).restart).toBe("ask");
    expect(contractOf({ kind: "action", function: "open-prs" }).restart).toBe("rerun");
    expect(contractOf({ kind: "monitor", function: "watch-prs" }).restart).toBe("rerun");
    expect(repeatable({ kind: "action" })).toBe(false);
    expect(repeatable({ kind: "monitor" })).toBe(true);
  });
});

describe("what a failed call means", () => {
  const e = (x: object) => Object.assign(new Error("x"), x);
  it("tells not reached, no answer and refused apart", () => {
    expect(outageOf(e({ status: 503 }))).toBe("not-sent");
    expect(outageOf(new TypeError("fetch failed", { cause: e({ code: "ENOTFOUND" }) }))).toBe("not-sent");
    expect(outageOf(new TypeError("fetch failed", { cause: e({ code: "ECONNRESET" }) }))).toBe("no-answer");
    expect(outageOf(e({ status: 504 }))).toBe("no-answer");
    expect(outageOf(e({ name: "TimeoutError" }))).toBe("no-answer");
    expect(outageOf(e({ status: 422 }))).toBeNull();
    expect(outageOf(new Error("x"))).toBeNull();
  });

  it("only a write that can't be repeated is given up on", () => {
    expect(marksOf(markCallError(e({ status: 504 }), { write: true }))).toEqual({ retry: false });
    expect(marksOf(markCallError(e({ status: 504 }), { write: true, repeatable: true }))).toEqual({ unavailable: true });
    expect(marksOf(markCallError(e({ status: 504 }), { write: false }))).toEqual({ unavailable: true });
    expect(marksOf(markCallError(e({ status: 503 }), { write: true }))).toEqual({ unavailable: true });
    expect(marksOf(markCallError(e({ status: 422 }), { write: true }))).toEqual({});
  });
});
