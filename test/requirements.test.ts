import { describe, expect, it } from "vitest";
import { PipelineConfig } from "../src/core/graph.js";
import { expandRows, requirementsOf, type ConnectorInfo, type Needed } from "../src/core/requirements.js";
import { checkRequirements, setupRequirements } from "../src/host/requirements-check.js";

const CONNS: ConnectorInfo[] = [
  { id: "gh", type: "github" },
  { id: "ado", type: "azure-devops" },
  { id: "slack", type: "slack" },
];

const pipe = (o: Record<string, unknown>) => PipelineConfig.parse({ id: "p", name: "P", ...o });
const trig = (search: string, extra: Record<string, unknown> = {}) => ({ id: "t", name: "Issues", kind: "connector", connector: "gh", query: { search }, ...extra });
const act = (tool: string, input: unknown, extra: Record<string, unknown> = {}) => ({ id: `s-${tool.replaceAll("_", "-")}`, name: `Step ${tool}`, kind: "action", connector: "gh", tool, input, ...extra });
const find = (list: Needed[], name: string, kind = "label") => list.find((n) => n.kind === kind && n.name.toLowerCase() === name.toLowerCase());
const names = (list: Needed[], kind = "label") =>
  list
    .filter((n) => n.kind === kind)
    .map((n) => n.name)
    .sort();

describe("requirementsOf", () => {
  it("reads labels from a trigger's search and an add_labels step", () => {
    const p = pipe({ triggers: [trig("repo:o/r label:ready -label:wip is:open")], steps: [act("add_labels", { ref: "{{ref}}", labels: ["built"] })] });
    const l = requirementsOf(p, CONNS);
    expect(names(l)).toEqual(["built", "ready", "wip"]);
    for (const n of l) expect(n.repos).toEqual(["o/r"]);
    expect(find(l, "ready")!.usedBy).toEqual(["Issues"]);
    expect(find(l, "built")!.usedBy).toEqual(["Step add_labels"]);
  });

  it("reads label:a,b and quoted names", () => {
    const l = requirementsOf(pipe({ triggers: [trig('repo:o/r label:a,b label:"x y"')] }), CONNS);
    expect(names(l)).toEqual(["a", "b", "x y"]);
  });

  it("reads type: as an issue type, but not type:issue or type:any", () => {
    const l = requirementsOf(pipe({ triggers: [trig("repo:o/r type:Bug"), trig("repo:o/r type:issue", { id: "t2" }), trig("repo:o/r type:any", { id: "t3" })] }), CONNS);
    expect(names(l, "issue-type")).toEqual(["Bug"]);
    expect(names(l)).toEqual([]);
  });

  it("reads labels contains rules in a decision, an action and a trigger filter", () => {
    const p = pipe({
      triggers: [trig("repo:o/r is:open", { filter: "data.labels contains 'from-filter'" })],
      steps: [
        { id: "d", name: "Decide", kind: "decision", method: "rule", rules: [{ if: "labels contains \"from-decision\"", then: "yes" }], else: "no" },
        act("comment", { ref: "{{ref}}", body: "x" }, { rules: [{ if: "data.labels contains 'from-action'", then: "ok" }] }),
      ],
    });
    expect(names(requirementsOf(p, CONNS))).toEqual(["from-action", "from-decision", "from-filter"]);
  });

  it("reads create_issue labels and type, and set_issue_type (null skipped)", () => {
    const p = pipe({
      steps: [
        act("create_issue", { repo: "o/other", title: "t", body: "b", labels: ["bug"], type: "Task" }),
        act("set_issue_type", { ref: "{{ref}}", type: "Feature" }, { id: "a" }),
        act("set_issue_type", { ref: "{{ref}}", type: null }, { id: "b" }),
      ],
    });
    const l = requirementsOf(p, CONNS, { gh: ["o/proj"] });
    expect(find(l, "bug")!.repos).toEqual(["o/other"]);
    expect(find(l, "Task", "issue-type")!.repos).toEqual(["o/other"]);
    expect(find(l, "Feature", "issue-type")!.repos).toEqual(["o/proj"]);
    expect(names(l, "issue-type")).toEqual(["Feature", "Task"]);
  });

  it("reads a schedule trigger's list_issues label", () => {
    const p = pipe({ triggers: [{ id: "s", kind: "schedule", connector: "gh", everySec: 3600, tool: "list_issues", input: { repo: "o/r", label: "stale" } }] });
    const n = find(requirementsOf(p, CONNS), "stale")!;
    expect(n.repos).toEqual(["o/r"]);
    expect(n.usedBy).toEqual(["s"]);
  });

  it("leaves out a name with an item field, and a templated repo falls back", () => {
    const p = pipe({
      triggers: [trig("repo:o/r is:open")],
      steps: [act("add_labels", { ref: "{{ref}}", labels: ["{{data.kind}}"] }), act("create_issue", { repo: "{{data.repo}}", title: "t", body: "b", labels: ["x"] }, { id: "c" })],
    });
    const l = requirementsOf(p, CONNS);
    expect(find(l, "{{data.kind}}")).toBeUndefined();
    expect(find(l, "x")!.repos).toEqual(["o/r"]);
  });

  it("leaves out an item-field issue type from set_issue_type and create_issue", () => {
    const p = pipe({
      triggers: [trig("repo:o/r is:open")],
      steps: [
        act("set_issue_type", { ref: "{{ref}}", type: "{{type}}" }),
        act("create_issue", { repo: "o/r", title: "t", body: "b", type: "{{data.type}}", labels: ["{{data.kind}}", "keep"] }, { id: "c" }),
      ],
    });
    const l = requirementsOf(p, CONNS);
    expect(l.filter((n) => n.kind === "issue-type")).toEqual([]);
    expect(l.filter((n) => n.kind === "label").map((n) => n.name)).toEqual(["keep"]);
  });

  it("leaves out item fields in searches, rules and the requirements key", () => {
    const p = pipe({
      triggers: [trig('repo:o/r label:"{{x}}"')],
      steps: [act("add_labels", { ref: "{{ref}}", labels: ["a"] }, { rules: [{ if: "labels contains '{{y}}'", then: "ok" }] })],
      requirements: [{ connector: "gh", label: "{{z}}" }],
    });
    const names = requirementsOf(p, CONNS).map((n) => n.name);
    expect(names).not.toContainEqual(expect.stringContaining("{{"));
  });

  it("a row with no repo to go on is still unresolved", () => {
    const rows = expandRows(requirementsOf(pipe({ steps: [act("add_labels", { ref: "{{ref}}", labels: ["a"] })] }), CONNS), CONNS);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ repo: null, status: "unresolved" });
  });

  it("says it can't tell which repo with nothing to go on", () => {
    const l = requirementsOf(pipe({ steps: [act("add_labels", { ref: "{{ref}}", labels: ["a"] })] }), CONNS);
    expect(find(l, "a")!.repos).toBeNull();
  });

  it("falls back to the project's repos for a search with no repo:", () => {
    const l = requirementsOf(pipe({ triggers: [trig("label:ready")] }), CONNS, { gh: ["o/a", "o/b"] });
    expect(find(l, "ready")!.repos).toEqual(["o/a", "o/b"]);
  });

  it("merges duplicates case-insensitively, with their usedBy", () => {
    const p = pipe({ triggers: [trig("repo:o/r label:Ready")], steps: [act("add_labels", { ref: "{{ref}}", labels: ["ready"] }), act("remove_label", { ref: "{{ref}}", label: "READY" }, { id: "r", name: "Remove" })] });
    const l = requirementsOf(p, CONNS);
    expect(l.filter((n) => n.name.toLowerCase() === "ready")).toHaveLength(1);
    expect(find(l, "ready")!.usedBy).toEqual(["Issues", "Step add_labels", "Remove"]);
  });

  it("merges a declared requirement with an inferred one, and its color and description win", () => {
    const p = pipe({ triggers: [trig("repo:o/r label:ready")], requirements: [{ connector: "gh", repo: "o/r", label: "Ready", color: "0e8a16", description: "Build these" }] });
    const l = requirementsOf(p, CONNS);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ declared: true, color: "0e8a16", description: "Build these", usedBy: ["Issues", "Pipeline file"] });
  });

  it("counts disabled steps and ignores connections that aren't code hosts", () => {
    const p = pipe({ steps: [act("add_labels", { ref: "{{ref}}", labels: ["off"] }, { disabled: true }), act("add_labels", { ref: "{{ref}}", labels: ["chat"] }, { id: "z", connector: "slack" })] });
    expect(names(requirementsOf(p, CONNS, { gh: ["o/r"] }))).toEqual(["off"]);
  });
});

describe("the requirements key", () => {
  const base = { connector: "gh" };
  it("takes exactly one of label and issueType", () => {
    expect(PipelineConfig.safeParse({ id: "p", name: "P", requirements: [{ ...base }] }).success).toBe(false);
    expect(PipelineConfig.safeParse({ id: "p", name: "P", requirements: [{ ...base, label: "a", issueType: "Bug" }] }).success).toBe(false);
    expect(PipelineConfig.safeParse({ id: "p", name: "P", requirements: [{ ...base, label: "a" }] }).success).toBe(true);
    expect(PipelineConfig.safeParse({ id: "p", name: "P", requirements: [{ ...base, issueType: "Bug" }] }).success).toBe(true);
  });
  it("rejects a bad color or a long description", () => {
    for (const color of ["#0e8a16", "xyz", "0e8a1"]) expect(PipelineConfig.safeParse({ id: "p", name: "P", requirements: [{ ...base, label: "a", color }] }).success).toBe(false);
    expect(PipelineConfig.safeParse({ id: "p", name: "P", requirements: [{ ...base, label: "a", description: "x".repeat(101) }] }).success).toBe(false);
  });
});

// ───────────── the live check, with a fake gateway ─────────────

type Calls = { connector: string; tool: string; input: any }[];

function fake(labels: Record<string, string[] | Error>, types: Record<string, string[]> = {}) {
  const calls: Calls = [];
  let active = 0;
  let peak = 0;
  const created: string[] = [];
  const call = async (connector: string, tool: string, input: any) => {
    calls.push({ connector, tool, input });
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 2));
    active--;
    if (tool === "repos") return [{ repo: "o/r" }];
    if (tool === "list_labels") {
      const v = labels[`${connector}:${input.repo}`];
      if (v instanceof Error) throw v;
      return (v ?? []).map((name) => ({ name }));
    }
    if (tool === "list_issue_types") return (types[`${connector}:${input.repo}`] ?? []).map((name) => ({ name }));
    if (tool === "create_label") {
      if (input.name === "boom") throw new Error("This connection can't create labels on o/r; use the script instead.");
      created.push(input.name);
      return { created: input.name !== "dup" };
    }
    throw new Error(`unexpected ${tool}`);
  };
  return { call, calls, created, peak: () => peak };
}

describe("checkRequirements", () => {
  const p = pipe({ triggers: [trig("repo:o/r label:ready label:have")], steps: [act("set_issue_type", { ref: "{{ref}}", type: "Bug" }), act("add_labels", { ref: "{{ref}}", labels: ["{{data.kind}}"] }, { id: "u" })] });

  it("marks present and missing, and leaves out item fields", async () => {
    const f = fake({ "gh:o/r": ["Have"] });
    const r = await checkRequirements(p, { connectors: CONNS, call: f.call });
    const by = (n: string) => r.items.find((x) => x.name === n)!;
    expect(by("have").status).toBe("present");
    expect(by("ready").status).toBe("missing");
    expect(by("Bug").status).toBe("missing");
    expect(r.items.find((x) => x.name === "{{data.kind}}")).toBeUndefined();
    expect(r.canCreate).toBe(true);
  });

  it("gives unknown, never an error, when a read fails or the connection is off", async () => {
    const f = fake({ "gh:o/r": new Error("GitHub 404") });
    const r = await checkRequirements(p, { connectors: CONNS, call: f.call });
    expect(r.items.find((x) => x.name === "ready")).toMatchObject({ status: "unknown", error: "GitHub 404" });
    expect(r.canCreate).toBe(false);
    const off = await checkRequirements(p, { connectors: [{ id: "gh", type: "github", enabled: false }], call: f.call });
    expect(off.items.find((x) => x.name === "ready")).toMatchObject({ status: "unknown", error: "The connection is off" });
  });

  it("reads each repo once, at most 4 at a time", async () => {
    const many = pipe({ triggers: [trig(`${Array.from({ length: 10 }, (_, i) => `repo:o/r${i}`).join(" ")} label:ready`)] });
    const f = fake({});
    const r = await checkRequirements(many, { connectors: CONNS, call: f.call });
    expect(r.items).toHaveLength(10);
    expect(f.calls.filter((c) => c.tool === "list_labels")).toHaveLength(10);
    expect(f.peak()).toBeLessThanOrEqual(4);
  });

  it("marks a missing Azure DevOps tag as made on first use, and can't create it", async () => {
    const q = pipe({ triggers: [{ id: "t", kind: "connector", connector: "ado", query: { search: "repo:proj/r label:ready" } }] });
    const r = await checkRequirements(q, { connectors: CONNS, call: fake({ "ado:proj/r": [] }).call });
    expect(r.items[0]).toMatchObject({ status: "missing", madeOnUse: true, host: "azure-devops" });
    expect(r.canCreate).toBe(false);
  });
});

describe("setupRequirements", () => {
  it("creates only labels still missing on GitHub", async () => {
    const f = fake({ "gh:o/r": ["have"] });
    const p = pipe({ triggers: [trig("repo:o/r label:ready label:have label:dup label:boom")], steps: [act("set_issue_type", { ref: "{{ref}}", type: "Bug" }), act("add_labels", { ref: "{{ref}}", labels: ["{{data.kind}}"] }, { id: "u" })], requirements: [{ connector: "gh", repo: "o/r", label: "ready", color: "0e8a16" }] });
    const r = await setupRequirements(p, { connectors: CONNS, call: f.call });
    expect(r.results.map((x) => [x.name, x.result]).sort()).toEqual([
      ["boom", "failed"],
      ["dup", "exists"],
      ["ready", "created"],
    ]);
    expect(r.results.find((x) => x.name === "boom")!.error).toContain("use the script instead");
    expect(f.calls.find((c) => c.tool === "create_label" && c.input.name === "ready")!.input).toEqual({ repo: "o/r", name: "ready", color: "0e8a16" });
    expect(f.created).not.toContain("have");
  });

  it("makes only the labels asked for, and skips Azure DevOps", async () => {
    const f = fake({ "gh:o/r": [], "ado:proj/r": [] });
    const p = pipe({ triggers: [trig("repo:o/r label:a label:b"), { id: "t2", kind: "connector", connector: "ado", query: { search: "repo:proj/r label:c" } }] });
    const r = await setupRequirements(p, { connectors: CONNS, call: f.call }, [{ connector: "gh", repo: "O/R", name: "A" }]);
    expect(r.results).toEqual([{ connector: "gh", repo: "o/r", name: "a", result: "created" }]);
    const all = await setupRequirements(p, { connectors: CONNS, call: f.call });
    expect(all.results.map((x) => x.name).sort()).toEqual(["a", "b"]);
  });
});
