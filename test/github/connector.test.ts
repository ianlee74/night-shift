import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import github, { normaliseConfig } from "../../src/connectors/github.js";
import { setGitHubFactoryForTests } from "../../src/github/client.js";
import type { ConnectorImpl, IntakeItem } from "../../src/sdk/index.js";
import { FakeGitHub } from "./fakes.js";

/** The GitHub connector against an in-memory GitHub: intake and tools. */

const A = "o/app";
const B = "o/lib";
let f: FakeGitHub;
let factoryCalls: { token?: string; app?: { appId: string; privateKey: string; installationId?: string; repos?: string[] } }[];

beforeEach(() => {
  f = new FakeGitHub("bot");
  factoryCalls = [];
  setGitHubFactoryForTests((o) => {
    factoryCalls.push(o);
    return f.asGitHub();
  });
});
afterEach(() => setGitHubFactoryForTests(null));

/**
 * A connector as a pipeline in a project sees it: the project's repos (A first), each allowed up to
 * merge. With `open`, as a pipeline outside any project sees it: only the account.
 */
async function connector(config: Record<string, unknown> = {}, secrets: Record<string, string> = {}, o: { open?: boolean; access?: string } = {}) {
  const logs: string[] = [];
  const whole = (github.configSchema!(z as never) as z.ZodType).parse(config);
  const parsed = o.open ? whole : github.forPipeline!(whole, { repos: [{ repo: A, access: o.access ?? "merge" }, { repo: B, access: o.access ?? "merge" }], project: "Game" });
  const impl = (await github.create({ id: "gh", name: "GitHub", config: parsed, secret: async (n) => secrets[n], log: (m) => logs.push(m), z: z as never })) as ConnectorImpl;
  return { impl, logs, poll: async (q: unknown) => (await impl.intake!.poll(q, null)).items as IntakeItem[] };
}

describe("GitHub release intake and actions", () => {
  const release = (id: number) => ({
    id, repo: A, title: "Build " + id, tag: "v" + id, url: "https://example.org/" + id, body: "notes",
    author: "dev", prerelease: false, assets: [], published_at: "2026-01-01T00:00:00Z",
  });

  it("baselines each scope, delivers new IDs oldest first and ignores edits", async () => {
    let rows = [release(1)];
    setGitHubFactoryForTests(() => ({ ...f.asGitHub(), listReleases: async () => [...rows] }));
    const { impl } = await connector();
    const q = { mode: "releases", repo: A };
    const first = await impl.intake!.poll(q, null);
    expect(first.items).toEqual([]);
    rows = [release(3), release(2), { ...release(1), body: "edited" }];
    const next = await impl.intake!.poll(q, first.cursor);
    expect(next.items.map((i) => i.ref)).toEqual(["o/app/releases/2", "o/app/releases/3"]);
    expect(next.items[0]).toMatchObject({ body: "notes", data: { kind: "release", repo: A, tag: "v2" } });
    expect((await impl.intake!.poll(q, next.cursor)).items).toEqual([]);
    expect((await impl.intake!.poll({ ...q, includePrereleases: true }, first.cursor)).items).toEqual([]);
    await expect(impl.intake!.poll({ ...q, repo: "else/where" }, null)).rejects.toThrow(/project/);
  });

  it("uses the default repository, forwards query options and respects project boundaries", async () => {
    setGitHubFactoryForTests(() => ({
      ...f.asGitHub(),
      listReleases: async (repo, include) => repo === A && include ? [release(2), release(1)] : [],
      getRelease: async (repo, tag) => ({ ...release(1), repo, tag: tag ?? "latest" }),
    }));
    const { impl } = await connector();
    expect(await impl.call("list_releases", { includePrereleases: true, limit: 1 })).toEqual([release(2)]);
    expect(await impl.call("get_release", { repo: B, tag: "v2" })).toMatchObject({ repo: B, tag: "v2" });
    for (const tool of ["list_releases", "get_release"]) await expect(impl.call(tool, { repo: "else/where" })).rejects.toThrow(/project/);
  });
});

describe("GitHub connector intake", () => {
  it("says a check is complete only when no repo's search was cut off", async () => {
    const { impl } = await connector();
    f.addIssue(A, 1, { labels: ["bug"] });
    expect((await impl.intake!.poll({ search: "label:bug" }, null)).complete).toBe(true);
    f.searchIncomplete = true;
    expect((await impl.intake!.poll({ search: "label:bug" }, null)).complete).toBe(false);
  });

  it("takes open issues matching a search in the project's repos, oldest first, skipping PRs", async () => {
    const { poll } = await connector();
    f.addIssue(A, 3, { labels: ["bug"] });
    f.addIssue(A, 1, { labels: ["bug"] });
    f.addIssue(B, 2, { labels: ["bug"] });
    f.addIssue(A, 4, { labels: ["bug"], state: "closed" });
    f.addIssue(A, 5, { labels: ["question"] });
    f.addIssue(A, 6, { labels: ["bug"], isPR: true }); // a PR's issue view
    f.addIssue("o/elsewhere", 8, { labels: ["bug"] });

    const items = await poll({ search: "label:bug" });
    expect(items.map((i) => i.ref)).toEqual([`${A}#1`, `${B}#2`, `${A}#3`]);
    expect(items[0]).toMatchObject({
      title: "Issue 1",
      body: "Body of 1",
      url: `https://github.com/${A}/issues/1`,
      data: { kind: "issue", repo: A, number: 1, labels: ["bug"], author: "reporter", state: "open" },
    });
    expect(items[0]!.version).toBeUndefined();
    expect(f.searches).toEqual([`repo:${A} repo:${B} is:issue is:open label:bug`]);
    expect(f.writes).toEqual([]); // intake never writes
  });

  it("takes pull requests or closed issues when the search says so", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["bug"] });
    f.addIssue(A, 2, { labels: ["bug"], isPR: true });
    f.addIssue(A, 3, { labels: ["bug"], state: "closed" });
    expect((await poll({ search: "is:pr label:bug" })).map((i) => [i.ref, (i.data as { kind: string }).kind])).toEqual([[`${A}#2`, "pr"]]);
    expect((await poll({ search: "is:closed label:bug" })).map((i) => i.ref)).toEqual([`${A}#3`]);
  });

  it("a search naming repos looks only there, and never outside the project", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["bug"] });
    f.addIssue(B, 2, { labels: ["bug"] });
    f.addIssue("o/elsewhere", 3, { labels: ["bug"] });
    expect((await poll({ search: `repo:${B} label:bug` })).map((i) => i.ref)).toEqual([`${B}#2`]);
    await expect(poll({ search: "repo:o/elsewhere label:bug" })).rejects.toThrow(/isn't in the project Game/);
    // An org search is narrowed to the project's repos.
    expect((await poll({ search: "org:o label:bug" })).map((i) => i.ref)).toEqual([`${A}#1`, `${B}#2`]);
  });

  it("outside a project, searches what the search names, and asks where to look when it names nothing", async () => {
    const { poll } = await connector({}, {}, { open: true });
    f.addIssue(A, 1, { labels: ["bug"] });
    f.addIssue("p/other", 2, { labels: ["bug"] });
    expect((await poll({ search: "user:p label:bug" })).map((i) => i.ref)).toEqual(["p/other#2"]);
    await expect(poll({ search: "label:bug" })).rejects.toThrow(/Say where to look/);
  });

  it("fills in relative dates each check", async () => {
    const { poll } = await connector();
    await poll({ search: "updated:>=@today-7d" });
    expect(f.searches[0]).toMatch(new RegExp(`^repo:${A} repo:${B} is:issue is:open updated:>=\\d{4}-\\d{2}-\\d{2}$`));
  });

  it("reads old triggers that watched a label in some repos, says queues were removed, and refuses an empty one", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["help wanted"] });
    f.addIssue(B, 2, { labels: ["help wanted"] });
    expect((await poll({ label: "help wanted", repos: ["lib"] })).map((i) => i.ref)).toEqual([`${B}#2`]);
    expect(f.searches.at(-1)).toBe(`repo:${B} is:issue is:open label:"help wanted"`);
    await expect(poll({ queue: "triage" })).rejects.toThrow(/no longer have queues/);
    await expect(poll({ prs: "maintenance" })).rejects.toThrow(/no longer have queues or "prs: maintenance"/);
    await expect(poll({})).rejects.toThrow(/needs a search/);
    await expect(poll({ label: "bug", repos: ["x/y"] })).rejects.toThrow(/isn't in the project Game/);
  });

  it("still works from an old stored config with repos, claim and label settings", async () => {
    const old = {
      repos: [{ repo: A, default: true, labels: { needs_triage: "bug" }, queues: { triage: "no:label" } }, { repo: B }],
      claimJob: "triage",
      claimLabel: "night-shift",
      labels: { needs_triage: "needs-triage", ready: "ai-ready" },
      queues: { triage: "label:bug" },
      instance: "bot@test",
      order: [`${B}#2`],
    };
    // The connection keeps only the account; its old repos are moved to projects at start.
    expect((github.configSchema!(z as never) as z.ZodType).parse(old)).toEqual({ token: "gh", mergeMethod: "merge" });
    const { impl, poll } = await connector(old);
    f.addIssue(A, 1, { labels: ["ai-ready"] });
    expect((await poll({ search: "label:ai-ready" })).map((i) => i.ref)).toEqual([`${A}#1`]);
    expect(await impl.status!()).toMatchObject({ ok: true });
    expect("claim" in impl).toBe(false);
  });
});

describe("GitHub connector tools", () => {
  it("hides a comment a run posted (minimized as outdated), and doesn't read hidden comments", async () => {
    const { impl } = await connector();
    f.addIssue(A, 1);
    const old = (await impl.reply!({ ref: `${A}#1` }, "Old report")) as { ref: string };
    f.comment(A, 1, "A person's note", "player");
    expect(await impl.hide!({ ref: old.ref })).toBe(true);
    expect(f.writes).toContain(`minimize-comment ${old.ref.split("#comment-")[1]}`);
    expect(((await impl.call("list_comments", { ref: `${A}#1` })) as { comments: { body: string }[] }).comments.map((c) => c.body)).toEqual(["A person's note"]);
    // Not a comment, or gone: nothing to hide.
    expect(await impl.hide!({ ref: `${A}@night-shift/1` })).toBe(false);
    expect(await impl.hide!({ ref: `${A}#1#comment-999999` })).toBe(false);
    await expect(impl.hide!({ ref: "x/y#1#comment-5" })).rejects.toThrow(/isn't an issue or PR in the project's repos/);
  });

  it("reads issues and comments as they are", async () => {
    const { impl } = await connector();
    f.addIssue(A, 1, { title: "Crash", labels: ["bug"] });
    const body = "Taking this.\n<!-- nightshift:claim job=implement run=r instance=bot@x -->";
    f.comment(A, 1, body);
    expect(await impl.call("get_issue", { ref: "app#1" })).toMatchObject({ ref: `${A}#1`, title: "Crash", labels: ["bug"], isPR: false });
    const comments = ((await impl.call("list_comments", { ref: `${A}#1` })) as { comments: Record<string, unknown>[] }).comments;
    expect(comments[0]).toMatchObject({ body, user: "bot" });
    expect(comments[0]).not.toHaveProperty("nightshift");
    expect(comments[0]).not.toHaveProperty("canWrite");
    f.perms.set("player", "read");
    f.comment(A, 1, "Me too", "player");
    expect(((await impl.call("list_comments", { ref: `${A}#1`, access: true })) as { comments: { canWrite: boolean }[] }).comments.map((c) => c.canWrite)).toEqual([true, false]);
    await expect(impl.call("get_issue", { ref: "x/y#1" })).rejects.toThrow(/isn't an issue or PR in the project's repos/);
    expect(await impl.call("repos", {})).toEqual([
      { repo: A, short: "app", default: true, path: null, defaultBranch: "main" },
      { repo: B, short: "lib", default: false, path: null, defaultBranch: "main" },
    ]);
    expect(await impl.call("account_repos", {})).toEqual([{ repo: A, private: false, defaultBranch: "main" }]);
    f.files.set(`${A}@main:README.md`, "hello");
    expect(await impl.call("read_file", { path: "README.md" })).toEqual({ path: "README.md", exists: true, content: "hello" });
  });

  it("writes comments, labels and closes, only where asked", async () => {
    const { impl } = await connector();
    f.addIssue(A, 1, { labels: ["needs-triage"] });
    await impl.call("comment", { ref: `${A}#1`, body: "Spec" });
    // Its result says how to take off what it added, and only that: a label already there stays on cancel.
    expect(await impl.call("add_labels", { ref: `${A}#1`, labels: ["ai-ready", "needs-triage"] })).toMatchObject({
      undo: [{ tool: "remove_label", input: { ref: `${A}#1`, label: "ai-ready" }, summary: `Remove label ai-ready from ${A}#1` }],
    });
    expect(await impl.call("remove_label", { ref: `${A}#1`, label: "needs-triage" })).toMatchObject({ removed: "needs-triage" });
    expect(await impl.call("remove_label", { ref: `${A}#1`, label: "absent" })).toMatchObject({ removed: null });
    await impl.call("close_issue", { ref: `${A}#1`, reason: "not_planned" });
    expect(f.writes).toEqual([`comment ${A}#1`, `label+ ${A}#1 ai-ready,needs-triage`, `label- ${A}#1 needs-triage`, `close ${A}#1`]);
    expect(f.issues.get(`${A}#1`)).toMatchObject({ state: "closed", labels: ["ai-ready"] });
  });

  it("assigns, and says how to take off only the logins it added", async () => {
    const { impl } = await connector();
    f.addIssue(A, 4, { assignees: ["Octocat"] });
    const r = (await impl.call("assign", { ref: `${A}#4`, logins: ["octocat", "hubot"] })) as any;
    expect(r).toMatchObject({ ref: `${A}#4`, assigned: ["octocat", "hubot"], undo: { tool: "unassign", input: { ref: `${A}#4`, logins: ["hubot"] } } });
    expect((await impl.call("assign", { ref: `${A}#4`, logins: ["hubot"] })) as any).not.toHaveProperty("undo");
    await impl.call("unassign", r.undo.input);
    expect(f.issues.get(`${A}#4`)!.assignees).toEqual(["Octocat", "octocat"]);
  });

  it("sets an issue's type in a repo that has types, and says how to put the old one back", async () => {
    f.issueTypes.set(A, [
      { name: "Task", description: "A piece of work" },
      { name: "Bug", description: "Something broken" },
      { name: "Feature", description: "A new ability" },
    ]);
    f.addIssue(A, 3);
    const { impl } = await connector();
    expect(((await impl.call("list_issue_types", {})) as { name: string }[]).map((t) => t.name)).toEqual(["Task", "Bug", "Feature"]);
    expect(await impl.call("get_issue", { ref: `${A}#3` })).toMatchObject({ type: null });
    const r = (await impl.call("set_issue_type", { ref: `${A}#3`, type: "Bug" })) as any;
    expect(r).toMatchObject({ ref: `${A}#3`, type: "Bug", previous: null, undo: { tool: "set_issue_type", input: { ref: `${A}#3`, type: null }, summary: `Clear ${A}#3's type` } });
    expect(await impl.call("get_issue", { ref: `${A}#3` })).toMatchObject({ type: "Bug" });
    expect(((await impl.call("set_issue_type", { ref: `${A}#3`, type: "Feature" })) as any).undo.input).toEqual({ ref: `${A}#3`, type: "Bug" });
    await impl.call("set_issue_type", r.undo.input);
    expect(f.issues.get(`${A}#3`)!.type).toBeNull();
    expect(f.writes).toEqual([`type ${A}#3 Bug`, `type ${A}#3 Feature`, `type ${A}#3 null`]);
    await expect(impl.call("set_issue_type", { ref: `${A}#3`, type: "Epic" })).rejects.toThrow(/422/);
    const c = (await impl.call("create_issue", { title: "Crash", body: "b", type: "Bug" })) as { ref: string };
    expect(await impl.call("get_issue", { ref: c.ref })).toMatchObject({ type: "Bug" });
  });

  it("links issues: blocked by, from either side, and says how to undo only what it changed", async () => {
    for (const n of [1, 2]) f.addIssue(A, n);
    f.addIssue(B, 3, { title: "Library first" });
    const { impl } = await connector();
    const r = (await impl.call("link_issues", { ref: `${A}#1`, relation: "blocked_by", to: `${B}#3` })) as any;
    expect(r).toMatchObject({ ref: `${A}#1`, relation: "blocked_by", to: [`${B}#3`], changed: true, undo: [{ tool: "unlink_issues", input: { ref: `${A}#1`, relation: "blocked_by", to: `${B}#3` } }] });
    expect(await impl.call("list_issue_links", { ref: `${A}#1` })).toMatchObject({ blocked: true, links: [{ relation: "blocked_by", ref: `${B}#3`, title: "Library first", state: "open" }] });
    expect(await impl.call("list_issue_links", { ref: `${B}#3` })).toMatchObject({ blocked: false, links: [{ relation: "blocks", ref: `${A}#1` }] });
    // The same link from the other side is already there: nothing to do, and nothing to undo.
    const again = (await impl.call("link_issues", { ref: `${B}#3`, relation: "blocks", to: `${A}#1` })) as any;
    expect(again.changed).toBe(false);
    expect(again).not.toHaveProperty("undo");
    f.issues.get(`${B}#3`)!.state = "closed";
    expect(await impl.call("list_issue_links", { ref: `${A}#1` })).toMatchObject({ blocked: false });
    await impl.call(r.undo[0].tool, r.undo[0].input);
    expect(f.links).toEqual([]);
    expect(await impl.call("unlink_issues", r.undo[0].input)).toMatchObject({ changed: false });
    await impl.call("link_issues", { ref: `${A}#1`, relation: "related", to: `${A}#2` });
    expect(f.writes).toEqual([`link ${A}#1 blocked_by ${B}#3`, `unlink ${A}#1 blocked_by ${B}#3`, `link ${A}#1 related ${A}#2`]);
  });

  it("links several issues at once, undoing only those it added, and all or none when one fails", async () => {
    for (const n of [1, 2, 3, 4]) f.addIssue(A, n);
    const { impl } = await connector();
    f.links.push({ relation: "blocked_by", from: `${A}#1`, to: `${A}#2` });
    const r = (await impl.call("link_issues", { ref: `${A}#1`, relation: "blocked_by", to: [`${A}#2`, `${A}#3`, "app#3", `${A}#4`] })) as any;
    expect(r).toMatchObject({ changed: true, to: [`${A}#2`, `${A}#3`, `${A}#4`], changedTo: [`${A}#3`, `${A}#4`] });
    for (const u of r.undo.reverse()) await impl.call(u.tool, u.input);
    expect(f.links.map((l) => l.to)).toEqual([`${A}#2`]);

    // A bad one is refused before anything is written; a write that fails takes back the ones before it.
    f.writes.length = 0;
    await expect(impl.call("link_issues", { ref: `${A}#1`, relation: "blocked_by", to: [`${A}#3`, "o/secret#9"] })).rejects.toThrow(/project's repos/);
    expect(f.writes).toEqual([]);
    f.failLink = `${A}#4`;
    await expect(impl.call("link_issues", { ref: `${A}#1`, relation: "blocked_by", to: [`${A}#3`, `${A}#4`] })).rejects.toThrow(/o\/app#4: GitHub 422/);
    expect(f.links.map((l) => l.to)).toEqual([`${A}#2`]);
    await expect(impl.call("link_issues", { ref: `${A}#1`, relation: "parent", to: [`${A}#3`, `${A}#4`] })).rejects.toThrow(/one parent/);
    expect(await impl.call("link_issues", { ref: `${A}#1`, relation: "blocked_by", to: [] })).toMatchObject({ changed: false });

    // One ref, a list, or a list in a row of the form's list (a {{field}} holding one).
    const input = (await impl.tools()).find((t) => t.name === "link_issues")!.input!(z as never) as z.ZodType;
    const to = (v: unknown) => (input.parse({ ref: "app#1", relation: "blocks", to: v }) as { to: string[] }).to;
    expect([to("app#2"), to(["app#2", "app#3"]), to([["app#2", "app#3"], "app#4"])]).toEqual([["app#2"], ["app#2", "app#3"], ["app#2", "app#3", "app#4"]]);
    expect(input.safeParse({ ref: "app#1", relation: "blocks", to: undefined }).success).toBe(false);
    expect(z.toJSONSchema(input, { io: "input" })).toMatchObject({ properties: { to: { type: "array" } }, required: expect.arrayContaining(["to"]) });
  });

  it("moves an issue to another parent only when told to, and can put it back", async () => {
    for (const n of [1, 2, 3]) f.addIssue(A, n);
    const { impl } = await connector();
    await impl.call("link_issues", { ref: `${A}#1`, relation: "child", to: `${A}#3` });
    expect(f.links).toEqual([{ relation: "parent", from: `${A}#3`, to: `${A}#1` }]);
    await expect(impl.call("link_issues", { ref: `${A}#3`, relation: "parent", to: `${A}#2` })).rejects.toThrow(/already has a parent, o\/app#1: set replace/);
    const r = (await impl.call("link_issues", { ref: `${A}#3`, relation: "parent", to: `${A}#2`, replace: true })) as any;
    expect(f.links).toEqual([{ relation: "parent", from: `${A}#3`, to: `${A}#2` }]);
    await impl.call(r.undo[0].tool, r.undo[0].input);
    expect(f.links).toEqual([{ relation: "parent", from: `${A}#3`, to: `${A}#1` }]);
  });

  it("links only issues, in the project's repos, and doesn't tell what's outside them", async () => {
    f.addIssue(A, 1);
    f.addIssue("o/secret", 9, { title: "Secret plan" });
    f.addPR({ repo: A, number: 4 });
    const { impl } = await connector();
    await expect(impl.call("link_issues", { ref: `${A}#1`, relation: "blocked_by", to: "o/secret#9" })).rejects.toThrow(/isn't an issue or PR in the project's repos/);
    await expect(impl.call("link_issues", { ref: `${A}#1`, relation: "blocked_by", to: `${A}#4` })).rejects.toThrow(/is a pull request/);
    await expect(impl.call("link_issues", { ref: `${A}#1`, relation: "related", to: `${A}#1` })).rejects.toThrow(/to itself/);
    f.links.push({ relation: "blocked_by", from: `${A}#1`, to: "o/secret#9" });
    expect(await impl.call("list_issue_links", { ref: `${A}#1` })).toMatchObject({ blocked: true, links: [{ ref: "o/secret#9", title: null, url: null, state: "open" }] });
    const link = (await impl.tools()).find((t) => t.name === "link_issues")!.input!(z as never) as z.ZodType;
    expect(link.safeParse({ ref: `${A}#1`, relation: "duplicate_of", to: `${A}#2` }).success).toBe(false);
    expect(f.writes).toEqual([]);
  });

  it("a repo without issue types lists none, and a pull request takes none", async () => {
    f.addPR({ repo: A, number: 4 });
    f.addIssue(A, 4, { isPR: true });
    const { impl } = await connector();
    expect(await impl.call("list_issue_types", {})).toEqual([]);
    await expect(impl.call("set_issue_type", { ref: `${A}#4`, type: "Bug" })).rejects.toThrow(/pull request/);
  });

  it("rewrites an issue's body or title, and says how to put the old ones back", async () => {
    f.addIssue(A, 7, { title: "Crash", body: "it crashes" });
    const { impl } = await connector();
    const r = (await impl.call("update_issue", { ref: "app#7", body: "## Request\nIt crashes on save." })) as any;
    expect(r).toMatchObject({ ref: `${A}#7`, title: "Crash", undo: { tool: "update_issue", input: { ref: `${A}#7`, body: "it crashes" }, summary: `Put back ${A}#7's old body` } });
    expect(r.undo.input).not.toHaveProperty("title");
    expect(f.writes).toContain(`update ${A}#7 body`);
    expect(((await impl.call("get_issue", { ref: `${A}#7` })) as any).body).toBe("## Request\nIt crashes on save.");
    await impl.call("update_issue", r.undo.input);
    expect(((await impl.call("get_issue", { ref: `${A}#7` })) as any).body).toBe("it crashes");
  });

  it("opens a PR, or returns the one already open from the branch", async () => {
    const { impl } = await connector();
    const a = (await impl.call("create_pr", { repo: "lib", head: "nightshift/1-x", title: "X", body: "b" })) as { ref: string; existing: boolean };
    expect(a.existing).toBe(false);
    expect(a.ref).toMatch(new RegExp(`^${B}#\\d+$`));
    const b = (await impl.call("create_pr", { repo: "lib", head: "nightshift/1-x", title: "X", body: "b" })) as { ref: string; existing: boolean };
    expect(b).toMatchObject({ ref: a.ref, existing: true });
    expect(f.writes.filter((w) => w.startsWith("pr "))).toEqual([`pr ${B} nightshift/1-x->main`]);
  });

  it("merges a PR that passes the gate and deletes its branch", async () => {
    const { impl } = await connector();
    f.addIssue(A, 7);
    f.addPR({ repo: A, number: 20, title: "Fix", headRefName: "nightshift/7-fix", closingIssues: [{ repo: A, number: 7 }] });
    const r = await impl.call("merge_pr", { ref: `${A}#20`, sha: "a".repeat(40) });
    expect(r).toEqual({ ref: `${A}#20`, url: `https://github.com/${A}/pull/20`, title: "Fix", merged: true, sha: "c".repeat(40) });
    expect(f.merges).toEqual([{ repo: A, n: 20, subject: "Merge pull request #20 from o/nightshift/7-fix" }]);
    expect(f.writes).toEqual([`merge ${A}#20`, `delete-branch ${A} nightshift/7-fix`]);
    expect(f.issues.get(`${A}#7`)!.state).toBe("open"); // the connector no longer closes tickets itself
  });

  it("refuses to merge a draft or a head that moved", async () => {
    const { impl } = await connector();
    f.addPR({ repo: A, number: 21, isDraft: true });
    await expect(impl.call("merge_pr", { ref: `${A}#21` })).rejects.toThrow(/draft/);
    f.addPR({ repo: A, number: 22 });
    await expect(impl.call("merge_pr", { ref: `${A}#22`, sha: "0".repeat(40) })).rejects.toThrow(/new commits/);
    expect(f.merges).toEqual([]);
    expect(f.writes).toEqual([]);
  });

  it("marks a draft ready, and turns auto-merge on and off", async () => {
    const { impl } = await connector();
    f.addPR({ repo: A, number: 40, isDraft: true });
    expect(await impl.call("mark_pr_ready", { ref: `${A}#40` })).toMatchObject({ ready: true, wasDraft: true });
    expect(await impl.call("enable_auto_merge", { ref: `${A}#40` })).toEqual({ ref: `${A}#40`, enabled: true, reason: null });
    expect(await impl.call("get_pr", { ref: `${A}#40` })).toMatchObject({ draft: false, autoMerge: true, mergeCommit: null });
    await impl.call("disable_auto_merge", { ref: `${A}#40` });
    expect(f.writes).toEqual([`ready ${A}#40`, `auto-merge ${A}#40 merge`, `auto-merge ${A}#40 off`]);
  });

  it("says why auto-merge can't be turned on, rather than failing", async () => {
    const { impl } = await connector();
    f.addPR({ repo: A, number: 41 });
    f.autoMergeError = "Pull request Auto merge is not allowed for this repository";
    expect(await impl.call("enable_auto_merge", { ref: `${A}#41` })).toMatchObject({ enabled: false, reason: "not_allowed" });
    f.autoMergeError = "Pull request is in clean status";
    expect(await impl.call("enable_auto_merge", { ref: `${A}#41` })).toMatchObject({ enabled: false, reason: "clean" });
    f.autoMergeError = "Something else broke";
    await expect(impl.call("enable_auto_merge", { ref: `${A}#41` })).rejects.toThrow(/Something else broke/);
  });

  it("updates a PR's branch, or reports a conflict", async () => {
    const { impl } = await connector();
    f.addPR({ repo: A, number: 42, mergeStateStatus: "BEHIND", headRefName: "sdlc/issue-7" });
    expect(await impl.call("update_pr_branch", { ref: `${A}#42` })).toEqual({ ref: `${A}#42`, branch: "sdlc/issue-7", updated: true, conflict: false });
    f.addPR({ repo: A, number: 43 });
    f.updateConflicts.add(`${A}#43`);
    expect(await impl.call("update_pr_branch", { ref: `${A}#43` })).toMatchObject({ updated: false, conflict: true });
    await expect((await connector({}, {}, { access: "branch" })).impl.call("update_pr_branch", { ref: `${A}#42` })).rejects.toThrow(/update_pr_branch needs push/);
  });

  it("reads the checks on a branch, with the failed ones", async () => {
    const { impl } = await connector();
    f.commitChecks.set(`${A}@main`, {
      sha: "e".repeat(40),
      state: "FAILURE",
      checks: [
        { name: "test", status: "COMPLETED", conclusion: "FAILURE", url: "https://ci/1" },
        { name: "typecheck", status: "COMPLETED", conclusion: "SUCCESS", url: null },
      ],
    });
    expect(await impl.call("get_checks", {})).toEqual({
      repo: A,
      ref: "main",
      sha: "e".repeat(40),
      state: "FAILURE",
      done: true,
      checks: expect.any(Array),
      failed: [{ name: "test", url: "https://ci/1" }],
    });
  });

  it("approves a PR with a review", async () => {
    const { impl } = await connector();
    f.addPR({ repo: A, number: 30, reviewDecision: "REVIEW_REQUIRED", author: "alice" });
    await impl.call("approve_pr", { ref: `${A}#30` });
    expect(f.writes).toEqual([`review ${A}#30 APPROVE`]);
  });
});

describe("GitHub connector outside a project", () => {
  it("reads any repo by owner/name, and keeps branches and pull requests to a project's repos", async () => {
    const { impl } = await connector({}, {}, { open: true });
    f.addIssue("p/other", 1, { title: "Elsewhere" });
    expect(await impl.call("get_issue", { ref: "p/other#1" })).toMatchObject({ title: "Elsewhere" });
    expect(await impl.call("repos", {})).toEqual([]);
    await expect(impl.call("list_issues", {})).rejects.toThrow(/Say which repo, as owner\/name/);
    await expect(impl.call("get_issue", { ref: "app#1" })).rejects.toThrow(/use owner\/name#number/);
    await expect(impl.call("create_pr", { repo: "p/other", head: "x", title: "X", body: "" })).rejects.toThrow(/works only in a project's repos/);
    f.addPR({ repo: A, number: 9 });
    await expect(impl.call("merge_pr", { ref: `${A}#9` })).rejects.toThrow(/works only in a project's repos/);
    expect(f.writes).toEqual([]);
  });

  it("in a project, keeps to the access each repo has", async () => {
    const { impl } = await connector({}, {}, { access: "push" });
    await expect(impl.call("create_pr", { head: "x", title: "X", body: "" })).rejects.toThrow(/lets its steps push in o\/app, and create_pr needs open PR/);
  });
});

describe("GitHub connector whoami", () => {
  it("gives the login the connection is signed in as, looked up once", async () => {
    const { impl } = await connector();
    expect(await impl.whoami!()).toBe("bot");
    expect(await impl.whoami!()).toBe("bot");
    expect(factoryCalls).toHaveLength(1);
  });
});

describe("GitHub connector status and token", () => {
  it("reports the login, and a rate-limit pause", async () => {
    const { impl } = await connector();
    expect(await impl.status!()).toMatchObject({ ok: true, detail: expect.stringContaining("Signed in as bot") });
    f.blocked = new Date(Date.now() + 60_000);
    expect(await impl.status!()).toMatchObject({ ok: false, detail: expect.stringMatching(/rate limit/) });
  });

  it("uses the token secret when set to, and never logs it", async () => {
    const missing = await connector({ token: "secret" });
    expect(await missing.impl.status!()).toMatchObject({ ok: false, detail: expect.stringMatching(/No "token" secret/) });
    const { impl, logs } = await connector({ token: "secret" }, { token: "s3cr3t-value" });
    f.addPR({ repo: A, number: 1 });
    await impl.call("merge_pr", { ref: `${A}#1` });
    expect(factoryCalls.at(-1)).toMatchObject({ token: "s3cr3t-value" });
    expect(logs.join("\n")).not.toContain("s3cr3t-value");
    // The default asks `gh` (through the shared client), passing no token of its own.
    await (await connector()).impl.status!();
    expect(factoryCalls.at(-1)!.token).toBeUndefined();
  });

  it("signs in as a GitHub App with its id and the appKey secret, finding the installation from the repos", async () => {
    const noId = await connector({ token: "app" }, { appKey: "k" });
    expect(await noId.impl.status!()).toMatchObject({ ok: false, detail: expect.stringMatching(/App ID/) });
    const noKey = await connector({ token: "app", appId: "123" });
    expect(await noKey.impl.status!()).toMatchObject({ ok: false, detail: expect.stringMatching(/No "appKey" secret/) });
    const { impl, logs } = await connector({ token: "app", appId: "123" }, { appKey: "PEM-SECRET" });
    expect(await impl.status!()).toMatchObject({ ok: true });
    expect(factoryCalls.at(-1)).toEqual({ apiBase: undefined, app: { appId: "123", privateKey: "PEM-SECRET", installationId: undefined, repos: [A, B] } });
    // Outside a project the app finds its installation by itself.
    await (await connector({ token: "app", appId: "123" }, { appKey: "PEM-SECRET" }, { open: true })).impl.status!();
    expect(factoryCalls.at(-1)!.app!.repos).toEqual([]);
    expect(logs.join("\n")).not.toContain("PEM-SECRET");
    expect(await impl.call("co_author", {})).toBeNull();
    f.app = "night-bot";
    expect(await impl.call("co_author", {})).toEqual({ name: "night-bot[bot]", email: "41+night-bot[bot]@users.noreply.github.com" });
    expect(() => (github.configSchema!(z as never) as z.ZodType).parse({ token: "app", appId: "abc" })).toThrow(/App ID is a number/);
  });
});

describe("GitHub connector: who wrote it", () => {
  const trustOf = async (poll: (q: unknown) => Promise<IntakeItem[]>, search: string) => (await poll({ search })).map((i) => [i.ref, i.trust!] as const);

  it("says whether the author can write, from the association, falling back to their permission; flags its own login", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["x"], author: "boss", association: "OWNER" });
    f.addIssue(A, 2, { labels: ["x"], author: "dev", association: "MEMBER" });
    f.addIssue(A, 3, { labels: ["x"], author: "friend", association: "COLLABORATOR" });
    f.addIssue(A, 4, { labels: ["x"], author: "past", association: "CONTRIBUTOR" });
    f.addIssue(A, 5, { labels: ["x"], author: "new", association: "FIRST_TIME_CONTRIBUTOR" });
    f.addIssue(A, 6, { labels: ["x"], author: "rando", association: "NONE" });
    f.addIssue(A, 7, { labels: ["x"], author: "helper[bot]", association: "NONE" });
    f.perms.set("helper[bot]", "write");
    f.addIssue(A, 8, { labels: ["x"], author: "bot", association: "NONE" });
    const got = Object.fromEntries(await trustOf(poll, "label:x"));
    expect(Object.entries(got).map(([ref, t]) => [ref.split("#")[1], t.authorTrusted])).toEqual([["1", true], ["2", true], ["3", true], ["4", false], ["5", false], ["6", false], ["7", true], ["8", true]]);
    expect(got[`${A}#8`]).toMatchObject({ self: true });
    expect(got[`${A}#1`]).toMatchObject({ self: false, association: "OWNER", author: "boss", public: true });
  });

  it("reads label events only for an author who can't write, and only for labels the search needs; caches by last update", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["needs", "other"], author: "boss", association: "OWNER" });
    f.addIssue(A, 2, { labels: ["needs", "other"], author: "rando", association: "NONE" });
    f.label(A, 2, "needs", "maintainer", new Date("2026-02-01T00:00:00Z"));
    f.label(A, 2, "other", "stranger", new Date("2026-02-02T00:00:00Z"));
    f.perms.set("maintainer", "maintain");
    f.calls.length = 0;
    const got = Object.fromEntries(await trustOf(poll, "label:needs"));
    expect(got[`${A}#1`]!.labels).toEqual([]);
    expect(got[`${A}#2`]!.labels).toEqual([{ label: "needs", by: "maintainer", at: "2026-02-01T00:00:00.000Z", trusted: true, self: false, group: 0 }]);
    expect(got[`${A}#2`]!.requiredLabels).toBe(1);
    expect(f.calls.filter((c) => c === "labelEvents")).toHaveLength(1);
    // Edits are read only once a trusted person has labelled it.
    expect(f.calls).toContain("lastEdit");
    f.calls.length = 0;
    await poll({ search: "label:needs" });
    expect(f.calls.filter((c) => c === "labelEvents" || c === "lastEdit")).toEqual([]);
    // A change to the issue (its updated_at) is read again.
    f.edit(A, 2, "changed", "rando", new Date("2026-02-03T00:00:00Z"));
    const again = Object.fromEntries(await trustOf(poll, "label:needs"));
    expect(f.calls.filter((c) => c === "labelEvents")).toHaveLength(1);
    expect(again[`${A}#2`]).toMatchObject({ editedAt: "2026-02-03T00:00:00.000Z", editedBy: "rando" });
  });

  it("makes no label or edit calls for a stranger's issue when the search needs no label, or the label has no trusted adder", async () => {
    const { poll } = await connector();
    f.addIssue(A, 2, { labels: ["needs"], author: "rando", association: "NONE" });
    f.label(A, 2, "needs", "stranger", new Date("2026-02-01T00:00:00Z"));
    f.calls.length = 0;
    expect((await trustOf(poll, "is:issue"))[0]![1].labels).toEqual([]);
    expect(f.calls).not.toContain("labelEvents");
    expect((await trustOf(poll, "label:needs"))[0]![1].labels).toMatchObject([{ by: "stranger", trusted: false }]);
    expect(f.calls).not.toContain("lastEdit");
  });

  it("hashes the text, which changes with the body, and sets no version", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["x"], body: "one" });
    const [a] = await poll({ search: "label:x" });
    f.edit(A, 1, "two", "boss");
    const [b] = await poll({ search: "label:x" });
    expect(a!.trust!.textHash).toMatch(/^[0-9a-f]{16}$/);
    expect(b!.trust!.textHash).not.toBe(a!.trust!.textHash);
    expect(a!.version).toBeUndefined();
    expect(b!.version).toBeUndefined();
  });

  it("says whether the repos searched are public, and treats one it can't read as public", async () => {
    const { impl } = await connector();
    f.addIssue(A, 1, { labels: ["x"] });
    expect((await impl.intake!.poll({ search: "label:x" }, null)).public).toBe(true);
    f.privateRepos.add(A);
    f.privateRepos.add(B);
    // Remembered for an hour: the cached answer stands.
    expect((await impl.intake!.poll({ search: "label:x" }, null)).public).toBe(true);
    const fresh = await connector();
    expect((await fresh.impl.intake!.poll({ search: "label:x" }, null)).public).toBe(false);
  });
});
