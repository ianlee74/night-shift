import { describe, expect, it } from "vitest";
import { PipelineConfig } from "../src/core/graph.js";
import { requirementsOf } from "../src/core/requirements.js";
import { checkPipeline, type CheckContext } from "../src/core/validate.js";

const ctx: CheckContext = { connectors: new Map([["repo", { type: "github", replyable: true, trigger: true, codeHost: true }]]), functions: new Map() };

const pipe = (trigger: object = {}, steps: object[] = [{ id: "go", name: "Go", kind: "build", mode: "text", prompt: "x" }], edges: object[] = [{ from: "idea", to: "go" }]) =>
  PipelineConfig.parse({
    id: "p",
    name: "P",
    triggers: [{ id: "idea", kind: "ai", everySec: 3600, prompt: "Ideas", key: "{{title}}", ...trigger }],
    steps,
    edges,
  });

const problems = (p: PipelineConfig, level: "error" | "warning") => checkPipeline(p, ctx).filter((x) => x.level === level).map((x) => x.message);

describe("AI trigger validation", () => {
  it("a valid AI trigger has no errors", () => {
    expect(problems(pipe(), "error")).toEqual([]);
  });
  it("needs a prompt", () => {
    expect(problems(pipe({ prompt: "  " }), "error")).toContain('AI trigger "idea" needs a prompt.');
  });
  it("needs an interval or times", () => {
    expect(problems(pipe({ everySec: undefined }), "error")).toContain('AI trigger "idea" needs an interval ("everySec") or times ("at").');
    expect(problems(pipe({ everySec: undefined, at: ["09:00"] }), "error")).toEqual([]);
  });
  it("can't write title or body", () => {
    const e = problems(pipe({ writes: { title: "text", body: "text" } }), "error");
    expect(e.some((m) => m.includes('writes "title"'))).toBe(true);
    expect(e.some((m) => m.includes('writes "body"'))).toBe(true);
  });
  it("warns about no key, a set tool and a short interval", () => {
    expect(problems(pipe({ key: undefined }), "warning").some((m) => m.includes("has no key"))).toBe(true);
    expect(problems(pipe({ connector: "repo", tool: "list_prs" }), "warning").some((m) => m.includes("ignores its connection"))).toBe(true);
    expect(problems(pipe({ everySec: 300 }), "warning").some((m) => m.includes("runs every 5 minutes"))).toBe(true);
    expect(problems(pipe(), "warning").some((m) => m.includes("paid AI call"))).toBe(false);
  });
  it("items from it can't be replied to or reacted to", () => {
    const steps = [
      { id: "r", name: "Reply", kind: "action", function: "reply-to-source", input: { text: "hi" } },
      { id: "x", name: "React", kind: "action", function: "react-to-source", input: { emoji: "eyes" } },
    ];
    const e = problems(pipe({}, steps, [{ from: "idea", to: "r" }, { from: "r", output: "done", to: "x" }]), "error");
    expect(e.some((m) => m.includes("can't be replied to"))).toBe(true);
    expect(e.some((m) => m.includes("can't take an emoji reaction"))).toBe(true);
  });
  it("adds no requirement on a code host", () => {
    expect(requirementsOf(pipe({ connector: "repo", tool: "list_issues" }), [{ id: "repo", type: "github" }])).toEqual([]);
  });
  it("leaves the new keys out of other triggers", () => {
    const p = PipelineConfig.parse({ id: "p", name: "P", triggers: [{ id: "s", kind: "schedule", everySec: 600 }], steps: [], edges: [] });
    const t = p.triggers[0]!;
    expect("prompt" in t || "model" in t || "perRun" in t).toBe(false);
  });
});
