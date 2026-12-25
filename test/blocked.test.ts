import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BLOCKED_PER_POLL, BLOCKED_RECHECK_MS, Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { outputsOf as graphOutputs } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { fillPlaceholders, SAMPLES } from "../src/core/samples.js";
import { checkPipeline } from "../src/core/validate.js";
import { outputsOf as rendererOutputs } from "../src/renderer/pages/pipeline/types.js";
import { defineConnector, type IntakeItem } from "../src/sdk/index.js";

/** Mark blocked: an item ends blocked, and its trigger runs it again once its blockers are closed. */

let st: { found: IntakeItem[]; open: Record<string, string[]>; lookups: string[]; failLookup: boolean; script: string[][]; links: string[]; hideLog: string[] };
beforeEach(() => {
  st = { found: [], open: {}, lookups: [], failLookup: false, script: [], links: [], hideLog: [] };
});

const mk = (type: string, blockable: boolean) =>
  defineConnector({
    kind: "connector",
    type,
    title: type,
    wholeResults: true,
    blockable,
    replyable: true,
    hideable: true,
    intakeQuery: (z) => z.object({ search: z.string().optional() }),
    create: () => ({
      tools: () => [
        { name: "link_issues", access: "write", description: "Links", input: (z) => z.object({ ref: z.string(), relation: z.string(), to: z.any() }) },
        { name: "unlink_issues", access: "write", description: "Unlinks", input: (z) => z.object({ ref: z.string(), relation: z.string(), to: z.any() }) },
        { name: "delete_comment", access: "write", description: "d", input: (z) => z.object({ ref: z.string() }) },
      ],
      call: async (tool, input: any) => {
        if (tool === "link_issues") {
          st.links.push(`link ${input.ref} ${input.relation} ${[].concat(input.to).join(",")}`);
          st.open[input.ref] = [...(st.open[input.ref] ?? []), ...[].concat(input.to)];
          return { added: input.to, undo: { tool: "unlink_issues", input: { ref: input.ref, relation: input.relation, to: input.to } } };
        }
        if (tool === "unlink_issues") st.links.push(`unlink ${input.ref}`);
        return {};
      },
      reply: async (origin, text) => ({ ref: `${origin.ref}#comment-1`, url: text }),
      hide: async (link) => (st.hideLog.push(link.ref), true),
      ...(blockable
        ? {
            blockers: async (ref: string) => {
              st.lookups.push(ref);
              if (st.failLookup) throw new Error("links are down");
              const by = (st.script.shift() ?? st.open[ref] ?? []).map((r) => ({ ref: r, title: null, state: "open" as const }));
              return { blocked: by.length > 0, by };
            },
          }
        : {}),
      intake: { poll: async () => ({ items: st.found, cursor: null, complete: true }) },
    }),
  });

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

const MARK = { steps: [{ id: "mark", name: "Mark", kind: "action", function: "mark-blocked" }] as never, edges: [{ from: "in", to: "mark" }] };

function setup(pipeline: Partial<PipelineConfig> & Pick<PipelineConfig, "steps" | "edges">, trigger: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-blocked-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: new Date(2026, 5, 1, 9, 0, 0).getTime() };
  const reg = new Registry();
  reg.register(mk("fake-gh", true));
  reg.register(mk("fake-plain", false));
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "gh", name: "GitHub", type: "fake-gh", config: {}, enabled: true });
  s.putConfig("connector", { id: "plain", name: "Plain", type: "fake-plain", config: {}, enabled: true });
  s.putConfig("pipeline", { id: "p", name: "Test", running: true, retries: [], triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: "x" }, intervalSec: 60, ...trigger }], ...pipeline } as never);
  const check = async (ms = 61_000) => {
    clock.now += ms;
    for (let i = 0; i < 4; i++) {
      e.tick();
      await e.idle();
    }
  };
  const later = () => check(BLOCKED_RECHECK_MS + 1000);
  const items = () => s.listWork({ limit: 100 }).sort((a, b) => a.id - b.id);
  return { e, s, check, later, items, clock };
}

const issue = (n: number): IntakeItem => ({ ref: `o/r#${n}`, title: `Issue ${n}`, body: `Body ${n}`, data: { number: n } });
const marker = (t: ReturnType<typeof setup>, n: number) => t.s.seen("p", "gh", `o/r#${n}`)?.blocked_by ?? null;

describe("the Mark blocked step", () => {
  it("with an open blocker: ends done on blocked, sets the marker and notes it", async () => {
    const t = setup(MARK);
    st.open["o/r#1"] = ["o/r#9"];
    st.found = [issue(1)];
    await t.check();
    const [w] = t.items();
    expect(w!.stage).toBe("done");
    expect(JSON.parse(marker(t, 1)!)).toEqual(["o/r#9"]);
    expect(t.s.timeline(w!.id).some((x) => x.text.includes("Blocked by o/r#9"))).toBe(true);
  });

  it("with no open blocker: no marker", async () => {
    const t = setup(MARK);
    st.found = [issue(1)];
    await t.check();
    expect(t.items()[0]!.stage).toBe("done");
    expect(marker(t, 1)).toBeNull();
  });

  it("with `on`: links first, and cancel while running isn't needed to keep the link logged", async () => {
    const t = setup({ steps: [{ id: "mark", name: "Mark", kind: "action", function: "mark-blocked", input: { on: ["o/r#8"] } }] as never, edges: [{ from: "in", to: "mark" }] });
    st.found = [issue(1)];
    await t.check();
    expect(st.links).toEqual(["link o/r#1 blocked_by o/r#8"]);
    expect(JSON.parse(marker(t, 1)!)).toEqual(["o/r#8"]);
  });

  it("on an item from a connection that isn't blockable it takes the error output", async () => {
    const t = setup(MARK, { connector: "plain" });
    st.found = [issue(1)];
    await t.check();
    const w = t.items()[0]!;
    expect(w.stage).not.toBe("running");
    expect(t.s.timeline(w.id).some((x) => x.text.includes("Mark blocked works only on items a GitHub or Azure DevOps trigger took"))).toBe(true);
  });
});

describe("rechecking and rerunning", () => {
  it("still blocked: no new item, one lookup per interval; closed: a new item with notes both ways, marker cleared", async () => {
    const t = setup(MARK);
    st.open["o/r#1"] = ["o/r#9"];
    st.found = [issue(1)];
    await t.check();
    st.lookups = [];
    await t.check();
    expect(st.lookups).toEqual([]);
    await t.later();
    expect(st.lookups).toEqual(["o/r#1"]);
    expect(t.items()).toHaveLength(1);
    // Closed.
    st.open["o/r#1"] = [];
    await t.later();
    // The cleared marker reruns it on the same check; the new run finds no blocker.
    const [a, b] = t.items();
    expect(t.items()).toHaveLength(2);
    expect(t.s.timeline(a!.id).some((x) => x.text.includes(`run again as #${b!.id}`))).toBe(true);
    expect(t.s.timeline(b!.id).some((x) => x.text.includes(`Run again from #${a!.id}`))).toBe(true);
    expect(t.s.seen("p", "gh", "o/r#1")).toMatchObject({ work_id: b!.id, blocked_by: null });
    await t.later();
    expect(t.items()).toHaveLength(2);
  });

  it("blocked again by the new run: marked again, one rerun per clear, no loop", async () => {
    const t = setup(MARK);
    st.open["o/r#1"] = ["o/r#9"];
    st.found = [issue(1)];
    await t.check();
    // The recheck finds it clear; the rerun's own step then finds a new blocker.
    st.script = [[], ["o/r#10"]];
    await t.later();
    expect(t.items()).toHaveLength(2);
    expect(JSON.parse(marker(t, 1)!)).toEqual(["o/r#10"]);
    st.open["o/r#1"] = ["o/r#10"];
    await t.later();
    expect(t.items()).toHaveLength(2);
  });

  it("a lookup that throws counts as still blocked", async () => {
    const t = setup(MARK);
    st.open["o/r#1"] = ["o/r#9"];
    st.found = [issue(1)];
    await t.check();
    st.failLookup = true;
    await t.later();
    expect(t.items()).toHaveLength(1);
    expect(JSON.parse(marker(t, 1)!)).toEqual(["o/r#9"]);
  });

  it("does at most BLOCKED_PER_POLL lookups per poll", async () => {
    const t = setup(MARK);
    const n = BLOCKED_PER_POLL + 5;
    st.found = Array.from({ length: n }, (_, i) => issue(i + 1));
    for (let i = 1; i <= n; i++) st.open[`o/r#${i}`] = ["o/r#999"];
    await t.check();
    await t.check();
    st.lookups = [];
    await t.later();
    expect(st.lookups.length).toBeLessThanOrEqual(BLOCKED_PER_POLL);
    expect(st.lookups.length).toBeGreaterThan(0);
  });

  it("an item that left the search while blocked and comes back doesn't rerun", async () => {
    const t = setup(MARK, { whenBack: "new" });
    st.open["o/r#1"] = ["o/r#9"];
    st.found = [issue(1)];
    await t.check();
    st.found = [];
    await t.check();
    await t.check();
    st.found = [issue(1)];
    await t.check();
    expect(t.items()).toHaveLength(1);
  });

  it("a cancelled item never reruns, and Cancel clears the marker", async () => {
    const t = setup(MARK);
    st.open["o/r#1"] = ["o/r#9"];
    st.found = [issue(1)];
    await t.check();
    t.s.clearBlocked(t.items()[0]!.id);
    expect(marker(t, 1)).toBeNull();
    st.open["o/r#1"] = [];
    await t.later();
    expect(t.items()).toHaveLength(1);
  });
});

describe("elsewhere", () => {
  it("markSeen keeps the marker for the same work id and drops it for a new one", () => {
    const t = setup(MARK);
    t.s.markSeen("p", "gh", "o/r#1", null, 5, "in");
    expect(t.s.markBlocked("p", "gh", "o/r#1", 5, ["o/r#9"], 1)).toBe(true);
    t.s.markSeen("p", "gh", "o/r#1", "v2", 5);
    expect(t.s.seen("p", "gh", "o/r#1")?.blocked_by).toBe('["o/r#9"]');
    expect(t.s.markBlocked("p", "gh", "o/r#1", 6, ["x"], 1)).toBe(false);
    t.s.markSeen("p", "gh", "o/r#1", "v3", 6, "in");
    expect(t.s.seen("p", "gh", "o/r#1")?.blocked_by).toBeNull();
  });

  it("mark-blocked has blocked and not blocked outputs, in both copies of outputsOf", () => {
    const step = { id: "m", name: "M", kind: "action", function: "mark-blocked", rules: [], outputs: [], save: {} } as never;
    expect(graphOutputs(step)).toEqual(expect.arrayContaining(["blocked", "not blocked"]));
    expect(graphOutputs(step)).not.toContain("done");
    expect(rendererOutputs(step as never)).toEqual(expect.arrayContaining(["blocked", "not blocked"]));
    expect(rendererOutputs(step as never)).not.toContain("done");
  });

  it("validation warns when no trigger is on a blockable connection", () => {
    const mkp = (trigger: object) => PipelineConfig.parse({ id: "p", name: "P", triggers: [{ id: "in", ...trigger }], steps: [{ id: "m", name: "M", kind: "action", function: "mark-blocked" }], edges: [{ from: "in", to: "m" }] });
    const p = mkp({ kind: "schedule", everySec: 60 });
    const ctx = { connectors: new Map(), functions: new Map() } as never;
    expect(checkPipeline(p, ctx).some((i) => i.level === "warning" && i.message.includes("marks an item as blocked"))).toBe(true);
    const ok = { connectors: new Map([["gh", { type: "github", replyable: true, trigger: true, blockable: true }]]), functions: new Map() } as never;
    const q = mkp({ kind: "connector", connector: "gh", query: {} });
    expect(checkPipeline(q, ok).some((i) => i.message.includes("marks an item as blocked"))).toBe(false);
  });
});

describe("the SDLC 2 sample", () => {
  const sample = () => {
    const p = SAMPLES.find((x) => x.id === "sdlc-spec")!.doc.pipelines[0]!;
    return fillPlaceholders(p, { github: "gh", repo: "o/r", label: "needs-triage", assignee: "@me" }) as PipelineConfig;
  };

  it("waits for an issue's blockers before it does anything, and takes it again once they close though it never left the search", async () => {
    // GitHub's search can go on returning a blocked issue for -is:blocked, so the sample can't rely on it leaving.
    const { triggers, steps, edges, subpipelines } = sample();
    expect(JSON.stringify(triggers)).not.toContain("is:blocked");
    const t = setup({ triggers, steps, edges, subpipelines });
    st.open["o/r#1"] = ["o/r#9"];
    st.found = [issue(1)];
    await t.later();
    await t.later();
    expect(t.items()).toHaveLength(1);
    expect(t.items()[0]!.stage).toBe("done");
    expect(Object.keys(t.e.runs.visits(t.items()[0]!))).toEqual(["check-blockers"]);
    st.open = {};
    await t.later();
    expect(t.items()).toHaveLength(2);
    expect(Object.keys(t.e.runs.visits(t.items()[1]!))).toContain("lock");
  });

  it("marks the issue blocked when the AI finds blockers, and writes the spec if they have closed", () => {
    const { steps, edges } = sample();
    expect(steps.find((s) => s.id === "link")).toMatchObject({ function: "mark-blocked", input: { on: "{{blockers}}" } });
    expect(edges.filter((e) => e.from === "link").map((e) => [e.output, e.to])).toEqual(expect.arrayContaining([["blocked", "say-blocked"], ["not blocked", "spec"]]));
  });
});
