import { describe, expect, it } from "vitest";
import { z } from "zod";
import { planSearch, prStatus, wiqlFor } from "../../src/azure-devops/search.js";
import { conditionsFor } from "../../src/shared/github-search.js";
import { CODE_HOST_ITEM_DATA, CODE_HOST_TOOLS } from "../../src/codehost/tools.js";
import github from "../../src/connectors/github.js";
import ado from "../../src/connectors/azure-devops.js";
import type { ConnectorImpl } from "../../src/sdk/index.js";

const NOW = new Date("2026-03-10T12:00:00Z");
const where = (q: string) => wiqlFor(planSearch(q, NOW), "Game", ["Done", "Closed"]);

describe("Azure DevOps search: GitHub's search language as WIQL", () => {
  it("writes open work items with tags, people, types and paths", () => {
    const q = where('label:bug,crash -label:wontfix author:@me assignee:dev@example.com wit:Bug,"User Story" area:"Game\\Core" iteration:"Game\\Sprint 3"');
    expect(q).toMatch(/^SELECT \[System\.Id\] FROM WorkItems WHERE \[System\.TeamProject\] = 'Game' AND /);
    expect(q).toContain("([System.Tags] CONTAINS 'bug' OR [System.Tags] CONTAINS 'crash')");
    expect(q).toContain("[System.Tags] NOT CONTAINS 'wontfix'");
    expect(q).toContain("[System.CreatedBy] = @Me");
    expect(q).toContain("[System.AssignedTo] = 'dev@example.com'");
    expect(q).toContain("[System.WorkItemType] IN ('Bug', 'User Story')");
    expect(q).toContain("[System.AreaPath] UNDER 'Game\\Core'");
    expect(q).toContain("[System.IterationPath] UNDER 'Game\\Sprint 3'");
    expect(q).not.toContain("Test Case"); // a chosen type replaces the default exclusions
    expect(q).toContain("[System.State] NOT IN ('Done', 'Closed')");
    expect(q).toMatch(/ORDER BY \[System\.CreatedDate\] ASC$/);
  });

  it("writes dates, counts, words, closed and every state", () => {
    expect(where("created:>=@today-7d comments:>5 crash")).toContain("[System.CreatedDate] >= '2026-03-03' AND [System.CommentCount] > 5 AND ([System.Title] CONTAINS 'crash' OR [System.Description] CONTAINS WORDS 'crash')");
    expect(where("updated:2026-01-01..2026-02-01 in:title crash")).toContain("[System.ChangedDate] >= '2026-01-01' AND [System.ChangedDate] <= '2026-02-01' AND ([System.Title] CONTAINS 'crash')");
    expect(where("is:closed")).toContain("[System.State] IN ('Done', 'Closed')");
    expect(where("state:any")).not.toContain("[System.State]");
    expect(where("no:label no:assignee")).toContain("[System.AssignedTo] = ''");
    expect(where("no:label")).not.toContain("[System.Tags]"); // tags compare only with CONTAINS: filtered after the query
    const plan = planSearch("no:label", NOW);
    expect([plan.wiMatches({ tags: [] }), plan.wiMatches({ tags: ["x"] })]).toEqual([true, false]);
    expect(where("label:\"it's\"")).toContain("CONTAINS 'it''s'");
    expect(where("label:bug")).toContain("[System.WorkItemType] NOT IN ('Test Case'");
  });

  it("filters pull requests the way GitHub's search would", () => {
    const pr = { title: "Fix crash", body: "", draft: false, author: "dev@example.com", branch: "fix", base: "main", labels: ["bug"], reviewers: [{ login: "rev", vote: 0 }], reviewDecision: "REVIEW_REQUIRED", created_at: "2026-03-09T00:00:00Z", closed_at: null, state: "OPEN" as const };
    const ok = (q: string) => planSearch(q, NOW).prMatches(pr, "dev@example.com");
    expect(ok("is:pr label:bug author:@me draft:false head:fix base:main review:required review-requested:rev created:>=@today-3d crash")).toBe(true);
    expect(ok("is:pr -label:bug")).toBe(false);
    expect(ok("is:pr draft:true")).toBe(false);
    expect(ok("is:pr review:approved")).toBe(false);
    expect(prStatus("open")).toBe("active");
    expect(prStatus("merged")).toBe("completed");
    expect(prStatus("unmerged")).toBe("abandoned");
    expect(prStatus("closed")).toBe("all");
  });

  it("names what Azure DevOps can't search instead of dropping it", () => {
    expect(() => planSearch("is:issue mentions:me")).toThrow(/can't search by "mentions"/);
    expect(() => planSearch("is:issue org:contoso")).toThrow(/look in repos/);
    expect(() => planSearch("is:issue (label:a OR label:b)")).toThrow(/AND, OR and brackets/);
    expect(() => planSearch("is:pr wit:Bug")).toThrow(/about work items/);
    expect(() => planSearch("is:issue draft:true")).toThrow(/add is:pr/);
    expect(() => planSearch("is:issue in:comments crash")).toThrow(/can't search comments/);
  });

  it("offers Azure DevOps' own conditions in its designer, and only the ones it can do", () => {
    const ids = conditionsFor("azure-devops").map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["label", "author", "assignee", "wit", "area", "iteration", "draft", "review", "created"]));
    expect(ids).not.toContain("mentions");
    expect(conditionsFor("github").map((c) => c.id)).not.toContain("wit");
    // Everything the designer offers for Azure DevOps translates.
    for (const c of conditionsFor("azure-devops")) {
      const value = c.fixed ? "" : c.input === "date" ? ">=2026-01-01" : c.input === "number" ? ">1" : c.input === "choice" ? Object.keys(c.choices ?? { x: 1 })[0] : "x";
      const q = `${c.pr ? "is:pr" : "is:issue"} ${c.q}:${c.fixed ?? value}${c.id === "in" ? " word" : ""}`;
      expect(() => planSearch(q), q).not.toThrow();
    }
  });
});

describe("the code-host contract", () => {
  const make = async (m: typeof github | typeof ado, config: Record<string, unknown>) =>
    (await m.create({ id: m.type, name: m.title, config: m.forPipeline!((m.configSchema!(z as never) as z.ZodType).parse(config), { repos: [], project: "P" }), secret: async () => undefined, log: () => {}, z: z as never })) as ConnectorImpl;

  it("GitHub and Azure DevOps share the core tools, inputs, project settings and item data", async () => {
    const hosts = [await make(github, {}), await make(ado, { organization: "org" })];
    const shapes = await Promise.all(
      hosts.map(async (h) =>
        (await h.tools()).map((t) => {
          const s = t.input?.(z as never) as z.ZodType | undefined;
          return { name: t.name, access: t.access, input: s ? Object.keys((s as any).shape ?? (s as any).def?.in?.shape ?? (s as any)._def?.schema?.shape ?? {}).sort() : [], creates: !!t.creates, undo: t.undo?.tool ?? null };
        }),
      ),
    );
    expect(shapes[0]!.map((t) => t.name)).toEqual([...CODE_HOST_TOOLS, "list_releases", "get_release"]);
    expect(shapes[1]).toEqual(shapes[0]!.slice(0, CODE_HOST_TOOLS.length));
    for (const m of [github, ado]) {
      expect(m.codeHost).toBeTruthy();
      expect(Object.keys(m.itemData!)).toEqual(expect.arrayContaining([...CODE_HOST_ITEM_DATA]));
      expect(JSON.stringify(m.pipelineSchema!(z as never))).toBe(JSON.stringify(github.pipelineSchema!(z as never)));
      const q = m.intakeQuery!(z as never) as z.ZodObject;
      expect(Object.keys(q.shape)).toContain("search");
    }
  });
});

describe("the same calls on both hosts", () => {
  it("give results with the same fields (Azure DevOps may add its own)", async () => {
    const { FakeGitHub } = await import("../github/fakes.js");
    const { setGitHubFactoryForTests } = await import("../../src/github/client.js");
    const { setAzureDevOpsFetchForTests } = await import("../../src/azure-devops/client.js");
    const { FakeAzureDevOps } = await import("./fake.js");
    const gh = new FakeGitHub("bot");
    setGitHubFactoryForTests(() => gh.asGitHub());
    const az = new FakeAzureDevOps();
    setAzureDevOpsFetchForTests(az.fetch);
    try {
      const host = async (m: typeof github | typeof ado, config: Record<string, unknown>, repo: string, secrets: Record<string, string> = {}) =>
        (await m.create({
          id: m.type,
          name: m.title,
          config: m.forPipeline!((m.configSchema!(z as never) as z.ZodType).parse(config), { repos: [{ repo, access: "merge" }], project: "P" }),
          secret: async (n) => secrets[n],
          log: () => {},
          z: z as never,
        })) as ConnectorImpl;
      const g = await host(github, {}, "o/app");
      const a = await host(ado, { organization: "org" }, "Game/App", { token: "pat" });
      gh.addIssue("o/app", 1);
      gh.addPR({ repo: "o/app", number: 2 });
      az.addItem(1);
      az.addPR(2, { head: "a".repeat(40) });

      // The same pipeline steps, only the refs differ: each host's own forms.
      const calls: [string, Record<string, unknown>, Record<string, unknown>][] = [
        ["get_issue", { ref: "o/app#1" }, { ref: "Game#1" }],
        ["get_pr", { ref: "o/app#2" }, { ref: "Game/App!2" }],
        ["list_prs", {}, {}],
        ["list_issues", {}, {}],
        ["comment", { ref: "o/app#1", body: "hi" }, { ref: "Game#1", body: "hi" }],
        ["create_issue", { title: "T", body: "B" }, { title: "T", body: "B" }],
        ["create_pr", { head: "x", title: "T", body: "B" }, { head: "x", title: "T", body: "B" }],
        ["merge_pr", { ref: "o/app#2" }, { ref: "Game/App!2" }],
        ["repos", {}, {}],
        ["repo_info", {}, {}],
        ["viewer", {}, {}],
      ];
      const keys = (v: unknown): string[] => Object.keys((Array.isArray(v) ? v[0] : v) ?? {}).sort();
      for (const [tool, gin, ain] of calls) {
        const gk = keys(await g.call(tool, gin));
        const ak = keys(await a.call(tool, ain));
        expect(gk.length, tool).toBeGreaterThan(0);
        expect(gk.filter((k) => !ak.includes(k)), `${tool}: fields GitHub has and Azure DevOps lacks`).toEqual([]);
      }
    } finally {
      setGitHubFactoryForTests(null);
      setAzureDevOpsFetchForTests(null);
    }
  });
});
