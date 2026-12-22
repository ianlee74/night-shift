import { describe, expect, it } from "vitest";
import { SAMPLES } from "../src/core/samples.js";
import { allAnswered, answersFor, planPages, questionKey, usersOf, type CartAnswers } from "../src/renderer/pages/pipeline/sample-cart.js";
import type { SampleInput } from "../src/shared/samples.js";

/** New pipeline → Set up (#274): the cart's questions are asked once, and samples with nothing new share a page. */

const conn: SampleInput = { id: "github", kind: "connection", label: "GitHub connection", help: "", codeHost: true };
const repo: SampleInput = { id: "repo", kind: "repo", label: "Repo", help: "", connection: "github" };
const label: SampleInput = { id: "label", kind: "text", label: "Label that starts it", help: "", default: "bug" };
const sample = (id: string, inputs: SampleInput[]) => ({ id, inputs });

describe("the cart's questions", () => {
  it("asks a question once for every sample that asks it, whatever its id", () => {
    const a = sample("a", [conn, repo, label]);
    const b = sample("b", [{ ...conn, id: "gh" }, { ...repo, id: "r", connection: "gh" }]);
    expect(questionKey(a, repo)).toBe(questionKey(b, b.inputs[1]!));
    expect(planPages([a, b])).toEqual([{ samples: ["a", "b"], keys: [questionKey(a, conn), questionKey(a, repo)] }]);
    expect(usersOf([a, b])[questionKey(a, repo)]).toEqual(["a", "b"]);
  });

  it("doesn't ask what has a default", () => {
    const a = sample("a", [label]);
    expect(planPages([a])).toEqual([{ samples: ["a"], keys: [] }]);
    expect(answersFor(a, { shared: {}, own: {} })).toEqual({ label: "bug" });
    expect(allAnswered(a, { shared: {}, own: {} })).toBe(true);
  });

  it("gives a sample with a new question its own page, asking only what's new", () => {
    const a = sample("a", [conn, repo]);
    const c = sample("c", [conn, repo, { id: "chan", kind: "text", label: "Channel", help: "" }]);
    const pages = planPages([a, c]);
    expect(pages.map((p) => p.samples)).toEqual([["a"], ["c"]]);
    expect(pages[1]!.keys).toEqual([questionKey(c, c.inputs[2]!)]);
  });

  it("a repo of another connection is another question", () => {
    const ado: SampleInput = { id: "ado", kind: "connection", label: "Azure DevOps connection", help: "", types: ["azure-devops"] };
    const a = sample("a", [conn, repo]);
    const b = sample("b", [ado, { ...repo, connection: "ado" }]);
    expect(questionKey(a, repo)).not.toBe(questionKey(b, b.inputs[1]!));
  });

  it("an answer given to one sample alone wins over the shared one", () => {
    const a = sample("a", [conn, repo]);
    const b = sample("b", [conn, repo]);
    const ans: CartAnswers = { shared: { [questionKey(a, conn)]: "gh", [questionKey(a, repo)]: "org/web" }, own: { b: { repo: "org/api" } } };
    expect(answersFor(a, ans)).toEqual({ github: "gh", repo: "org/web" });
    expect(answersFor(b, ans)).toEqual({ github: "gh", repo: "org/api" });
  });

  it("the SDLC samples share one page, and SDLC 5's own questions get a second", () => {
    const sdlc = SAMPLES.filter((s) => s.group === "sdlc");
    expect(sdlc).toHaveLength(7);
    const pages = planPages(sdlc);
    expect(pages).toHaveLength(2);
    expect(pages[0]!.samples).toHaveLength(6);
    expect(pages[1]!.samples).toEqual(["sdlc-release"]);
  });
});
