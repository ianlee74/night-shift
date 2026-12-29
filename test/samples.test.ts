import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import discord from "../src/connectors/discord.js";
import folder from "../src/connectors/folder.js";
import freshdesk from "../src/connectors/freshdesk.js";
import github from "../src/connectors/github.js";
import { fillSample, parseGroups, parseSample, SAMPLE_GROUPS, SAMPLES } from "../src/core/samples.js";
import { SAMPLE_FILES } from "../src/core/samples.generated.js";
import { secretProblems } from "../src/host/designer.js";
import { generate, versions } from "../scripts/samples.js";
import { answersFor } from "./helpers/sample-answers.js";
import { disposeHarness, fakeAi, fakeSlack, makeHarness, makeRepo, newSlackState } from "./helpers/e2e-harness.js";

const dir = path.join(import.meta.dirname, "..", "samples");
const none = { pipelineTaken: () => false, connectorTaken: () => false };

/** Every string in a parsed document, with the key path it sits at. */
function strings(v: unknown, at = ""): { at: string; s: string }[] {
  if (typeof v === "string") return [{ at, s: v }];
  if (Array.isArray(v)) return v.flatMap((x, i) => strings(x, `${at}[${i}]`));
  if (v && typeof v === "object") return Object.entries(v).flatMap(([k, x]) => strings(x, at ? `${at}.${k}` : k));
  return [];
}
const withoutMeta = (doc: any) => {
  const { sample: _s, ...rest } = doc;
  return rest;
};

/**
 * Samples that act without an Ask me: Folder organizer moves clear matches itself, and the SDLC set
 * runs issues to merged pull requests on its own, held by labels (review:*) and asking only when stuck.
 * Status chatbot answers questions as they come: it only reads, and its only writes are the reply and 👀 on the question until then.
 */
const UNATTENDED = new Set(["folder-organizer", "status-chatbot", "sdlc-intent", "sdlc-spec", "sdlc-build", "sdlc-mergeable", "sdlc-reset", "sdlc-close-split", "sdlc-release"]);

describe("the sample files", () => {
  it("are bundled into samples.generated.ts", () => {
    expect(fs.readFileSync(path.join(import.meta.dirname, "..", "src", "core", "samples.generated.ts"), "utf8").replace(/\r\n/g, "\n")).toBe(generate());
    expect(SAMPLE_FILES.map((f) => f.id)).toEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".yaml")).map((f) => f.replace(/\.yaml$/, "")).sort());
  });

  it("ships the sixteen samples, with Ask the bot last as the advanced one", () => {
    expect(SAMPLES.map((s) => s.id)).toEqual([
      "folder-summarizer",
      "folder-organizer",
      "support-reply-drafts",
      "status-chatbot",
      "request-routing",
      "weekly-digest",
      "issue-to-pr",
      "stuck-prs",
      "sdlc-intent",
      "sdlc-spec",
      "sdlc-build",
      "sdlc-mergeable",
      "sdlc-reset",
      "sdlc-close-split",
      "sdlc-release",
      "ask-the-bot",
    ]);
    expect(SAMPLES.filter((s) => s.advanced).map((s) => s.id)).toEqual(["ask-the-bot"]);
  });

  it("each parse, with its id equal to its file name and its pipeline's id, and complete metadata", () => {
    for (const f of SAMPLE_FILES) {
      const s = parseSample(f.id, f.text);
      expect(s.doc.pipelines).toHaveLength(1);
      expect(s.doc.pipelines[0].id).toBe(f.id);
      expect(s.doc.pipelines[0].name).toBe(s.title);
      expect(s.title && s.description && s.team).toBeTruthy();
      for (const i of s.inputs) expect(i.label && i.help, `${f.id}/${i.id}`).toBeTruthy();
    }
    expect(() => parseSample("x", "nightShift: 3\npipelines: []\n")).toThrow(/samples\/x\.yaml/);
    expect(() => parseSample("x", "nightShift: 3\nsample: {title: T, summary: S}\npipelines: [{id: x}]\n")).toThrow(/samples\/x\.yaml: sample\.description/);
    expect(() => parseSample("x", `nightShift: 3\nsample: {title: T, summary: ${"long ".repeat(30)}}\npipelines: [{id: x}]\n`)).toThrow(/sample\.summary must be at most 100/);
  });

  it("need a whole-number sample.version, 1 or more", () => {
    const f = SAMPLE_FILES.find((x) => x.id === "folder-summarizer")!;
    expect(() => parseSample(f.id, f.text.replace(/^ {2}version: 1\n/m, ""))).toThrow(/samples\/folder-summarizer\.yaml: sample\.version must be a whole number, 1 or more/);
    expect(() => parseSample(f.id, f.text.replace(/^ {2}version: 1$/m, "  version: 1.5"))).toThrow(/sample\.version must be a whole number/);
    expect(() => parseSample(f.id, f.text.replace(/^ {2}version: 1$/m, "  version: 0"))).toThrow(/sample\.version must be a whole number/);
    expect(parseSample(f.id, f.text).version).toBe(1);
  });

  it("have a samples/versions.json that is up to date", () => {
    const { text, problems } = versions();
    expect(problems).toEqual([]);
    expect(fs.readFileSync(path.join(dir, "versions.json"), "utf8").replace(/\r\n/g, "\n")).toBe(text);
  });

  it("work out what they need from the pipeline", () => {
    const needs = Object.fromEntries(SAMPLES.map((s) => [s.id, s.needs]));
    expect(needs["folder-summarizer"]).toEqual(["An AI provider", "A folder"]);
    // Its only AI step is a Decision Maker, which needs a provider too.
    expect(needs["folder-organizer"]).toEqual(["An AI provider", "A folder"]);
    expect(needs["request-routing"]).toEqual(["An AI provider", "A Slack connection"]);
    expect(needs["stuck-prs"]).toEqual(["A GitHub or Azure DevOps connection"]);
    expect(needs["weekly-digest"]).toEqual(["An AI provider", "A Slack connection"]);
    expect(needs["issue-to-pr"]).toEqual(["An AI provider", "A GitHub connection", "A repo with its local checkout", "Labels on the repo"]);
  });

  it("use ${x} only for declared questions, ask only what they use, and leave none once filled", () => {
    for (const s of SAMPLES) {
      const used = new Set<string>();
      for (const { s: text } of strings(withoutMeta(s.doc))) for (const m of text.matchAll(/\$\{([^}]*)\}/g)) used.add(m[1]!);
      const declared = s.inputs.map((i) => i.id);
      for (const u of used) expect(declared, `${s.id}: \${${u}}`).toContain(u);
      // A checkout isn't written into the pipeline: it goes into the project, beside its repo.
      for (const i of s.inputs) expect(i.kind === "checkout" || used.has(i.id), `${s.id}: ${i.id} is never used`).toBe(true);
      const filled = fillSample(s, answersFor(s), none);
      expect(filled.errors, s.id).toEqual({});
      expect(JSON.stringify(filled.doc), s.id).not.toContain("${");
      expect(filled.doc.sample).toBeUndefined();
    }
  });

  it("hard-code no connection, repo, channel or path", () => {
    for (const s of SAMPLES) {
      const own = new Set<string>((s.doc.connectors ?? []).map((c: { id: string }) => c.id));
      const p = s.doc.pipelines[0];
      const ok = (id: unknown) => typeof id === "string" && (/^\$\{[^}]+\}$/.test(id) || own.has(id));
      // A repo may also be the item's own (`{data.repo}`), so the pipeline works in any repo it is pointed at.
      const okRepo = (r: unknown) => ok(r) || r === "{{data.repo}}";
      for (const t of p.triggers) if (t.connector) expect(ok(t.connector), `${s.id}: trigger ${t.id}`).toBe(true);
      for (const st of p.steps) {
        if (st.connector) expect(ok(st.connector), `${s.id}: ${st.id}`).toBe(true);
        for (const g of st.grants ?? []) expect(ok(g.connector), `${s.id}: ${st.id} grant`).toBe(true);
        if (st.workspace?.connector) expect(ok(st.workspace.connector), `${s.id}: ${st.id} workspace`).toBe(true);
        if (st.workspace?.repo) expect(okRepo(st.workspace.repo), `${s.id}: ${st.id} repo`).toBe(true);
        if (st.input?.repo) expect(okRepo(st.input.repo), `${s.id}: ${st.id} input.repo`).toBe(true);
        if (typeof st.input?.channel === "string") expect(ok(st.input.channel), `${s.id}: ${st.id} channel`).toBe(true);
      }
      for (const t of p.triggers) for (const ch of t.query?.channels ?? []) expect(ok(ch), `${s.id}: channel ${ch}`).toBe(true);
      for (const t of p.triggers) if (t.input?.repo) expect(ok(t.input.repo), `${s.id}: trigger repo`).toBe(true);
      for (const { at, s: text } of strings(withoutMeta(s.doc))) {
        for (const m of text.matchAll(/repo:(\S+)/g)) expect(m[1]!.startsWith("${"), `${s.id}: ${at}`).toBe(true);
        expect(text, `${s.id}: ${at}`).not.toMatch(/\borg\/app-|\bC:\\|\/home\//);
      }
    }
  });

  it("give every trigger and step a description of 60 to 500 characters, with no ${…} placeholder", () => {
    for (const s of SAMPLES)
      for (const st of [...s.doc.pipelines[0].triggers, ...s.doc.pipelines[0].steps]) {
        const d = (st as any).description;
        expect(typeof d, `${s.id}: ${st.id}`).toBe("string");
        expect(d.length, `${s.id}: ${st.id}`).toBeGreaterThanOrEqual(60);
        expect(d.length, `${s.id}: ${st.id}`).toBeLessThanOrEqual(500);
        expect(d, `${s.id}: ${st.id}`).not.toContain("${");
      }
  });

  it("put an Ask me before every action, on every path from every trigger", () => {
    for (const s of SAMPLES) {
      const p = s.doc.pipelines[0];
      const kind = new Map<string, string>(p.steps.map((st: any) => [st.id, st.kind]));
      const seen = new Set<string>();
      const walk = (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        if (kind.get(id) === "ask") return;
        if (!UNATTENDED.has(s.id)) expect(kind.get(id), `${s.id}: ${id} is reached without an Ask me`).not.toBe("action");
        for (const e of p.edges) if (e.from === id) walk(e.to);
      };
      for (const t of p.triggers) for (const e of p.edges) if (e.from === t.id) walk(e.to);
      for (const st of p.steps) expect(typeof st.x === "number" && typeof st.y === "number", `${s.id}: ${st.id} has a place`).toBe(true);
      for (const t of p.triggers) expect(typeof t.x === "number" && typeof t.y === "number", `${s.id}: ${t.id} has a place`).toBe(true);
      expect(JSON.stringify(p), s.id).not.toContain("untrusted");
    }
  });

  it("the organizer uses AI for top-level files and asks when uncertain", () => {
    const p = SAMPLES.find((s) => s.id === "folder-organizer")!.doc.pipelines[0];
    expect(p.triggers[0].query?.include).toEqual(["*"]);
    const sort = p.steps.find((s: any) => s.id === "sort")!;
    expect(sort.method).toBe("decider");
    expect(sort.outputs).toEqual(["documents", "spreadsheets", "notes", "uncertain"]);
    expect(p.edges).toContainEqual({ from: "sort", output: "uncertain", to: "ask" });
    for (const step of p.steps.filter((s: any) => s.kind === "action")) {
      expect(step.connector).toBe("organizer-folder");
      expect(step.tool).toBe("move");
      expect(step.input?.from).toBe("{{data.path}}");
      expect(step.input?.to).toMatch(/^(Documents|Spreadsheets|Notes)\/\{\{data\.path\}\}$/);
      expect(step.input?.overwrite).toBe(false);
    }
  });

  it("contain no secrets", () => {
    for (const s of SAMPLES) expect(secretProblems(s.yaml), s.id).toEqual([]);
  });
});

describe("fillSample", () => {
  const folderSample = SAMPLES.find((s) => s.id === "folder-summarizer")!;

  it("keeps a whole-value placeholder's type, and fills one inside a string", () => {
    const f = fillSample(folderSample, { folder: "C:\\Users\\you\\Docs: 1" }, none);
    expect(f.doc.connectors[0].config.dir).toBe("C:\\Users\\you\\Docs: 1");
    const digest = fillSample(SAMPLES.find((s) => s.id === "weekly-digest")!, { slack: "slack", source: "#general", digest: "#weekly" }, none);
    expect(digest.doc.pipelines[0].steps[0].prompt).toContain("Read the last 7 days of #general");
  });

  it("gives the pipeline and its own connections ids that aren't taken, and rewrites every reference", () => {
    const f = fillSample(folderSample, { folder: path.resolve("x") }, { pipelineTaken: (id) => id === "folder-summarizer", connectorTaken: (id) => id === "summaries-folder" });
    expect(f.pipelineId).toBe("folder-summarizer-2");
    expect(f.connectorIds).toEqual(["summaries-folder-2"]);
    const p = f.doc.pipelines[0];
    expect(p.triggers[0].connector).toBe("summaries-folder-2");
    expect(p.steps[0].grants[0].connector).toBe("summaries-folder-2");
    expect(p.steps.find((s: any) => s.id === "write-summary").connector).toBe("summaries-folder-2");
  });

  it("says what's wrong with each answer", () => {
    const e = fillSample(folderSample, { folder: "relative/path" }, none).errors;
    expect(e.folder).toMatch(/full path/);
    expect(fillSample(folderSample, {}, none).errors.folder).toMatch(/needed/);
    const routing = SAMPLES.find((s) => s.id === "request-routing")!;
    expect(fillSample(routing, { ...answersFor(routing), intake: "no hash" }, none).errors.intake).toMatch(/#name/);
    const pr = SAMPLES.find((s) => s.id === "issue-to-pr")!;
    expect(fillSample(pr, { ...answersFor(pr), repo: "justname" }, none).errors.repo).toMatch(/owner\/name/);
    // A text question with a default needs no answer.
    expect(fillSample(pr, { ...answersFor(pr), label: "" }, none).doc.pipelines[0].triggers[0].query.search).toBe(`repo:org/repo label:ready is:open`);
  });

  it("leaves a setting out when the optional question it holds is left empty", () => {
    const s = SAMPLES.find((x) => x.id === "sdlc-release")!;
    const input = (channel: string) => {
      const r = fillSample(s, { ...answersFor(s), channel }, { pipelineTaken: () => false, connectorTaken: () => false });
      expect(r.errors).toEqual({});
      return r.doc.pipelines[0].steps.find((x: { id: string }) => x.id === "send-post").input;
    };
    expect(input("")).toEqual({ text: "{{result}}" });
    expect(input("#releases")).toEqual({ channel: "#releases", text: "{{result}}" });
  });
});

describe("example.add", () => {
  let slack = newSlackState();
  beforeEach(() => {
    slack = newSlackState();
  });
  afterEach(disposeHarness);

  async function setup() {
    const t = makeHarness([fakeSlack(() => slack), freshdesk, github, discord, folder, fakeAi(() => ({}))]);
    await t.call("connector.put", { config: { id: "slack", name: "Slack", type: "slack", config: {}, enabled: true } });
    await t.call("connector.put", { config: { id: "freshdesk", name: "Freshdesk", type: "freshdesk", config: { domain: "acme", baseUrl: "http://127.0.0.1:9" }, enabled: true } });
    await t.call("connector.put", { config: { id: "github", name: "GitHub", type: "github", config: {}, enabled: true } });
    await t.call("connector.put", { config: { id: "discord", name: "Discord", type: "discord", config: {}, enabled: true } });
    await t.call("provider.put", { config: { id: "ai", name: "AI", type: "fake-ai", config: {}, isDefault: true } });
    const repo = makeRepo(t.home, "app");
    const watched = path.join(t.home, "inbox");
    fs.mkdirSync(watched);
    const answers = (id: string): Record<string, string> => {
      const s = SAMPLES.find((x) => x.id === id)!;
      const a = answersFor(s, t.home);
      for (const i of s.inputs) {
        if (i.kind === "checkout") a[i.id] = repo.checkout;
        if (i.kind === "folder") a[i.id] = watched;
        if (i.kind === "connection" && i.types?.[0] === "freshdesk") a[i.id] = "freshdesk";
      }
      return a;
    };
    return { ...t, repo, watched, answers };
  }

  it("adds every sample with no errors and no warnings, to a project that holds its repo", async () => {
    const t = await setup();
    for (const s of SAMPLES) {
      const a = t.answers(s.id);
      // A project with a boundary around the repos the sample asks for, and every connection.
      const repos = s.inputs.filter((i) => i.kind === "repo").map((i) => ({ connector: "github", repo: a[i.id]!, access: "merge", ...(s.inputs.some((c) => c.kind === "checkout" && c.repo === i.id) ? { path: t.repo.checkout } : {}) }));
      const id = `p-${s.id}`;
      await t.call("project.put", { config: { id, name: id, workspace: { repos, connectors: ["slack", "freshdesk", "github", "discord"], worktrees: { where: "data" } } } });
      const r = await t.call("example.add", { id: s.id, answers: a, project: id, dryRun: true });
      expect(r.answerErrors, s.id).toEqual({});
      expect(r.problems, s.id).toEqual([]);
      expect(r.pipeline.yaml).not.toContain("${");
      expect(t.s.getConfig("pipeline", s.id), "a dry run saves nothing").toBeUndefined();
    }
  });

  it("adds it marked not reviewed, until Mark reviewed (#274)", async () => {
    const t = await setup();
    t.s.putConfig("project", { id: "p", name: "P" });
    await t.call("example.add", { id: "folder-summarizer", answers: { folder: t.watched }, project: "p" });
    expect(t.s.getConfig("pipeline", "folder-summarizer")).toMatchObject({ running: false, unreviewed: true });
    expect((await t.call("pipeline.overview", {})).find((r: { id: string }) => r.id === "folder-summarizer")).toMatchObject({ unreviewed: true });
    // It can't start until it is marked reviewed.
    await expect(t.call("pipeline.start", { id: "folder-summarizer" })).rejects.toThrow(/Not reviewed/);
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.running).toBe(false);
    // Nor does a save turn it on.
    await t.call("pipeline.put", { config: { ...t.s.getConfig("pipeline", "folder-summarizer")!, running: true } });
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.running).toBe(false);
    // A save keeps it: only Mark reviewed clears it.
    const before = t.s.getConfig("pipeline", "folder-summarizer")!;
    await t.call("pipeline.put", { config: { ...before, unreviewed: undefined, name: "Renamed" } });
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.unreviewed).toBe(true);
    await t.call("pipeline.mark-reviewed", { id: "folder-summarizer" });
    await t.call("pipeline.start", { id: "folder-summarizer" });
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.running).toBe(true);
    await t.call("pipeline.stop", { id: "folder-summarizer" });
    // A stale draft saved afterwards doesn't bring it back.
    await t.call("pipeline.put", { config: before });
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.unreviewed).toBeUndefined();
    expect((await t.call("pipeline.overview", {})).find((r: { id: string }) => r.id === "folder-summarizer").unreviewed).toBeUndefined();
  });

  it("adds a sample twice: new ids, and the second folder summarizer watches the second folder", async () => {
    const t = await setup();
    t.s.putConfig("project", { id: "p", name: "P" });
    const second = path.join(t.home, "inbox2");
    fs.mkdirSync(second);
    const a = await t.call("example.add", { id: "folder-summarizer", answers: { folder: t.watched }, project: "p" });
    const b = await t.call("example.add", { id: "folder-summarizer", answers: { folder: second }, project: "p" });
    expect([a.pipeline.id, b.pipeline.id]).toEqual(["folder-summarizer", "folder-summarizer-2"]);
    expect(a.connectors).toEqual(["summaries-folder"]);
    expect(b.connectors).toEqual(["summaries-folder-2"]);
    expect(t.s.getConfig("connector", "summaries-folder")!.config).toMatchObject({ dir: t.watched });
    expect(t.s.getConfig("connector", "summaries-folder-2")!.config).toMatchObject({ dir: second });
    expect(t.s.getConfig("pipeline", "folder-summarizer-2")!.triggers[0]!.connector).toBe("summaries-folder-2");
    expect(t.s.getConfig("pipeline", "folder-summarizer-2")!.running).toBe(false);
  });

  it("changes the project: a boundary gains the repo and connections and keeps higher access", async () => {
    const t = await setup();
    await t.call("project.put", { config: { id: "p", name: "P", workspace: { repos: [{ connector: "github", repo: "org/repo", access: "merge" }], connectors: [], worktrees: { where: "data" } } } });
    const a = { ...t.answers("issue-to-pr"), repo: "org/repo" };
    const r = await t.call("example.add", { id: "issue-to-pr", answers: a, project: "p" });
    expect(r.projectChange).toMatchObject({ boundary: "kept", repos: [{ connector: "github", repo: "org/repo", path: t.repo.checkout }] });
    const ws = t.s.getConfig("project", "p")!.workspace!;
    expect(ws.repos).toMatchObject([{ repo: "org/repo", access: "merge", path: t.repo.checkout }]);
    // A folder connection made with the sample joins the boundary.
    const f = await t.call("example.add", { id: "folder-summarizer", answers: { folder: t.watched }, project: "p" });
    expect(f.projectChange).toMatchObject({ boundary: "kept", connectors: ["summaries-folder"] });
    expect(t.s.getConfig("project", "p")!.workspace!.connectors).toContain("summaries-folder");
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.project).toBe("p");
  });

  it("gives a project with no boundary one only when the sample needs a repo with its checkout", async () => {
    const t = await setup();
    t.s.putConfig("project", { id: "p", name: "P" });
    const stuck = await t.call("example.add", { id: "stuck-prs", answers: t.answers("stuck-prs"), project: "p" });
    expect(stuck.projectChange).toBeNull();
    expect(t.s.getConfig("project", "p")!.workspace).toBeUndefined();
    const r = await t.call("example.add", { id: "issue-to-pr", answers: t.answers("issue-to-pr"), project: "p" });
    expect(r.projectChange).toMatchObject({ boundary: "added" });
    const ws = t.s.getConfig("project", "p")!.workspace!;
    expect(ws.repos).toMatchObject([{ connector: "github", repo: "org/repo", access: "pr", path: t.repo.checkout }]);
    expect(ws.connectors).toContain("github");
    expect(await t.call("pipeline.check", { id: "issue-to-pr" })).toEqual([]);
  });

  it("makes a named project only when it's really added", async () => {
    const t = await setup();
    const dry = await t.call("example.add", { id: "folder-summarizer", answers: { folder: t.watched }, project: { name: "My pipelines" }, dryRun: true });
    expect(dry.pipeline.id).toBe("folder-summarizer");
    expect(t.s.listConfig("project")).toEqual([]);
    expect(t.s.listConfig("connector").map((c) => c.id).sort()).toEqual(["discord", "freshdesk", "github", "slack"]);
    await t.call("example.add", { id: "folder-summarizer", answers: { folder: t.watched }, project: { name: "My pipelines" } });
    expect(t.s.getConfig("project", "my-pipelines")).toMatchObject({ name: "My pipelines" });
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.project).toBe("my-pipelines");
  });

  it("reports answers that are missing or wrong, and makes nothing", async () => {
    const t = await setup();
    t.s.putConfig("project", { id: "p", name: "P" });
    const missing = await t.call("example.add", { id: "folder-summarizer", answers: {}, project: "p" });
    expect(missing.answerErrors.folder).toMatch(/needed/);
    const rel = await t.call("example.add", { id: "folder-summarizer", answers: { folder: "inbox" }, project: "p" });
    expect(rel.answerErrors.folder).toMatch(/full path/);
    const gone = await t.call("example.add", { id: "folder-summarizer", answers: { folder: path.join(t.home, "nope") }, project: "p" });
    expect(gone.answerErrors.folder).toMatch(/doesn't exist/);
    const plain = path.join(t.home, "plain");
    fs.mkdirSync(plain);
    const notGit = await t.call("example.add", { id: "issue-to-pr", answers: { ...t.answers("issue-to-pr"), checkout: plain }, project: "p" });
    expect(notGit.answerErrors.checkout).toMatch(/git checkout/);
    const noConn = await t.call("example.add", { id: "request-routing", answers: { ...t.answers("request-routing"), slack: "github" }, project: "p" });
    expect(noConn.answerErrors.slack).toMatch(/isn't a Fake Slack connection/);
    expect(t.s.listConfig("pipeline")).toEqual([]);
    expect(t.s.listConfig("connector").map((c) => c.id).sort()).toEqual(["discord", "freshdesk", "github", "slack"]);
    await expect(t.call("example.add", { id: "nope", answers: {}, project: "p" })).rejects.toThrow(/No sample/);
  });

  it("lists every sample with its questions and needs", async () => {
    const t = await setup();
    const list = await t.call("example.list");
    expect(list.map((x: any) => x.id)).toEqual(SAMPLES.map((s) => s.id));
    expect(list[0]).toMatchObject({ id: "folder-summarizer", team: "everyone", advanced: false, needs: ["An AI provider", "A folder"] });
    expect(list[0].inputs[0]).toMatchObject({ id: "folder", kind: "folder" });
  });

  it("has one connection input for every \"… connection\" need", () => {
    for (const s of SAMPLES) {
      const needs = s.needs.filter((n) => n.endsWith(" connection")).length;
      expect(needs, s.id).toBe(s.inputs.filter((i) => i.kind === "connection").length);
    }
  });
});

describe("sample groups (#274)", () => {
  it("the SDLC group holds the seven SDLC samples, in order, with a guide", () => {
    const sdlc = SAMPLE_GROUPS.find((g) => g.id === "sdlc")!;
    expect(sdlc.members).toEqual(["sdlc-intent", "sdlc-spec", "sdlc-build", "sdlc-mergeable", "sdlc-reset", "sdlc-close-split", "sdlc-release"]);
    expect(sdlc.team).toBe("development");
    expect(sdlc.guide).toMatch(/SDLC 1/);
  });

  it("SDLC Reset clears every stage and lock label, even when the pull requests can't be closed", () => {
    const { steps, edges } = (parse(fs.readFileSync(path.join(dir, "sdlc-reset.yaml"), "utf8")) as any).pipelines[0];
    for (const output of ["done", "error"]) {
      const next = edges.filter((e: any) => e.from === "close-prs" && e.output === output).map((e: any) => steps.find((s: any) => s.id === e.to));
      expect(next.filter((s: any) => s.tool === "remove_label").map((s: any) => s.input.label).sort(), output).toEqual(["sdlc:needs-you", "sdlc:running", "stage:built", "stage:intent-ready", "stage:spec-ready"]);
      expect(next.filter((s: any) => s.tool !== "remove_label").map((s: any) => s.tool), output).toEqual(["unassign"]);
    }
  });

  it("says which file is wrong", () => {
    const two = [
      { id: "a", group: "g" },
      { id: "b", group: "g" },
    ];
    const ok = "title: T\nsummary: S\ndescription: D\nteam: development\nguide: G\n";
    expect(parseGroups([{ id: "g", text: ok }], two)[0]).toMatchObject({ id: "g", members: ["a", "b"] });
    expect(() => parseGroups([{ id: "g", text: ok }], [{ id: "a", group: "g" }])).toThrow(/groups\/g.*at least two/);
    expect(() => parseGroups([{ id: "g", text: "title: T\nsummary: S\nteam: development\nguide: G\n" }], two)).toThrow(/groups\/g.*description/);
    expect(() => parseGroups([], two)).toThrow(/samples\/groups\/g\.yaml/);
  });
});
