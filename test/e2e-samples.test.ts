import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import folder from "../src/connectors/folder.js";
import freshdesk from "../src/connectors/freshdesk.js";
import github from "../src/connectors/github.js";
import { secretName } from "../src/core/gateway.js";
import { setGitHubFactoryForTests } from "../src/github/client.js";
import { FakeGitHub } from "./github/fakes.js";
import { disposeHarness, fakeAi, fakeSlack, git, makeHarness, makeRepo, newSlackState, say, type SlackState } from "./helpers/e2e-harness.js";

/**
 * Every sample pipeline, end to end through the app's commands: added with example.add, started and
 * given one item. Each test checks the item stops at its Ask me with nothing written, answers it, then
 * checks the write. Slack and the AI are fakes; Freshdesk is the real connector over a local web
 * server; GitHub is the real connector over an in-memory GitHub; Folder is the real connector on a
 * scratch folder. Only Issue to PR uses real git (the Ask the bot test has the other run).
 */

let slack: SlackState;
let gh: FakeGitHub;
let servers: http.Server[] = [];

beforeEach(() => {
  slack = newSlackState();
  gh = new FakeGitHub("bot");
  setGitHubFactoryForTests(() => gh.asGitHub());
});
afterEach(async () => {
  setGitHubFactoryForTests(null);
  disposeHarness();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

/** A fake Freshdesk: one open ticket, and a record of every write. */
async function fakeHelpdesk() {
  const writes: { path: string; body: any }[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url!, "http://x");
      const json = (o: unknown, status = 200) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      if (req.method === "GET" && url.pathname === "/api/v2/search/tickets") return json({ total: 1, results: [{ id: 101, subject: "Printer won't print", description_text: "It says offline.", status: 2, priority: 1, requester_id: 9, tags: [], updated_at: "2026-06-01T08:00:00Z" }] });
      if (req.method === "GET" && /\/conversations$/.test(url.pathname)) return json([]);
      if (req.method === "POST") {
        writes.push({ path: url.pathname, body: JSON.parse(raw || "{}") });
        return json({ id: 500 + writes.length, private: JSON.parse(raw || "{}").private }, 201);
      }
      json({}, 404);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, writes };
}

const when = (day: number, h: number, m: number, s = 0) => new Date(2026, 5, day, h, m, s).getTime();

async function setup(answer: (prompt: string, kind: "ask" | "run", req: any) => unknown, start?: Date) {
  const t = makeHarness([fakeSlack(() => slack), freshdesk, github, folder, fakeAi(answer)], start);
  t.s.putConfig("project", { id: "work", name: "Work" });
  await t.call("provider.put", { config: { id: "ai", name: "AI", type: "fake-ai", config: {}, isDefault: true } });
  const put = (id: string, type: string, config: object = {}) => t.call("connector.put", { config: { id, name: id, type, config, enabled: true } });
  const asks = async () => (await t.call("ask.list")) as { needs: number; id: number; question: string; choices: string[] }[];
  /** The only open question, which must match. */
  const onlyAsk = async (re: RegExp) => {
    const open = await asks();
    expect(open.map((a) => a.question)).toEqual([expect.stringMatching(re)]);
    return open[0]!;
  };
  const answerAsk = async (a: { needs: number }, choice: string) => {
    await t.call("needs.answer", { id: a.needs, choice });
    await t.settle();
  };
  const add = async (id: string, answers: Record<string, string>) => {
    const r = await t.call("example.add", { id, answers, project: "work" });
    expect(r.answerErrors).toEqual({});
    expect(r.problems.filter((p: any) => p.level === "error")).toEqual([]);
    await t.call("pipeline.mark-reviewed", { id: r.pipeline.id });
    await t.call("pipeline.start", { id: r.pipeline.id });
    return r;
  };
  return { ...t, put, asks, onlyAsk, answerAsk, add };
}

describe("the samples, end to end", () => {
  it("Folder summarizer: a new file is summarized, and the summary is saved only after Save", async () => {
    const t = await setup((p) => (p.includes("Summarize this file") ? { summary: "- It says hello." } : {}));
    const dir = path.join(t.home, "inbox");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "x.txt"), "hello there\n");
    // The folder connector waits for a file to stop changing (settleMs); an old mtime gets past that.
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(dir, "x.txt"), old, old);
    const r = await t.add("folder-summarizer", { folder: dir });
    expect(r.connectors).toEqual(["summaries-folder"]);
    await t.settle();
    const [item] = t.s.listWork({ pipeline: "folder-summarizer" });
    expect(item!.stage).toBe("needs_you");
    const ask = await t.onlyAsk(/^Save this summary next to x\.txt\?\n\n- It says hello\./);
    // Nothing is written yet, and the summary is on the item.
    expect(fs.readdirSync(dir)).toEqual(["x.txt"]);
    expect(t.e.itemFields(t.s.work(item!.id)!).summary).toBe("- It says hello.");
    await t.answerAsk(ask, "save");
    expect(fs.readFileSync(path.join(dir, "x.txt.summary.md"), "utf8")).toBe("- It says hello.");
    expect(t.s.work(item!.id)!.stage).toBe("done");
    // The summary it wrote isn't taken in as a new file.
    await t.settle();
    expect(t.s.listWork({ pipeline: "folder-summarizer" })).toHaveLength(1);
    expect(await t.asks()).toEqual([]);
  });

  it("Support reply drafts: Send posts a public reply; Note adds a private note; neither happens before", async () => {
    const desk = await fakeHelpdesk();
    for (const choice of ["send", "note"]) {
      desk.writes.length = 0;
      const t = await setup((p) => (p.includes("Draft a friendly") ? { draft: "Hi! Please restart the printer." } : {}));
      await t.put("freshdesk", "freshdesk", { domain: "acme", baseUrl: desk.url });
      await t.e.secrets.set(secretName("connector", "freshdesk", "apiKey"), "key");
      await t.add("support-reply-drafts", { helpdesk: "freshdesk" });
      await t.settle();
      const ask = await t.onlyAsk(/^Send this as a public reply on Printer won't print, or keep it as a private note\?\n\nHi! Please restart/);
      expect(ask.choices).toEqual(["send", "note", "drop"]);
      expect(desk.writes).toEqual([]);
      await t.answerAsk(ask, choice);
      expect(t.s.listWork({ pipeline: "support-reply-drafts" })[0]!.stage).toBe("done");
      if (choice === "send") expect(desk.writes).toEqual([{ path: "/api/v2/tickets/101/reply", body: { body: "Hi! Please restart the printer." } }]);
      else expect(desk.writes).toEqual([{ path: "/api/v2/tickets/101/notes", body: { body: "Hi! Please restart the printer.", private: true } }]);
      disposeHarness();
    }
  });

  it("Request routing: it's posted to the suggested team on Send, or where the person chose instead", async () => {
    const t = await setup((p) => (p.includes("Say in one sentence what this request is about") ? { summary: "They want an invoice." } : p.includes("Which team should handle this request?") ? { choice: p.includes("invoice") ? "billing" : "other" } : {}));
    await t.put("slack", "slack");
    await t.add("request-routing", { slack: "slack", intake: "#requests", billing: "#billing", technical: "#tech", sales: "#sales" });
    slack.items = [say("1.0", "Need a copy of my invoice", "CREQ")];
    await t.settle();
    const suggested = await t.onlyAsk(/^Send 'Need a copy of my invoice' to the billing team\?\n\nThey want an invoice\.$/);
    expect(suggested.choices).toEqual(["send", "another team", "drop"]);
    await t.answerAsk(suggested, "another team");
    const ask = await t.onlyAsk(/^Where should 'Need a copy of my invoice' go\?\n\nThey want an invoice\.$/);
    expect(ask.choices).toEqual(["billing", "technical", "sales", "drop"]);
    expect(slack.posts).toEqual([]);
    expect(slack.replies).toEqual([]);
    await t.answerAsk(ask, "technical");
    expect(slack.posts).toEqual([{ channel: "#tech", text: "Request from https://slack.example.test/CREQ/1.0:\nNeed a copy of my invoice" }]);
    expect(slack.replies).toEqual([{ ref: "CREQ/1.0", text: "Passed to the technical team." }]);
    expect(t.s.listWork({ pipeline: "request-routing" })[0]!.stage).toBe("done");
    // Send takes the suggestion as it is.
    slack.items = [say("2.0", "My invoice is wrong", "CREQ")];
    await t.settle();
    await t.answerAsk(await t.onlyAsk(/to the billing team\?/), "send");
    expect(slack.posts.at(-1)).toEqual({ channel: "#billing", text: "Request from https://slack.example.test/CREQ/2.0:\nMy invoice is wrong" });
    expect(slack.replies.at(-1)).toEqual({ ref: "CREQ/2.0", text: "Passed to the billing team." });
  });

  it("Weekly digest: Friday at 16:00 makes one item, and the digest is posted only after Post", async () => {
    const t = await setup((p) => (p.includes("Read the last 7 days of #general") ? { digest: "Decided: ship Monday." } : {}), new Date(2026, 5, 5, 15, 50, 0));
    await t.put("slack", "slack");
    slack.history = [{ ts: "1.0", text: "ship monday?" }];
    await t.add("weekly-digest", { slack: "slack", source: "#general", digest: "#weekly" });
    // The first look only notes the time; 16:00 on Friday makes the item.
    t.e.tick();
    await t.e.idle();
    expect(t.s.listWork({ pipeline: "weekly-digest" })).toHaveLength(0);
    t.clock.now = when(5, 16, 0, 20);
    t.e.tick();
    await t.e.idle();
    for (let i = 0; i < 3; i++) {
      t.e.tick();
      await t.e.idle();
    }
    expect(t.s.listWork({ pipeline: "weekly-digest" })).toHaveLength(1);
    const ask = await t.onlyAsk(/^Post this digest to #weekly\?\n\nDecided: ship Monday\./);
    expect(slack.posts).toEqual([]);
    await t.answerAsk(ask, "post");
    expect(slack.posts).toEqual([{ channel: "#weekly", text: "Decided: ship Monday." }]);
    expect(t.s.listWork({ pipeline: "weekly-digest" })).toHaveLength(1);
    expect(t.s.listWork({ pipeline: "weekly-digest" })[0]!.stage).toBe("done");
  });

  it("Issue to PR: built in a real worktree, and pushed and opened only after approval", async () => {
    const t = await setup((p, _k, req) => {
      fs.writeFileSync(path.join(req.cwd, "feature.txt"), "built\n");
      return p.includes("Build what this issue asks") ? "Built the feature." : "";
    });
    const repo = makeRepo(t.home, "repo");
    gh.addIssue("org/repo", 5, { title: "Add a feature", body: "Please add it.", labels: ["ready"] });
    await t.put("github", "github");
    await t.add("issue-to-pr", { github: "github", repo: "org/repo", checkout: repo.checkout, label: "ready" });
    expect(t.s.getConfig("project", "work")!.workspace!.repos).toMatchObject([{ repo: "org/repo", path: repo.checkout }]);
    await t.settle();
    const [item] = t.s.listWork({ pipeline: "issue-to-pr" });
    expect(item!.stage).toBe("needs_you");
    const ask = await t.onlyAsk(/the change is ready on night-shift\//);
    expect(ask.choices).toEqual(["approved", "changes", "drop"]);
    // Nothing left the machine: no branch on origin, no pull request, no comment.
    expect(git(repo.origin, "branch", "--list")).not.toContain("night-shift/");
    expect(gh.prs).toHaveLength(0);
    expect(gh.comments.get("org/repo#5") ?? []).toEqual([]);
    await t.answerAsk(ask, "approved");
    expect(t.s.work(item!.id)!.stage).toBe("done");
    const branch = t.e.itemFields(t.s.work(item!.id)!).branch as string;
    expect(git(repo.origin, "show", `${branch}:feature.txt`)).toBe("built");
    expect(gh.prs.at(-1)).toMatchObject({ repo: "org/repo", headRefName: branch, title: "Add a feature" });
    expect((gh.comments.get("org/repo#5") ?? []).map((c) => c.body).join("\n")).toMatch(/Opened https:\/\/github\.com\/org\/repo\/pull\//);
  });

  it("Stuck pull requests: a weekday 09:00 schedule brings each conflicting PR once, and Nudge comments on it", async () => {
    const t = await setup(() => ({}), new Date(2026, 5, 1, 9, 0, 0));
    await t.put("github", "github");
    await t.add("stuck-prs", { code: "github", repo: "org/app-a" });
    gh.addPR({ repo: "org/app-a", number: 7, title: "Add dark mode", mergeable: "CONFLICTING" });
    gh.addPR({ repo: "org/app-a", number: 8, title: "Fine one", mergeable: "MERGEABLE" });
    // Monday 09:00 is the first look: it only notes the time.
    t.e.tick();
    await t.e.idle();
    expect(t.s.listWork({ pipeline: "stuck-prs" })).toHaveLength(0);
    // Tuesday 09:00: one item, for the conflicting PR only.
    t.clock.now = when(2, 9, 0, 30);
    t.e.tick();
    await t.e.idle();
    const items = t.s.listWork({ pipeline: "stuck-prs" });
    expect(items.map((w) => w.title)).toEqual(["Conflicts: Add dark mode"]);
    t.e.tick();
    await t.e.idle();
    const ask = await t.onlyAsk(/has merge conflicts/);
    expect(ask.choices).toEqual(["nudge", "close", "leave"]);
    expect(gh.comments.get("org/app-a#7") ?? []).toEqual([]);
    await t.call("needs.answer", { id: ask.needs, choice: "nudge" });
    for (let i = 0; i < 3; i++) {
      t.e.tick();
      await t.e.idle();
    }
    expect(t.s.work(items[0]!.id)!.stage).toBe("done");
    expect((gh.comments.get("org/app-a#7") ?? []).map((c) => c.body)).toEqual(["This has merge conflicts with the base branch. Could you take a look?"]);
    // Wednesday: still conflicting, but within the day's cooldown of the last one: no new item.
    t.clock.now = when(3, 8, 59, 0);
    t.e.tick();
    await t.e.idle();
    expect(t.s.listWork({ pipeline: "stuck-prs" })).toHaveLength(1);
  });
});
