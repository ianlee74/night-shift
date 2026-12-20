import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import github from "../src/connectors/github.js";
import { Engine, replyChoice } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { checkPipeline } from "../src/core/validate.js";
import { setGitHubFactoryForTests } from "../src/github/client.js";
import { FakeGitHub } from "./github/fakes.js";

/**
 * An Ask me that also asks on the GitHub issue: it is answered by a comment from someone who can
 * write to the repo, or in the app, whose answer is then posted on the issue. The real GitHub
 * connector over an in-memory GitHub signed in as the owner, as with `gh`.
 */

const R = "o/app";
let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  setGitHubFactoryForTests(null);
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

async function asked(outputs: string[] = ["answered"], o: { onSource?: boolean; private?: boolean; before?(f: FakeGitHub): void } = {}) {
  const f = new FakeGitHub("owner");
  f.perms.set("helper", "write");
  f.perms.set("reader", "read");
  f.perms.set("triager", "triage");
  f.perms.set("helper[bot]", "write");
  if (o.private) f.privateRepos.add(R);
  o.before?.(f);
  setGitHubFactoryForTests(() => f.asGitHub());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-ask-source-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: new Date(2026, 5, 1, 9, 0, 0).getTime() };
  f.clock = () => new Date(clock.now);
  const reg = new Registry();
  reg.register(github);
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "gh", name: "GitHub", type: "github", config: { token: "gh" }, enabled: true });
  s.putConfig("pipeline", {
    id: "p",
    name: "P",
    running: true,
    retries: [],
    triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: `repo:${R} label:go` }, intervalSec: 60 }],
    steps: [{ id: "q", name: "Which one?", kind: "ask", question: "A or B for {{title}}?", outputs, onSource: o.onSource ?? true }],
    edges: [{ from: "in", to: "q" }],
  } as never);
  f.addIssue(R, 1, { labels: ["go"], author: "owner", association: "OWNER" });
  const settle = async (ms = 61_000, rounds = 2) => {
    for (let i = 0; i < rounds; i++) {
      clock.now += ms;
      e.tick();
      await e.idle();
    }
  };
  await settle(61_000, 4);
  const w = () => s.listWork({ limit: 10 })[0]!;
  const comments = () => (f.comments.get(`${R}#1`) ?? []).map((c) => c.body);
  const say = (by: string, text: string, association = "COLLABORATOR") => f.comment(R, 1, text, by, new Date(clock.now), association);
  const need = () => s.listNeeds({ workId: w().id })[0]!;
  const timeline = () => s.timeline(w().id).map((x) => x.text).join("\n");
  return { f, e, s, clock, settle, w, comments, say, need, timeline };
}

describe("a question also asked on the issue", () => {
  it("waits in Needs you and is posted once, with how to answer", async () => {
    const t = await asked(["A", "B"]);
    await t.settle(61_000, 4);
    expect(t.w().stage).toBe("needs_you");
    expect(t.comments()).toHaveLength(1);
    expect(t.comments()[0]).toMatch(/A or B for .*\?/);
    expect(t.comments()[0]).toContain("- **A**\n- **B**");
    expect(t.e.askDetails(t.need().id)!.source).toMatchObject({ ref: `${R}#1`, error: null });
  });

  it("is only asked here without onSource", async () => {
    const t = await asked(["A", "B"], { onSource: false });
    expect(t.w().stage).toBe("needs_you");
    expect(t.comments()).toEqual([]);
  });

  it("takes a comment by someone else who can write to the repo, whole, as the note", async () => {
    const t = await asked();
    t.say("helper", "Use B, it's smaller.");
    await t.settle();
    expect(t.w().stage).toBe("done");
    expect(t.e.itemFields(t.s.work(t.w().id)!)).toMatchObject({ feedback: "Use B, it's smaller." });
    expect(t.timeline()).toContain(`helper answered Which one? on ${R}#1: answered`);
    // It's on the issue already: not posted again.
    expect(t.comments()).toHaveLength(2);
  });

  it("takes the owner's own comment, though Night Shift signs in as them", async () => {
    const t = await asked();
    t.say("owner", "B", "OWNER");
    await t.settle();
    expect(t.w().stage).toBe("done");
  });

  it.each([
    ["a stranger", "rando", "NONE"],
    ["a past contributor", "contrib", "CONTRIBUTOR"],
    ["a collaborator who can only read", "reader", "COLLABORATOR"],
    ["an organization member who can only read", "reader", "MEMBER"],
    ["someone with triage access", "triager", "COLLABORATOR"],
    ["a bot with write access", "helper[bot]", "NONE"],
  ])("never takes one by %s, on a public or a private repo", async (_who, login, association) => {
    for (const priv of [false, true]) {
      const t = await asked(["answered"], { private: priv });
      t.say(login, "Do it my way", association);
      await t.settle();
      expect(t.w().stage).toBe("needs_you");
      expect(t.timeline()).not.toContain("my way");
    }
  });

  it("never takes Night Shift's own comments, from this item or another", async () => {
    const t = await asked();
    const impl = { worker: { id: "x", name: "x", grants: [{ connector: "gh", access: "write" as const }] }, workId: t.w().id, pipeline: "p" };
    await t.e.gateway.call(impl, "gh", "comment", { ref: `${R}#1`, body: "Built." });
    t.say("owner", "<!-- sdlc:intent -->\nWritten by another PC", "OWNER");
    await t.settle();
    expect(t.w().stage).toBe("needs_you");
  });

  it("doesn't take a comment from before the question", async () => {
    const t = await asked(["answered"], { before: (f) => void f.comment(R, 1, "Earlier talk", "owner", new Date(0), "OWNER") });
    await t.settle();
    expect(t.w().stage).toBe("needs_you");
  });

  it("with several choices, waits for a reply that starts with one", async () => {
    const t = await asked(["try again", "leave it"]);
    t.say("helper", "What happened here?");
    await t.settle();
    expect(t.w().stage).toBe("needs_you");
    expect(t.timeline().match(/helper commented on .* without choosing/g)).toHaveLength(1);
    t.say("helper", "**Try again**, the token is fixed");
    await t.settle();
    expect(t.w().stage).toBe("done");
    expect(t.timeline()).toContain("try again (the token is fixed)");
  });

  it("posts an answer given in the app on the issue, with its note, once", async () => {
    const t = await asked(["A", "B"]);
    t.e.answer(t.need().id, { choice: "B", text: "It's smaller." });
    await t.settle(61_000, 4);
    expect(t.comments()).toHaveLength(2);
    expect(t.comments()[1]).toContain("Answered in Night Shift: **B**\n\nIt's smaller.");
  });

  it("cancelling the item keeps the question on the issue", async () => {
    const t = await asked();
    await t.e.cancel(t.w().id);
    await t.settle();
    expect(t.w().stage).toBe("cancelled");
    expect(t.comments()).toHaveLength(1);
  });

  it("answered in the app before it could be posted: the issue gets both, in order", async () => {
    const t = await asked(["A", "B"], {
      before: (f) => {
        const gh = f.asGitHub.bind(f);
        f.asGitHub = () => ({ ...gh(), postComment: async (...a: [string, number, string]) => (f.blocked ? Promise.reject(new Error("GitHub is down")) : gh().postComment(...a)) });
        f.blocked = new Date();
      },
    });
    expect(t.comments()).toEqual([]);
    expect(t.timeline().match(/Couldn't ask on/g)).toHaveLength(1);
    t.e.answer(t.need().id, { choice: "A" });
    t.f.blocked = null;
    await t.settle(301_000);
    expect(t.comments()[0]).toContain("A or B");
    expect(t.comments()[1]).toContain("**A**");
  });

  it("a permission that can't be read is asked again, not taken as a no or a yes", async () => {
    const t = await asked(["answered"], {
      before: (f) => {
        const gh = f.asGitHub.bind(f);
        f.asGitHub = () => ({ ...gh(), permission: async (r: string, l: string) => (f.failPriorities ? Promise.reject(new Error("GitHub 502")) : gh().permission(r, l)) });
      },
    });
    t.f.failPriorities = true;
    t.say("helper", "B");
    await t.settle();
    expect(t.w().stage).toBe("needs_you");
    t.f.failPriorities = false;
    await t.settle(301_000);
    expect(t.w().stage).toBe("done");
  });

  it("a reply doesn't set a stopped pipeline going; it is read once it runs again", async () => {
    const t = await asked();
    t.e.setRunning("p", false);
    t.say("helper", "B");
    await t.settle();
    expect(t.w().stage).toBe("needs_you");
    t.e.setRunning("p", true);
    await t.settle();
    expect(t.w().stage).toBe("done");
  });
});

describe("the choice a reply makes", () => {
  const two = ["try again", "leave it"];
  it.each([
    ["try again", "try again", ""],
    ["Leave it.", "leave it", ""],
    ["- **try again**\nFixed the token", "try again", "Fixed the token"],
    ["try again - fixed", "try again", "fixed"],
    ["try again?", null, "try again?"],
    ["leave items open", null, "leave items open"],
    ["Please try again", null, "Please try again"],
  ])("%j", (text, choice, note) => {
    expect(replyChoice(text, two)).toEqual({ choice, text: note });
  });
  it("prefers the longer of two choices, and takes anything when there's one", () => {
    expect(replyChoice("yes, later: soon", ["yes", "yes, later"])).toEqual({ choice: "yes, later", text: "soon" });
    expect(replyChoice("whatever", ["answered"])).toEqual({ choice: "answered", text: "whatever" });
    expect(replyChoice("  ", ["answered"]).choice).toBeNull();
  });
});

describe("checking a pipeline", () => {
  it("needs every trigger that reaches it to take answers", () => {
    const p = (connector: string) =>
      PipelineConfig.parse({ id: "p", name: "P", triggers: [{ id: "in", kind: "connector", connector, query: {} }], steps: [{ id: "q", name: "Q", kind: "ask", question: "?", outputs: ["ok"], onSource: true }], edges: [{ from: "in", to: "q" }] });
    const ctx = { connectors: new Map([["gh", { type: "github", replyable: true, answerable: true, trigger: true }], ["mail", { type: "email", replyable: true, trigger: true }]]), functions: new Map() };
    const errors = (c: string) => checkPipeline(p(c), ctx).filter((x) => x.level === "error").map((x) => x.message);
    expect(errors("gh")).toEqual([]);
    expect(errors("mail").join()).toMatch(/also asks on the source/);
  });
});
