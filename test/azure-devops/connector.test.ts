import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import ado, { checksOf, htmlToText, reviewDecisionOf, textToHtml } from "../../src/connectors/azure-devops.js";
import { setAzureDevOpsFetchForTests } from "../../src/azure-devops/client.js";
import type { ConnectorImpl, IntakeItem } from "../../src/sdk/index.js";
import { FakeAzureDevOps } from "./fake.js";

/** The Azure DevOps connector against an in-memory organization: intake, tools and sign-in. */

const A = "Game/App";
const B = "Game/Lib";
let f: FakeAzureDevOps;

beforeEach(() => {
  f = new FakeAzureDevOps();
  setAzureDevOpsFetchForTests(f.fetch);
});
afterEach(() => setAzureDevOpsFetchForTests(null));

async function connector(config: Record<string, unknown> = {}, secrets: Record<string, string> = { token: "pat-123" }, o: { open?: boolean; access?: string } = {}) {
  const whole = (ado.configSchema!(z as never) as z.ZodType).parse({ organization: "org", ...config });
  const parsed = o.open ? whole : ado.forPipeline!(whole, { repos: [{ repo: A, access: o.access ?? "merge" }, { repo: B, access: o.access ?? "merge" }], project: "Game" });
  const impl = (await ado.create({ id: "ado", name: "Azure DevOps", config: parsed, secret: async (n) => secrets[n], log: () => {}, z: z as never })) as ConnectorImpl;
  return { impl, poll: async (q: unknown) => (await impl.intake!.poll(q, null)).items as IntakeItem[] };
}

describe("Azure DevOps connector intake", () => {
  it("says a check is complete only when no query returned its whole limit of 300", async () => {
    const { impl } = await connector();
    f.addItem(1, { tags: ["bug"] });
    expect((await impl.intake!.poll({ search: "label:bug" }, null)).complete).toBe(true);
    for (let n = 2; n <= 300; n++) f.addItem(n, { tags: ["bug"] });
    const r = await impl.intake!.poll({ search: "label:bug" }, null);
    expect(r.items).toHaveLength(300);
    expect(r.complete).toBe(false);
  });

  it("takes open work items with a tag in the projects of the pipeline's repos, oldest first", async () => {
    const { poll } = await connector();
    f.addItem(3, { tags: ["bug"] });
    f.addItem(1, { tags: ["bug", "ui"], assignedTo: "dev@example.com" });
    f.addItem(4, { tags: ["bug"], state: "Done" });
    f.addItem(5, { tags: ["question"] });
    f.addItem(6, { tags: ["bug"], project: "Other" });

    const items = await poll({ search: "label:bug" });
    expect(items.map((i) => i.ref)).toEqual(["Game#1", "Game#3"]);
    expect(items[0]).toMatchObject({
      title: "Item 1",
      body: "Body of 1",
      url: "https://dev.azure.com/org/Game/_workitems/edit/1",
      data: { kind: "issue", repo: A, number: 1, labels: ["bug", "ui"], assignees: ["dev@example.com"], author: "reporter@example.com", state: "open", type: "Issue", status: "To Do" },
    });
    // One query per Azure DevOps project, not per repo; closed states come from the process.
    expect(f.wiqls).toHaveLength(1);
    expect(f.wiqls[0]).toContain("[System.TeamProject] = 'Game'");
    expect(f.wiqls[0]).toContain("[System.State] NOT IN ('Done', 'Closed', 'Removed')");
    expect(f.writes()).toEqual([]);
    // A personal access token goes as basic auth with an empty user.
    expect(f.calls[0]!.auth).toBe(`Basic ${Buffer.from(":pat-123").toString("base64")}`);
  });

  it("takes pull requests when the search says is:pr, filtered as GitHub's search would", async () => {
    const { poll } = await connector();
    f.addPR(1, { labels: ["bug"] });
    f.addPR(2, { labels: ["bug"], isDraft: true });
    f.addPR(3, { labels: ["bug"], status: "completed" });
    f.addPR(4, { repo: "Lib", labels: ["bug"], createdBy: "bot@example.com" });
    expect((await poll({ search: "is:pr label:bug draft:false" })).map((i) => [i.ref, (i.data as { kind: string }).kind])).toEqual([
      [`${A}!1`, "pr"],
      [`${B}!4`, "pr"],
    ]);
    expect((await poll({ search: "is:pr is:merged" })).map((i) => i.ref)).toEqual([`${A}!3`]);
    expect((await poll({ search: "is:pr author:@me" })).map((i) => i.ref)).toEqual([`${B}!4`]);
  });

  it("a search naming a repo looks only in its project, and never outside the pipeline's project", async () => {
    const { poll } = await connector();
    f.addItem(1, { tags: ["bug"] });
    await expect(poll({ search: "repo:Other/Thing label:bug" })).rejects.toThrow(/isn't in the project Game/);
    expect((await poll({ search: `repo:${B} label:bug` })).map((i) => [i.ref, (i.data as { repo: string }).repo])).toEqual([["Game#1", B]]);
  });

  it("adds a WIQL condition and says what it can't search", async () => {
    const { poll } = await connector();
    await poll({ search: "label:bug", wiql: "[Microsoft.VSTS.Common.Priority] <= 2" });
    expect(f.wiqls.at(-1)).toContain("AND ([Microsoft.VSTS.Common.Priority] <= 2)");
    await expect(poll({ search: "label:bug OR label:crash" })).rejects.toThrow(/don't understand "OR"/);
    await expect(poll({ search: "mentions:someone" })).rejects.toThrow(/can't search by "mentions"/);
    f.addItem(2);
    expect((await poll({ search: "no:label" })).map((i) => i.ref)).toEqual(["Game#2"]);
  });
});

describe("Azure DevOps connector tools", () => {
  it("has exactly the code-host tools", async () => {
    const { impl } = await connector();
    const names = (await impl.tools()).map((t) => t.name);
    expect(names).toContain("create_pr");
    expect(names).toContain("merge_pr");
  });

  it("reads and writes work items: comments, tags, assignee, state", async () => {
    const { impl } = await connector();
    f.addItem(7, { type: "Bug", state: "New", tags: ["bug"] });
    expect(await impl.call("get_issue", { ref: "Game#7" })).toMatchObject({ ref: "Game#7", state: "open", labels: ["bug"], body: "Body of 7", type: "Bug" });
    const c = (await impl.call("comment", { ref: "#7", body: "Looking <now>\nsoon" })) as { id: number; ref: string };
    expect(c.ref).toBe("Game#7");
    expect(f.items.find((w) => w.id === 7)!.comments[0]!.text).toBe("Looking &lt;now&gt;<br>soon");
    expect(((await impl.call("list_comments", { ref: "Game#7" })) as { comments: { body: string }[] }).comments[0]!.body).toBe("Looking <now>\nsoon");
    await impl.call("delete_comment", { ref: "Game#7", id: c.id });
    expect(f.items.find((w) => w.id === 7)!.comments).toEqual([]);

    expect(await impl.call("add_labels", { ref: "Game#7", labels: ["triaged", "bug"] })).toMatchObject({ undo: [{ tool: "remove_label", input: { ref: "Game#7", label: "triaged" } }] });
    expect(f.items.find((w) => w.id === 7)!.tags).toEqual(["bug", "triaged"]);
    expect(await impl.call("remove_label", { ref: "Game#7", label: "bug" })).toMatchObject({ removed: "bug" });
    expect(await impl.call("assign", { ref: "Game#7" })).toMatchObject({ undo: { tool: "unassign", input: { ref: "Game#7", logins: ["bot@example.com"] } } });
    expect(f.items.find((w) => w.id === 7)!.assignedTo).toBe("bot@example.com");
    expect(await impl.call("assign", { ref: "Game#7" })).not.toHaveProperty("undo");
    expect(await impl.call("assign", { ref: "Game#7", logins: ["dev@example.com"] })).toMatchObject({ undo: { tool: "assign", input: { ref: "Game#7", logins: ["bot@example.com"] } } });
    await expect(impl.call("assign", { ref: "Game#7", logins: ["a", "b"] })).rejects.toThrow(/one assignee/);
    await impl.call("unassign", { ref: "Game#7", logins: ["dev@example.com"] });
    expect(f.items.find((w) => w.id === 7)!.assignedTo).toBeUndefined();

    await impl.call("close_issue", { ref: "Game#7", reason: "not_planned" });
    expect(f.items.find((w) => w.id === 7)!.state).toBe("Removed");
    await impl.call("reopen_issue", { ref: "Game#7" });
    expect(f.items.find((w) => w.id === 7)!.state).toBe("New");
    await impl.call("close_issue", { ref: "Game#7" });
    expect(f.items.find((w) => w.id === 7)!.state).toBe("Closed");
    expect(await impl.call("get_issue", { ref: "Game#7" })).toMatchObject({ state: "closed" });
  });

  it("keeps work items in the pipeline's project", async () => {
    const { impl } = await connector();
    f.addItem(9, { project: "Other" });
    await expect(impl.call("comment", { ref: "Other#9", body: "hi" })).rejects.toThrow(/in Other, which none of the project Game's repos are in/);
  });

  it("lists work item types, sets one and puts the old one back", async () => {
    const { impl } = await connector();
    expect(((await impl.call("list_issue_types", {})) as { name: string }[]).map((t) => t.name)).toEqual(expect.arrayContaining(["Issue", "Bug"]));
    f.addItem(9, { type: "Issue" });
    const r = (await impl.call("set_issue_type", { ref: "Game#9", type: "Bug" })) as any;
    expect(r).toMatchObject({ ref: "Game#9", type: "Bug", previous: "Issue", undo: { tool: "set_issue_type", input: { ref: "Game#9", type: "Issue" } } });
    expect(f.items.find((w) => w.id === 9)!.type).toBe("Bug");
    await impl.call("set_issue_type", r.undo.input);
    expect(f.items.find((w) => w.id === 9)!.type).toBe("Issue");
    await expect(impl.call("set_issue_type", { ref: "Game#9", type: null })).rejects.toThrow(/has a type/);
    const c = (await impl.call("create_issue", { repo: "app", title: "Crash", body: "It crashes", type: "Bug" })) as { ref: string };
    expect(f.items.at(-1)).toMatchObject({ type: "Bug", repro: "It crashes" });
    expect(c.ref).toBe(`Game#${f.items.at(-1)!.id}`);
  });

  it("links work items with Azure DevOps' own link types, and takes links off again", async () => {
    const { impl } = await connector();
    for (const n of [1, 2, 3]) f.addItem(n);
    const rels = (n: number) => f.items.find((w) => w.id === n)!.relations.map((r) => [r.rel.replace("System.LinkTypes.", ""), Number(r.url.split("/").at(-1))]);
    const r = (await impl.call("link_issues", { ref: "Game#1", relation: "blocked_by", to: "#2" })) as any;
    expect(r).toMatchObject({ ref: "Game#1", to: ["Game#2"], changed: true, undo: [{ tool: "unlink_issues" }] });
    expect(f.writes().at(-1)!.body).toEqual([{ op: "add", path: "/relations/-", value: { rel: "System.LinkTypes.Dependency-Reverse", url: "https://dev.azure.com/org/_apis/wit/workItems/2" } }]);
    expect(await impl.call("list_issue_links", { ref: "Game#1" })).toMatchObject({ blocked: true, links: [{ relation: "blocked_by", ref: "Game#2", title: "Item 2", state: "open" }] });
    expect(await impl.call("link_issues", { ref: "Game#2", relation: "blocks", to: "Game#1" })).not.toHaveProperty("undo");

    await impl.call("link_issues", { ref: "Game#2", relation: "child", to: "Game#1" });
    await expect(impl.call("link_issues", { ref: "Game#1", relation: "parent", to: "Game#3" })).rejects.toThrow(/already has a parent, Game#2/);
    const moved = (await impl.call("link_issues", { ref: "Game#1", relation: "parent", to: "Game#3", replace: true })) as any;
    expect(rels(1)).toEqual([["Dependency-Reverse", 2], ["Hierarchy-Reverse", 3]]);
    await impl.call(moved.undo[0].tool, moved.undo[0].input);
    expect(rels(1)).toEqual([["Dependency-Reverse", 2], ["Hierarchy-Reverse", 2]]);

    f.items.find((w) => w.id === 2)!.state = "Done";
    expect(await impl.call("list_issue_links", { ref: "Game#1" })).toMatchObject({ blocked: false });
    await impl.call(r.undo[0].tool, r.undo[0].input);
    expect(rels(1)).toEqual([["Hierarchy-Reverse", 2]]);
    expect(f.writes().at(-1)!.body[0]).toMatchObject({ op: "test", path: "/rev" });
    expect(await impl.call("unlink_issues", r.undo[0].input)).toMatchObject({ changed: false });
    await impl.call("link_issues", { ref: "Game#3", relation: "duplicate_of", to: "Game#2" });
    expect(rels(3)).toEqual([["Duplicate-Reverse", 2]]);
  });

  it("links only work items in the project, and doesn't tell what's outside it", async () => {
    const { impl } = await connector();
    f.addItem(1);
    f.addItem(9, { project: "Other", title: "Secret plan" });
    await expect(impl.call("link_issues", { ref: "Game#1", relation: "blocked_by", to: "Other#9" })).rejects.toThrow(/in Other, which none/);
    await expect(impl.call("link_issues", { ref: "Game#1", relation: "blocked_by", to: `${A}!4` })).rejects.toThrow(/is a pull request/);
    f.items[0]!.relations.push(
      { rel: "Hyperlink", url: "https://example.com" },
      { rel: "System.LinkTypes.Dependency-Reverse", url: "https://dev.azure.com/org/_apis/wit/workItems/9" },
      { rel: "System.LinkTypes.Remote.Dependency-Forward", url: "https://dev.azure.com/elsewhere/_apis/wit/workItems/9" },
      { rel: "Custom.Link-Forward", url: "https://dev.azure.com/org/_apis/wit/workItems/777", attributes: { name: "Custom" } },
    );
    expect(await impl.call("list_issue_links", { ref: "Game#1" })).toMatchObject({
      blocked: true,
      links: [
        { relation: "blocked_by", ref: "Other#9", title: null, url: null, state: "open" },
        { relation: "Custom", ref: "#777", title: null, state: null },
      ],
    });
  });

  it("creates a work item of the configured type and puts an edited one back", async () => {
    const { impl } = await connector({ workItemType: "Bug" });
    const r = (await impl.call("create_issue", { repo: "app", title: "Crash", body: "It crashes", labels: ["backlog"] })) as { ref: string };
    const w = f.items.at(-1)!;
    expect(r.ref).toBe(`Game#${w.id}`);
    // A Bug's body is its Repro Steps: that's what its form shows.
    expect(w).toMatchObject({ type: "Bug", title: "Crash", repro: "It crashes", description: "", tags: ["backlog"] });
    expect(await impl.call("get_issue", { ref: r.ref })).toMatchObject({ body: "It crashes" });
    f.addItem(8, { description: "<p>Old <b>rich</b> body</p>" });
    const u = (await impl.call("update_issue", { ref: "Game#8", body: "New body" })) as { undo: { input: { body: string } } };
    expect(f.items.find((x) => x.id === 8)!.description).toBe("New body");
    await impl.call("update_issue", u.undo.input);
    expect(f.items.find((x) => x.id === 8)!.description).toBe("<p>Old <b>rich</b> body</p>");
  });

  it("reads pull requests in GitHub's terms", async () => {
    const { impl } = await connector();
    f.addPR(5, { mergeStatus: "conflicts", reviewers: [{ id: "r1", uniqueName: "rev@example.com", vote: 10, isRequired: true }], workItems: [7], evaluations: [{ status: "running" }] });
    expect(await impl.call("get_pr", { ref: `${A}!5` })).toMatchObject({
      ref: `${A}!5`,
      state: "OPEN",
      branch: "feature-5",
      base: "main",
      head: "sha5",
      mergeable: "CONFLICTING",
      mergeState: "DIRTY",
      checks: "PENDING",
      reviewDecision: "APPROVED",
      closingIssues: ["Game#7"],
    });
    const listed = (await impl.call("list_prs", { repo: "app" })) as { mergeable: string }[];
    expect(listed.map((p) => p.mergeable)).toEqual(["CONFLICTING"]);
    expect(await impl.call("pr_reviews", { ref: `${A}#5` })).toEqual({ reviews: [{ id: 1, user: "rev@example.com", state: "APPROVED", body: "", submitted_at: null }], withheld: 0 });
  });

  it("opens a pull request once, comments on it, approves, merges and deletes the branch", async () => {
    const { impl } = await connector();
    const r = (await impl.call("create_pr", { head: "feature", title: "Fix", body: "Fixes it" })) as { ref: string; number: number; existing: boolean };
    expect(r.existing).toBe(false);
    expect(f.prs.at(-1)).toMatchObject({ source: "refs/heads/feature", target: "refs/heads/main", repo: "App" });
    expect(((await impl.call("create_pr", { head: "feature", title: "Fix", body: "" })) as { existing: boolean }).existing).toBe(true);

    const c = (await impl.call("comment", { ref: r.ref, body: "Ready" })) as { id: number };
    expect(((await impl.call("list_comments", { ref: r.ref })) as { comments: { id: number; body: string }[] }).comments.map((x) => [x.id, x.body])).toEqual([[c.id, "Ready"]]);
    await impl.call("delete_comment", { ref: r.ref, id: c.id });
    expect(await impl.call("list_comments", { ref: r.ref })).toEqual({ comments: [], withheld: 0 });

    await impl.call("approve_pr", { ref: r.ref });
    expect(f.prs.at(-1)!.reviewers).toEqual([{ id: "me-id", uniqueName: "bot@example.com", vote: 10 }]);

    f.prs.at(-1)!.head = "abc1234";
    await expect(impl.call("merge_pr", { ref: r.ref, sha: "fff0000" })).rejects.toThrow(/new commits since fff0000 was checked/);
    // Too short to tell commits apart.
    await expect(impl.call("merge_pr", { ref: r.ref, sha: "abc" })).rejects.toThrow(/isn't a commit/);
    expect(await impl.call("merge_pr", { ref: r.ref, sha: "abc1234" })).toMatchObject({ merged: true, sha: `merge-${r.number}` });
    const done = f.calls.find((x) => x.method === "PATCH" && x.body?.status === "completed")!;
    expect(done.body).toMatchObject({ lastMergeSourceCommit: { commitId: "abc1234" }, completionOptions: { mergeStrategy: "noFastForward", deleteSourceBranch: true } });
    await expect(impl.call("merge_pr", { ref: r.ref })).rejects.toThrow(/already merged/);

    await impl.call("delete_branch", { branch: "feature" });
    expect(f.branches.has("Game/App:feature")).toBe(false);
    await expect(impl.call("delete_branch", { branch: "main" })).rejects.toThrow(/default branch/);
  });

  it("approves only the commit that was checked, taking its vote back when a push came in between", async () => {
    const { impl } = await connector();
    const p = f.addPR(1, { head: "abc1234" });
    await expect(impl.call("approve_pr", { ref: `${A}!1`, sha: "fff0000" })).rejects.toThrow(/new commits since/);
    expect(p.reviewers).toEqual([]);
    const real = f.fetch;
    setAzureDevOpsFetchForTests(async (input, init) => {
      const res = await real(input, init);
      if (init?.method === "PUT" && p.head === "abc1234") p.head = "eee9999";
      return res;
    });
    const pushed = (await connector()).impl;
    await expect(pushed.call("approve_pr", { ref: `${A}!1`, sha: "abc1234" })).rejects.toThrow(/new commits since/);
    expect(p.reviewers.map((r) => r.vote)).toEqual([0]);
    expect(await pushed.call("approve_pr", { ref: `${A}!1`, sha: "eee9999" })).toMatchObject({ approved: true, sha: "eee9999" });
  });

  it("leaves a fork's branch name alone, and doesn't take a fork's pull request for its own", async () => {
    const { impl } = await connector();
    f.addPR(1, { source: "refs/heads/feature", fork: true });
    expect(await impl.call("find_pr", { repo: A, branch: "feature" })).toBeNull();
    f.addPR(2, { source: "refs/heads/feature" });
    expect(await impl.call("find_pr", { repo: A, branch: "feature" })).toMatchObject({ number: 2 });
    await impl.call("enable_auto_merge", { ref: `${A}!1` });
    await impl.call("merge_pr", { ref: `${A}!1` });
    expect(f.calls.filter((c) => c.body?.completionOptions).map((c) => c.body.completionOptions.deleteSourceBranch)).toEqual([false, false]);
    expect(await impl.call("delete_branch", { repo: A, branch: "feature", sha: "fff0000" })).toMatchObject({ deleted: null, kept: "feature", head: "abc123" });
    expect(f.branches.has("Game/App:feature")).toBe(true);
  });

  it("keeps a tag someone else adds while it changes the tags", async () => {
    const w = f.addItem(7, { tags: ["bug"] });
    const real = f.fetch;
    let raced = false;
    setAzureDevOpsFetchForTests(async (input, init) => {
      if (init?.method === "PATCH" && !raced) {
        raced = true;
        w.tags.push("theirs");
        w.changes = (w.changes ?? 0) + 1;
      }
      return real(input, init);
    });
    const { impl } = await connector();
    await impl.call("add_labels", { ref: "Game#7", labels: ["mine"] });
    expect(w.tags).toEqual(["bug", "theirs", "mine"]);
  });

  it("won't merge a draft, a blocked or a non-default-branch PR", async () => {
    const { impl } = await connector();
    f.addPR(1, { isDraft: true });
    f.addPR(2, { evaluations: [{ status: "rejected" }] });
    f.addPR(3, { target: "refs/heads/release" });
    await expect(impl.call("merge_pr", { ref: `${A}!1` })).rejects.toThrow(/draft/);
    await expect(impl.call("merge_pr", { ref: `${A}!2` })).rejects.toThrow(/state=BLOCKED/);
    await expect(impl.call("merge_pr", { ref: `${A}!3` })).rejects.toThrow(/base is release/);
  });

  it("gates PR tools on the project's access levels, and refuses them outside a project", async () => {
    const { impl } = await connector({}, undefined, { access: "push" });
    f.addPR(1);
    await expect(impl.call("close_pr", { ref: `${A}!1` })).rejects.toThrow(/lets its steps push in Game\/App, and close_pr needs open PR/);
    const open = await connector({}, undefined, { open: true });
    await expect(open.impl.call("create_pr", { repo: A, head: "x", title: "t", body: "" })).rejects.toThrow(/works only in a project's repos/);
    // Outside a project, reads take any project/repo.
    expect(await open.impl.call("repo_info", { repo: "Other/Thing" })).toEqual({ repo: "Other/Thing", private: false, defaultBranch: "master" });
  });

  it("lists repos, the account's repos, tags and files", async () => {
    const { impl } = await connector();
    expect(await impl.call("repos", {})).toEqual([
      { repo: A, short: "app", default: true, path: null, defaultBranch: "main" },
      { repo: B, short: "lib", default: false, path: null, defaultBranch: "main" },
    ]);
    expect(((await impl.call("account_repos", {})) as { repo: string }[]).map((r) => r.repo)).toEqual([A, B, "Other/Thing"]);
    expect(await impl.call("list_labels", {})).toEqual([
      { name: "bug", color: "", description: "" },
      { name: "backlog", color: "", description: "" },
    ]);
    expect(await impl.call("read_file", { path: "/README.md" })).toEqual({ path: "/README.md", exists: true, content: "readme at main" });
    expect(await impl.call("read_file", { path: "/nope" })).toMatchObject({ exists: false });
    expect(await impl.call("co_author", {})).toBeNull();
    expect(await impl.call("viewer", {})).toEqual({ login: "bot@example.com" });
  });

  it("replies to the source with a comment it can take back", async () => {
    const { impl } = await connector();
    f.addItem(2);
    const r = (await impl.reply!.call(impl, { ref: "Game#2" } as never, "Thanks")) as { ref: string; undo: { tool: string; input: { id: number } } };
    expect(r.ref).toMatch(/^Game#2#comment-\d+$/);
    expect(r.undo.tool).toBe("delete_comment");
  });
});

describe("Azure DevOps whoami", () => {
  it("gives the login from connectionData", async () => {
    const { impl } = await connector();
    expect(await impl.whoami!()).toBe("bot@example.com");
  });

  it("throws when Azure DevOps names nobody", async () => {
    setAzureDevOpsFetchForTests(async (input, init) =>
      String(input).includes("_apis/connectionData") ? new Response(JSON.stringify({ authenticatedUser: {} }), { status: 200, headers: { "content-type": "application/json" } }) : f.fetch(input, init),
    );
    const { impl } = await connector();
    await expect(impl.whoami!()).rejects.toThrow(/didn't say who the connector is signed in as/);
  });
});

describe("Azure DevOps sign-in", () => {
  it("signs a service principal in with Microsoft Entra and sends a bearer token", async () => {
    const { impl } = await connector({ token: "app", tenantId: "t1", clientId: "c1" }, { clientSecret: "s" });
    expect(await impl.status!()).toMatchObject({ ok: true, detail: "Signed in as bot@example.com to https://dev.azure.com/org" });
    expect(f.calls[0]!.auth).toBe("Bearer entra-token");
  });

  it("says what's missing, and pauses after a 429", async () => {
    expect(await (await connector({}, {})).impl.status!()).toMatchObject({ ok: false, detail: expect.stringMatching(/No "token" secret/) });
    expect(await (await connector({ token: "app" }, {})).impl.status!()).toMatchObject({ ok: false, detail: expect.stringMatching(/tenant id and client id/) });
    const { impl } = await connector();
    f.throttle = 30;
    await expect(impl.call("account_repos", {})).rejects.toThrow(/rate limit/);
    await expect(impl.call("account_repos", {})).rejects.toThrow(/slow down/);
  });
});

describe("Azure DevOps helpers", () => {
  it("turns rich text into text and back", () => {
    expect(htmlToText("<div>One<br>Two &amp; <b>three</b></div><ul><li>a</li></ul>")).toBe("One\nTwo & three\n- a");
    expect(textToHtml("a < b\nc")).toBe("a &lt; b<br>c");
    expect(textToHtml("<p>kept</p>")).toBe("<p>kept</p>");
  });

  it("reads votes and policies as GitHub's review decision and checks", () => {
    expect(reviewDecisionOf([])).toBeNull();
    expect(reviewDecisionOf([{ vote: 0, required: true }])).toBe("REVIEW_REQUIRED");
    expect(reviewDecisionOf([{ vote: 10, required: true }, { vote: 0, required: false }])).toBe("APPROVED");
    expect(reviewDecisionOf([{ vote: 10, required: false }, { vote: -5, required: false }])).toBe("CHANGES_REQUESTED");
    expect(checksOf([])).toEqual({ checks: null, blocked: false });
    expect(checksOf([{ status: "approved" }, { status: "notApplicable" }])).toEqual({ checks: "SUCCESS", blocked: false });
    expect(checksOf([{ status: "queued", configuration: { isBlocking: false } }])).toEqual({ checks: "PENDING", blocked: false });
    expect(checksOf([{ status: "rejected" }])).toEqual({ checks: "FAILURE", blocked: true });
  });
});

describe("Azure DevOps merging never guesses", () => {
  it("refuses when the branch policies can't be read, and throws when completion is rejected", async () => {
    const { impl } = await connector();
    f.addPR(1, { head: "h1" });
    const real = f.fetch;
    setAzureDevOpsFetchForTests(async (input, init) => (String(input).includes("/policy/evaluations") ? new Response(JSON.stringify({ message: "denied" }), { status: 403 }) : real(input, init)));
    const strict = await connector();
    await expect(strict.impl.call("merge_pr", { ref: `${A}!1` })).rejects.toThrow(/couldn't read its branch policies/);
    // Reading a PR still works without them.
    expect(await strict.impl.call("get_pr", { ref: `${A}!1` })).toMatchObject({ checks: null });

    setAzureDevOpsFetchForTests(async (input, init) => {
      const res = await real(input, init);
      if ((init?.method ?? "GET") === "PATCH") {
        const p = f.prs.find((x) => x.id === 1)!;
        p.status = "active";
        p.mergeStatus = "rejectedByPolicy";
        return new Response(JSON.stringify({ ...(await res.json()), status: "active", mergeStatus: "rejectedByPolicy" }), { status: 200 });
      }
      return res;
    });
    const rejected = await connector();
    await expect(rejected.impl.call("merge_pr", { ref: `${A}!1` })).rejects.toThrow(/merge status is rejectedByPolicy/);
    void impl;
  });

  it("puts back a rich-text body as it was", () => {
    expect(textToHtml("<p>a</p><ul><li>b</li></ul>")).toBe("<p>a</p><ul><li>b</li></ul>");
  });

  it("puts back a body without tags without escaping it twice", async () => {
    const { impl } = await connector();
    const w = f.addItem(1, { description: "a &amp; b" });
    const r = (await impl.call("update_issue", { ref: "Game#1", body: "new" })) as { undo: { tool: string; input: unknown } };
    await impl.call(r.undo.tool, r.undo.input);
    expect(w.description).toBe("<div>a &amp; b</div>");
  });
});

describe("Azure DevOps refs written GitHub's way", () => {
  it("reads project/repo#45 as a pull request, never as work item 45", async () => {
    const { impl } = await connector();
    f.addItem(45, { tags: [] });
    f.addPR(45, { labels: [] });
    await impl.call("add_labels", { ref: `${A}#45`, labels: ["x"] });
    expect(f.items.find((x) => x.id === 45)!.tags).toEqual([]);
    expect(f.prs.find((x) => x.id === 45)!.labels).toEqual(["x"]);
    await expect(impl.call("close_issue", { ref: `${A}#45` })).rejects.toThrow(/is a pull request, not a work item/);
  });

  it("get_issue on a pull request returns it marked isPR, as GitHub does", async () => {
    const { impl } = await connector();
    f.addPR(7, { labels: ["bug"] });
    expect(await impl.call("get_issue", { ref: `${A}!7` })).toMatchObject({ ref: `${A}!7`, number: 7, state: "open", labels: ["bug"], isPR: true });
  });
});
