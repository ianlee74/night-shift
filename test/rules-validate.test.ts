import { describe, expect, it } from "vitest";
import { PipelineConfig, outputsOf, graphHash } from "../src/core/graph.js";
import { envOf, fillTemplate, fillValue, parseRule, ruleRefs, RuleError, testRule } from "../src/core/rules.js";
import { checkPipeline, normalize, type CheckContext } from "../src/core/validate.js";

const env = (f: Record<string, unknown>, visits: Record<string, number> = {}) => envOf(f, visits, () => 1_000_000_000);

describe("rules", () => {
  it("compares, combines and reads paths", () => {
    expect(testRule("severity in ['high', 'critical']", env({ severity: "high" }))).toBe(true);
    expect(testRule("pr.state == 'merged' and not draft", env({ pr: { state: "merged" }, draft: false }))).toBe(true);
    expect(testRule("count > 2 or title contains 'urgent'", env({ count: 1, title: "very urgent" }))).toBe(true);
    expect(testRule("title startsWith 'Re:'", env({ title: "Fw: x" }))).toBe(false);
    expect(testRule("result.blocked == false", env({ result: { blocked: false } }))).toBe(true);
    expect(testRule("result.blocked == false", env({ result: { blocked: true } }))).toBe(false);
    expect(testRule("len(labels) >= 2", env({ labels: ["a", "b"] }))).toBe(true);
    expect(testRule("lower(app) == 'harbor'", env({ app: "Harbor" }))).toBe(true);
    expect(testRule("exists(missing)", env({}))).toBe(false);
  });

  it("counts visits and does time arithmetic", () => {
    expect(testRule("visits('implement') < 3", env({}, { implement: 2 }))).toBe(true);
    expect(testRule("visits('implement') < 3", env({}, { implement: 3 }))).toBe(false);
    expect(testRule("age(created) > days(3)", env({ created: new Date(1_000_000_000 - 4 * 86_400_000).toISOString() }))).toBe(true);
  });

  it("rejects bad rules with a message, and never evaluates code", () => {
    expect(() => parseRule("severity ==")).toThrow(RuleError);
    expect(() => parseRule("process.exit(1)")).toThrow(RuleError);
    expect(ruleRefs("a.b == 1 and visits('x') > 0")).toEqual({ fields: ["a"], visits: ["x"] });
  });

  it("fills templates; a lone {{field}} keeps its type", () => {
    const get = (p: string[]) => p.reduce<unknown>((c, k) => (c as Record<string, unknown> | undefined)?.[k], { title: "Hi", n: 3, pr: { url: "u" } });
    expect(fillTemplate("{{title}} ({{pr.url}}) {{x}} {y}", get)).toBe("Hi (u)  {y}");
    expect(fillValue({ count: "{{n}}", text: "n={{n}}", list: ["{{title}}"] }, get)).toEqual({ count: 3, text: "n=3", list: ["Hi"] });
  });
});

const ctx: CheckContext = {
  connectors: new Map([
    ["slack", { type: "slack", replyable: true, reactable: true, trigger: true }],
    ["repo", { type: "github", replyable: true, trigger: true }],
    ["mail", { type: "email", replyable: false, trigger: false }],
  ]),
  functions: new Map([["match-app", { kind: "decision", outputs: ["a", "b"] }]]),
};

const base = (over: Partial<PipelineConfig> = {}) =>
  PipelineConfig.parse({
    id: "p",
    name: "P",
    triggers: [{ id: "in", kind: "connector", connector: "slack" }],
    steps: [
      { id: "kind", name: "Kind", kind: "decision", method: "ai", prompt: "x", outputs: ["joke", "other"] },
      { id: "reply", name: "Reply", kind: "action", function: "reply-to-source", input: { text: "{{result}}" } },
      { id: "punch", name: "Punch", kind: "build", mode: "text", prompt: "go" },
    ],
    edges: [
      { from: "in", to: "kind" },
      { from: "kind", output: "joke", to: "punch" },
      { from: "punch", to: "reply" },
      { from: "kind", output: "other", to: "reply" },
    ],
    ...over,
  });

const errors = (p: PipelineConfig) => checkPipeline(p, ctx).filter((x) => x.level === "error").map((x) => x.message);

describe("validator", () => {
  it("warns when a known field is written in single braces, but not other braces", () => {
    const p = base({ steps: base().steps.map((st) => (st.id === "punch" ? { ...st, prompt: "Finish {title}; code: if (x) {return} {\"a\": 1}" } : st)) });
    const plain = checkPipeline(p, ctx).filter((x) => x.message.includes("plain text")).map((x) => x.message);
    expect(plain).toEqual([`"Punch" has {title}, which is plain text. Write {{title}} to fill in the field.`]);
    const esc = base({ steps: base().steps.map((st) => (st.id === "punch" ? { ...st, prompt: "out\\{{title}}.md, in\\\\{{body}}" } : st)) });
    expect(checkPipeline(esc, ctx).filter((x) => x.message.includes("plain text")).map((x) => x.message)).toEqual([
      `"Punch" has \\{{title}}, which is plain text: \\{{ writes a literal {{. To put a backslash before the field, write \\\\{{title}}.`,
    ]);
  });
  it("knows {{me}} everywhere and keeps the name to itself", () => {
    const withStep = (over: Record<string, unknown>) => base({ steps: base().steps.map((st) => (st.id === "punch" ? { ...st, ...over } : st)) });
    const nothing = (p: PipelineConfig) => checkPipeline(p, ctx).filter((x) => x.message.includes("nothing before it writes")).map((x) => x.message);
    expect(nothing(withStep({ prompt: "by {{me}} and {{ me }}" }))).toEqual([]);
    expect(nothing(base({ steps: base().steps.map((st) => (st.id === "kind" ? { ...st, method: "rule", prompt: undefined, rules: [{ if: "data.assignees contains me", then: "joke" }], else: "other" } : st)) }))).toEqual([]);
    const built = `"Punch" writes {{me}}, which is built in: give the field another name.`;
    expect(errors(withStep({ writes: { me: "text" } }))).toContain(built);
    expect(errors(withStep({ kind: "action", mode: undefined, connector: "repo", tool: "get_issue", save: { me: "login" } }))).toContain(built);
    const t = base({ triggers: [{ id: "in", kind: "connector", connector: "slack", save: { me: "x" } }] as unknown as PipelineConfig["triggers"] });
    expect(errors(t)).toContain(`"in" writes {{me}}, which is built in: give the field another name.`);
  });

  it("passes a good pipeline and fills single outputs on edges", () => {
    expect(errors(base())).toEqual([]);
    expect(normalize(base()).edges.find((e) => e.from === "punch")!.output).toBe("done");
  });

  it("checks an Ask me's questions and goOn", () => {
    const ask = (over: Record<string, unknown>, writes: Record<string, "questions" | "text"> = { qs: "questions" }) =>
      base({
        steps: [...base().steps.map((s) => (s.id === "punch" ? { ...s, writes } : s)), { id: "a", name: "A", kind: "ask", question: "ok?", outputs: ["build", "stop"], ...over } as never],
        edges: [...base().edges, { from: "punch", to: "a" }] as never,
      });
    const all = (p: PipelineConfig) => checkPipeline(p, ctx);
    expect(errors(ask({ questions: "qs", goOn: "build" }))).toEqual([]);
    expect(errors(ask({ questions: "qs", goOn: "nope" })).join("\n")).toMatch(/isn't one of its outputs/);
    expect(errors(ask({ goOn: "build" })).join("\n")).toMatch(/takes no questions/);
    expect(all(ask({ questions: "qs" }, { qs: "text" })).some((x) => x.level === "warning" && /type questions/.test(x.message))).toBe(true);
    expect(all(ask({ questions: "missing" })).some((x) => x.level === "warning" && /no step writes/.test(x.message))).toBe(true);
  });

  it("finds edges to nowhere, unknown outputs and unknown functions", () => {
    const p = base({ edges: [...base().edges, { from: "kind", output: "nope", to: "reply" }, { from: "kind", output: "joke", to: "ghost" }] });
    const e = errors(p).join("\n");
    expect(e).toMatch(/no output "nope"/);
    expect(e).toMatch(/ghost/);
    const f = base({ steps: [...base().steps, { id: "m", name: "M", kind: "decision", method: "code", code: { module: "nope" }, outputs: ["x"] } as never] });
    expect(errors(f).join("\n")).toMatch(/isn't installed/);
  });

  it("insists a function's outputs are on the step and its kind matches", () => {
    const f = base({ steps: [...base().steps, { id: "m", name: "M", kind: "decision", method: "code", code: { module: "match-app" }, outputs: ["a"] } as never] });
    expect(errors(f).join("\n")).toMatch(/add it to the step's outputs/);
  });

  it("reply to source needs every trigger that reaches it to be replyable", () => {
    const p = base({ triggers: [...base().triggers, { id: "tick", kind: "schedule", everySec: 600 } as never], edges: [...base().edges, { from: "tick", to: "kind" }] });
    expect(errors(p).join("\n")).toMatch(/replies to the source/);
  });

  it("react to source needs an emoji, and every trigger that reaches it to take reactions", () => {
    const react = (input: unknown) => ({ id: "eyes", name: "Eyes", kind: "action", function: "react-to-source", input }) as never;
    const ok = base({ steps: [...base().steps, react({ emoji: "eyes" })], edges: [...base().edges, { from: "in", to: "eyes" }] });
    expect(errors(ok)).toEqual([]);
    const empty = base({ steps: [...base().steps, react({ emoji: " " })], edges: [...base().edges, { from: "in", to: "eyes" }] });
    expect(errors(empty).join("\n")).toMatch(/needs the emoji to react with/);
    const gh = base({ triggers: [{ id: "in", kind: "connector", connector: "repo" } as never], steps: [...base().steps, react({ emoji: "eyes" })], edges: [...base().edges, { from: "in", to: "eyes" }] });
    expect(errors(gh).join("\n")).toMatch(/can't take an emoji reaction/);
  });

  it("rejects two branches that can run at once writing the same field", () => {
    const p = base({
      steps: [...base().steps, { id: "p2", name: "Punch 2", kind: "build", mode: "text", prompt: "go" } as never],
      edges: [...base().edges, { from: "kind", output: "joke", to: "p2" }],
    });
    expect(errors(p).join("\n")).toMatch(/write \{\{result\}\}/);
  });

  it("outputs: built-ins last; the graph hash ignores positions", () => {
    expect(outputsOf(base().steps[0]!)).toEqual(["joke", "other", "error", "needs you"]);
    const a = base();
    const b = { ...a, steps: a.steps.map((s) => ({ ...s, x: 100, y: 50 })) };
    expect(graphHash(a)).toBe(graphHash(b));
  });
});

describe("text from people who can't write to a public repo", () => {
  const gctx = (vis: "public" | "private" | "unknown"): CheckContext => ({
    connectors: new Map([["gh", { type: "github", replyable: true, trigger: true, codeHost: true, trustGate: true }]]),
    functions: new Map(),
    repoVisibility: () => vis,
  });
  const AGENT = { id: "fix", name: "Fix", kind: "build", mode: "agent", prompt: "fix {{body}}", workspace: { type: "git", connector: "gh", repo: "o/app" } };
  const WRITE = { id: "lab", name: "Label", kind: "action", connector: "gh", tool: "add_labels", input: { ref: "{{ref}}", labels: ["x"] } };
  const ASK = { id: "ok", name: "OK?", kind: "ask", question: "Go?", outputs: ["yes"] };
  const make = (trigger: Record<string, unknown>, steps: unknown[], edges: { from: string; output?: string; to: string }[]) =>
    PipelineConfig.parse({ id: "p", name: "P", triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: "repo:o/app label:x" }, ...trigger }], steps, edges });
  const warns = (p: PipelineConfig, c: CheckContext) => checkPipeline(p, c).filter((x) => x.level === "warning" && /can't write to/.test(x.message));

  it("warns where an explicit Take them reaches an agent that edits files, or a write, with no Ask me", () => {
    const p = make({ untrusted: "take" }, [AGENT, WRITE], [{ from: "in", to: "fix" }, { from: "fix", output: "done", to: "lab" }]);
    const w = warns(p, gctx("public"));
    expect(w.map((x) => x.at)).toEqual(expect.arrayContaining(["fix", "lab"]));
    expect(w.find((x) => x.at === "fix")!.message).toMatch(/can come from people who can't write to o\/app, and reach this agent, which edits files, without an Ask me/);
    expect(w.find((x) => x.at === "lab")!.message).toMatch(/this action, which writes,/);
    expect(warns(p, gctx("unknown")).length).toBe(2);
  });

  it("doesn't warn behind an Ask me, with Skip or Ask first, left unset, or on a private repo", () => {
    const behind = make({ untrusted: "take" }, [ASK, AGENT], [{ from: "in", to: "ok" }, { from: "ok", output: "yes", to: "fix" }]);
    expect(warns(behind, gctx("public"))).toEqual([]);
    for (const untrusted of ["skip", "ask", undefined]) expect(warns(make({ untrusted }, [AGENT], [{ from: "in", to: "fix" }]), gctx("public"))).toEqual([]);
    expect(warns(make({ untrusted: "take" }, [AGENT], [{ from: "in", to: "fix" }]), gctx("private"))).toEqual([]);
  });

  it("warns for a schedule on a code host that reads issue text, not for one that lists repos", () => {
    const sched = (tool: string) => make({ kind: "schedule", everySec: 3600, tool, items: "", key: "{{number}}" }, [AGENT], [{ from: "in", to: "fix" }]);
    expect(warns(sched("list_issues"), gctx("unknown")).map((x) => x.at)).toEqual(["fix"]);
    expect(warns(sched("account_repos"), gctx("unknown"))).toEqual([]);
  });
});

describe("turned-off steps", () => {
  const mk = (extra: Record<string, unknown> = {}, askOff = false) =>
    PipelineConfig.parse({
      id: "p",
      name: "P",
      triggers: [{ id: "in", kind: "schedule", everySec: 3600, tool: "t", connector: "slack" }],
      steps: [
        { id: "w", name: "Writer", kind: "build", mode: "text", prompt: "x", writes: { note: "text" }, ...extra },
        { id: "r", name: "Reader", kind: "build", mode: "text", prompt: "uses {{note}}" },
        { id: "a", name: "Gate", kind: "ask", question: "ok?", outputs: ["yes"], ...(askOff ? { disabled: true } : {}) },
      ],
      edges: [
        { from: "in", to: "w" },
        { from: "w", to: "r" },
        { from: "r", to: "a" },
      ],
    });
  const msgs = (p: PipelineConfig) => checkPipeline(p, ctx).filter((x) => x.level === "warning").map((x) => x.message);

  it("warns when a field is only written by a step that's turned off", () => {
    expect(msgs(mk({ disabled: true })).some((m) => m.includes(`which only "Writer" writes, and "Writer" is turned off`))).toBe(true);
    expect(msgs(mk()).some((m) => m.includes("turned off"))).toBe(false);
  });

  it("warns that turning off an Ask me has no effect", () => {
    expect(msgs(mk({}, true)).some((m) => m.includes("turning it off has no effect"))).toBe(true);
  });

  it("a tool call's rules may read its result and its own saved fields, but its input may not", () => {
    const call = (step: Record<string, unknown>) =>
      PipelineConfig.parse({
        id: "c",
        name: "C",
        triggers: [{ id: "in", kind: "connector", connector: "repo" }],
        steps: [{ id: "find", name: "Find", ...step }],
        edges: [{ from: "in", to: "find" }],
      });
    const reads = (p: PipelineConfig) => msgs(p).filter((m) => m.includes("nothing before it writes"));
    const action = { kind: "action", connector: "repo", tool: "find_pr", save: { pr: "number" }, rules: [{ if: "not result.number or pr == 0", then: "none" }], outputs: ["none"] };
    expect(reads(call(action))).toEqual([]);
    const monitor = { kind: "monitor", connector: "repo", tool: "get_pr", everySec: 60, save: { state: "state" }, rules: [{ if: "result.merged or state == 'closed'", then: "over" }], outputs: ["over"] };
    expect(reads(call(monitor))).toEqual([]);
    expect(reads(call({ ...action, input: { number: "{{pr}}" } }))).toEqual([`"Find" reads {{pr}}, which nothing before it writes.`]);
    expect(reads(call({ kind: "decision", method: "rule", rules: [{ if: "result.number > 0", then: "none" }], outputs: ["none"] }))).toEqual([`"Find" reads {{result}}, which nothing before it writes.`]);
  });

  it("normalize drops disabled: false, so hashes stay as they were", () => {
    const on = mk({ disabled: false });
    expect(normalize(on).steps[0]).not.toHaveProperty("disabled");
    expect(graphHash(normalize(on))).toBe(graphHash(normalize(mk())));
  });
});
