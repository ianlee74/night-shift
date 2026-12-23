import { afterEach, describe, expect, it } from "vitest";
import { parseSample, setSamplesForTest } from "../src/core/samples.js";
import { disposeHarness } from "./helpers/e2e-harness.js";
import { nextVersions, sampleHost } from "./helpers/sample-host.js";
import { diffPipelines, pipelineOf } from "../src/renderer/pages/pipeline/upgrade-diff.js";

/** Upgrading a pipeline to the sample's new version, and starting a new one from it (#315). */

afterEach(() => {
  setSamplesForTest(undefined);
  disposeHarness();
});

const newInput = (_id: string, yaml: string) => yaml.replace("  inputs:\n", "  inputs:\n    - id: extra\n      kind: text\n      label: Extra\n      help: Something new in this version.\n");
/** Version 2 of Folder summarizer and two of the SDLC samples, each with one changed step. */
const v2 = (withQuestion = false) =>
  nextVersions(
    {
      "folder-summarizer": ["Summarize this file in five bullet points", "Summarize this file in three bullet points"],
      "sdlc-intent": ["You are writing the intent for a GitHub issue", "You write the intent for a GitHub issue"],
      "sdlc-reset": ["Cancel its items", "Cancel its open items"],
    },
    withQuestion ? (id, y) => (id === "folder-summarizer" ? newInput(id, y) : y) : undefined,
  );

async function added() {
  const t = await sampleHost();
  for (const id of ["folder-summarizer", "sdlc-intent", "sdlc-reset"]) await t.call("example.add", { id, answers: t.answers(id), project: "p" });
  return t;
}
const builds = async (t: Awaited<ReturnType<typeof added>>, id: string) => (await t.call("pipeline.versions", { id })) as { version: number; source: string; note: string | null; label: string }[];
const promptOf = (p: any) => JSON.stringify(p.steps);

describe("pipeline.upgrade", () => {
  it("a dry run shows before and after, and saves nothing", async () => {
    const t = await added();
    setSamplesForTest(v2());
    const before = await builds(t, "folder-summarizer");
    const r = await t.call("pipeline.upgrade", { ids: ["folder-summarizer"], dryRun: true });
    expect(r.dryRun).toBe(true);
    const x = r.pipelines[0];
    expect(x).toMatchObject({ id: "folder-summarizer", sample: "folder-summarizer", from: 1, to: 2, edited: false, answerErrors: {}, newConnectors: [] });
    expect(x.before).toContain("five bullet points");
    expect(x.after).toContain("three bullet points");
    expect(await builds(t, "folder-summarizer")).toEqual(before);
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.origin!.version).toBe(1);
  });

  it("says edited once a step has been changed", async () => {
    const t = await added();
    setSamplesForTest(v2());
    const p = t.s.getConfig("pipeline", "folder-summarizer")!;
    await t.call("pipeline.put", { config: { ...p, steps: p.steps.map((s, i) => (i === 0 ? { ...s, name: "Renamed step" } : s)) } });
    const r = await t.call("pipeline.upgrade", { ids: ["folder-summarizer"], dryRun: true });
    expect(r.pipelines[0].edited).toBe(true);
    // A move on the canvas and a new description are not edits.
    const q = t.s.getConfig("pipeline", "sdlc-intent")!;
    await t.call("pipeline.put", { config: { ...q, steps: q.steps.map((s) => ({ ...s, x: 999, description: "a note" })) } });
    expect((await t.call("pipeline.upgrade", { ids: ["sdlc-intent"], dryRun: true })).pipelines[0].edited).toBe(false);
  });

  it("a pipeline the owner paused stays paused after the upgrade and after Mark reviewed", async () => {
    const t = await added();
    const { unreviewed: _u, ...reviewed } = t.s.getConfig("pipeline", "folder-summarizer")!;
    t.s.putConfig("pipeline", { ...reviewed, running: true });
    await t.call("pipeline.pause", { id: "folder-summarizer" });
    setSamplesForTest(v2());
    const r = await t.call("pipeline.upgrade", { ids: ["folder-summarizer"] });
    expect(r.pipelines[0].paused).toBeUndefined();
    expect(await t.call("pipeline.mark-reviewed", { id: "folder-summarizer" })).not.toHaveProperty("resumed");
    expect(t.e.pausedPipelines).toContain("folder-summarizer");
  });

  it("stopping a pipeline the upgrade paused makes Mark reviewed leave it alone", async () => {
    const t = await added();
    const { unreviewed: _u, ...reviewed } = t.s.getConfig("pipeline", "folder-summarizer")!;
    t.s.putConfig("pipeline", { ...reviewed, running: true });
    setSamplesForTest(v2());
    await t.call("pipeline.upgrade", { ids: ["folder-summarizer"] });
    await t.call("pipeline.stop", { id: "folder-summarizer" });
    expect(await t.call("pipeline.mark-reviewed", { id: "folder-summarizer" })).not.toHaveProperty("resumed");
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.running).toBe(false);
  });

  it("the dialog's drawing: a dry run's before and after differ only in the changed step", async () => {
    const t = await added();
    setSamplesForTest(v2());
    const plan = (await t.call("pipeline.upgrade", { ids: ["folder-summarizer"], dryRun: true })).pipelines[0];
    const d = diffPipelines(pipelineOf(plan.before)!, pipelineOf(plan.after)!);
    expect(d.changes).toHaveLength(1);
    expect(d.changes[0]).toMatchObject({ mark: "changed", text: expect.stringMatching(/^Changed step: .+: prompt$/) });
    expect(Object.values(d.after.boxes)).toEqual(["changed"]);
    expect(d.after.edges).toEqual({});
  });

  it("applies: keeps id, name, project and running, marks it not reviewed, and saves an Upgraded build", async () => {
    const t = await added();
    const p = t.s.getConfig("pipeline", "folder-summarizer")!;
    const { unreviewed: _u, ...reviewed } = p;
    t.s.putConfig("pipeline", { ...reviewed, name: "My summaries", running: true });
    setSamplesForTest(v2());
    const r = await t.call("pipeline.upgrade", { ids: ["folder-summarizer"] });
    expect(r.pipelines).toHaveLength(1);
    expect(r.pipelines[0]).toMatchObject({ id: "folder-summarizer", stopped: false });
    const now = t.s.getConfig("pipeline", "folder-summarizer")!;
    expect(now).toMatchObject({ id: "folder-summarizer", name: "My summaries", project: "p", running: true, unreviewed: true });
    expect(now.origin).toMatchObject({ sample: "folder-summarizer", version: 2, answers: { folder: t.watched } });
    // Running, so it is paused until it is reviewed; Resume waits for Mark reviewed, which resumes it.
    expect(r.pipelines[0].paused).toBe(true);
    expect(t.e.pausedPipelines).toContain("folder-summarizer");
    await expect(t.call("pipeline.resume", { id: "folder-summarizer" })).rejects.toThrow(/Not reviewed.*which resumes it/);
    expect(await t.call("pipeline.mark-reviewed", { id: "folder-summarizer" })).toMatchObject({ resumed: true });
    expect(t.e.pausedPipelines).not.toContain("folder-summarizer");
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.running).toBe(true);
    expect(promptOf(now)).toContain("three bullet points");
    const rows = await builds(t, "folder-summarizer");
    expect(rows[0]).toMatchObject({ source: "upgrade", note: "Upgraded from Folder summarizer version 1 to 2", label: r.pipelines[0].label });
    expect((await t.call("pipeline.overview")).find((x: any) => x.id === "folder-summarizer")).not.toHaveProperty("update");
    // Upgrading again: it is up to date.
    await expect(t.call("pipeline.upgrade", { ids: ["folder-summarizer"] })).rejects.toThrow(/already on the latest version/);
  });

  it("is rolled back by restoring the build before it, which brings the notice back", async () => {
    const t = await added();
    setSamplesForTest(v2());
    await t.call("pipeline.upgrade", { ids: ["folder-summarizer"] });
    const before = (await builds(t, "folder-summarizer")).find((b) => b.source === "import")!;
    await t.call("pipeline.restore", { id: "folder-summarizer", version: before.version });
    const now = t.s.getConfig("pipeline", "folder-summarizer")!;
    expect(now.origin!.version).toBe(1);
    expect(promptOf(now)).toContain("five bullet points");
    expect((await t.call("pipeline.overview")).find((x: any) => x.id === "folder-summarizer").update).toMatchObject({ from: 1, to: 2 });
  });

  it("uses the sample's own connection again instead of making another", async () => {
    const t = await added();
    const connectors = t.s.listConfig("connector").map((c) => c.id).sort();
    setSamplesForTest(v2());
    const r = await t.call("pipeline.upgrade", { ids: ["folder-summarizer"], dryRun: true });
    expect(r.pipelines[0].newConnectors).toEqual([]);
    await t.call("pipeline.upgrade", { ids: ["folder-summarizer"] });
    expect(t.s.listConfig("connector").map((c) => c.id).sort()).toEqual(connectors);
  });

  it("asks for a question the new version added, and saves nothing until it is answered", async () => {
    const t = await added();
    setSamplesForTest(v2(true));
    const dry = await t.call("pipeline.upgrade", { ids: ["folder-summarizer"], dryRun: true });
    expect(dry.pipelines[0].answerErrors.extra).toMatch(/needed/);
    expect(dry.pipelines[0].inputs.map((i: any) => i.id)).toEqual(["extra"]);
    // A question being answered stays in the list, with no error, so its field doesn't vanish while it is typed in.
    const typing = await t.call("pipeline.upgrade", { ids: ["folder-summarizer"], answers: { "folder-summarizer": { extra: "y" } }, dryRun: true });
    expect(typing.pipelines[0].answerErrors).toEqual({});
    expect(typing.pipelines[0].inputs.map((i: any) => i.id)).toEqual(["extra"]);
    await expect(t.call("pipeline.upgrade", { ids: ["folder-summarizer"] })).rejects.toThrow(/Nothing was changed.*extra/);
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.origin!.version).toBe(1);
    await t.call("pipeline.upgrade", { ids: ["folder-summarizer"], answers: { "folder-summarizer": { extra: "yes" } } });
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.origin).toMatchObject({ version: 2, answers: { folder: t.watched, extra: "yes" } });
  });

  it("reports a stored connection that no longer exists", async () => {
    const t = await added();
    const p = t.s.getConfig("pipeline", "sdlc-intent")!;
    t.s.putConfig("pipeline", { ...p, origin: { ...p.origin!, answers: { ...p.origin!.answers, github: "gone" } } });
    setSamplesForTest(v2());
    const r = await t.call("pipeline.upgrade", { ids: ["sdlc-intent"], dryRun: true });
    expect(r.pipelines[0].answerErrors.github).toMatch(/no such connection/);
    expect(r.pipelines[0].inputs.map((i: any) => i.id)).toContain("github");
  });

  it("upgrades a set together, or none of it", async () => {
    const t = await added();
    setSamplesForTest(v2());
    const p = t.s.getConfig("pipeline", "sdlc-reset")!;
    const intent = t.s.getConfig("pipeline", "sdlc-intent")!.origin!.version;
    t.s.putConfig("pipeline", { ...p, origin: { ...p.origin!, answers: { ...p.origin!.answers, github: "gone" } } });
    await expect(t.call("pipeline.upgrade", { ids: ["sdlc-intent", "sdlc-reset"] })).rejects.toThrow(/Nothing was changed/);
    expect(t.s.getConfig("pipeline", "sdlc-intent")!.origin!.version).toBe(intent);
    const status = await t.call("pipeline.update-status", { id: "sdlc-intent" });
    expect(status.setIds).toEqual(["sdlc-reset"]);
    const r = await t.call("pipeline.upgrade", { ids: ["sdlc-intent", "sdlc-reset"], answers: { "sdlc-reset": { github: "github" } } });
    expect(r.pipelines.map((x: any) => x.id)).toEqual(["sdlc-intent", "sdlc-reset"]);
    expect(t.s.getConfig("pipeline", "sdlc-intent")!.origin!.version).toBe(intent + 1);
    expect(t.s.getConfig("pipeline", "sdlc-reset")!.origin!.version).toBe(p.origin!.version + 1);
  });

  it("refuses a pipeline that doesn't know its sample, and points to New from latest", async () => {
    const t = await added();
    const { origin: _o, ...legacy } = t.s.getConfig("pipeline", "folder-summarizer")!;
    t.s.putConfig("pipeline", legacy);
    setSamplesForTest(v2());
    await expect(t.call("pipeline.upgrade", { ids: ["folder-summarizer"] })).rejects.toThrow(/New from latest/);
    expect((await t.call("pipeline.overview")).find((x: any) => x.id === "folder-summarizer").update).toMatchObject({ from: null, upgrade: false });
  });
});

describe("your own changes in an upgrade", () => {
  const ID = "folder-summarizer";
  /** Adds a tool and a prompt of the owner's to the first AI step; returns its id. */
  async function change(t: Awaited<ReturnType<typeof added>>, id = ID) {
    const p = t.s.getConfig("pipeline", id)!;
    const step = p.steps.find((x) => x.prompt?.includes("bullet points"))!;
    await t.call("pipeline.put", { config: { ...p, steps: p.steps.map((x) => (x.id === step.id ? { ...x, tools: ["WebFetch"], prompt: "My own prompt" } : x)) } });
    return step.id;
  }
  const v3 = () => v2().map((s) => (s.id === ID ? { ...parseSample(s.id, s.yaml.replace("three bullet points", "two bullet points").replace(/^ {2}version: \d+$/m, `  version: ${s.version + 1}`)), docs: s.docs } : s));
  const stepOf = (t: Awaited<ReturnType<typeof added>>, step: string, id = ID) => t.s.getConfig("pipeline", id)!.steps.find((x) => x.id === step)!;

  it("lists each one, and saves nothing for the whole set until all are decided", async () => {
    const t = await added();
    const step = await change(t);
    setSamplesForTest(v2());
    const dry = (await t.call("pipeline.upgrade", { ids: [ID], dryRun: true })).pipelines[0];
    expect(dry).toMatchObject({ edited: true, baseKnown: true });
    expect(dry.choices.map((c: any) => [c.id, c.sampleChanged])).toEqual(expect.arrayContaining([[`step:${step}:tools`, false], [`step:${step}:prompt`, true]]));
    const intent = t.s.getConfig("pipeline", "sdlc-intent");
    await expect(t.call("pipeline.upgrade", { ids: ["sdlc-intent", ID], choices: { [ID]: { [`step:${step}:tools`]: "mine" } } })).rejects.toThrow(/Nothing was changed.*prompt/);
    expect(t.s.getConfig("pipeline", "sdlc-intent")).toEqual(intent);
  });

  it("keeps a tool and takes the sample's better prompt, and the tool is still yours at the next upgrade", async () => {
    const t = await added();
    const step = await change(t);
    setSamplesForTest(v2());
    await t.call("pipeline.upgrade", { ids: [ID], choices: { [ID]: { [`step:${step}:tools`]: "mine", [`step:${step}:prompt`]: "sample" } } });
    expect(stepOf(t, step)).toMatchObject({ tools: ["WebFetch"], prompt: expect.stringContaining("three bullet points") });
    setSamplesForTest(v3());
    const dry = (await t.call("pipeline.upgrade", { ids: [ID], dryRun: true })).pipelines[0];
    expect(dry.choices.map((c: any) => c.id)).toEqual([`step:${step}:tools`]);
    await t.call("pipeline.upgrade", { ids: [ID], choices: { [ID]: { all: "mine" } } });
    expect(stepOf(t, step)).toMatchObject({ tools: ["WebFetch"], prompt: expect.stringContaining("two bullet points") });
  });

  it("rolling back an upgrade that kept a change offers the same choices again", async () => {
    const t = await added();
    await change(t);
    setSamplesForTest(v2());
    const plan = async () => (await t.call("pipeline.upgrade", { ids: [ID], dryRun: true })).pipelines[0];
    const first = await plan();
    const before = (await builds(t, ID))[0]!.version;
    await t.call("pipeline.upgrade", { ids: [ID], choices: { [ID]: { all: "mine" } } });
    await t.call("pipeline.restore", { id: ID, version: before });
    expect(await plan()).toMatchObject({ baseKnown: true, choices: first.choices });
  });

  it("a copy's changes are measured against the original's sample; an imported file's differences are all listed", async () => {
    const t = await added();
    const step = await change(t);
    const copy = await t.call("pipeline.copy", { id: ID, project: "p" });
    const { yaml } = await t.call("pipeline.export", { id: ID });
    setSamplesForTest(v2());
    const c = (await t.call("pipeline.upgrade", { ids: [copy.id], dryRun: true })).pipelines[0];
    expect(c.baseKnown).toBe(true);
    expect(c.choices.map((x: any) => x.id).sort()).toEqual([`step:${step}:prompt`, `step:${step}:tools`]);
    await t.call("pipeline.import", { yaml: yaml.replace(/id: folder-summarizer$/m, "id: from-file"), project: "p" });
    const f = (await t.call("pipeline.upgrade", { ids: ["from-file"], answers: { "from-file": { folder: t.watched } }, dryRun: true })).pipelines[0];
    expect(f.baseKnown).toBe(false);
    expect(f.choices.map((x: any) => x.id)).toEqual(expect.arrayContaining([`step:${step}:prompt`, `step:${step}:tools`]));
  });
});

describe("New from latest", () => {
  it("prefills the answers from the old pipeline and leaves it alone", async () => {
    const t = await added();
    setSamplesForTest(v2());
    const old = t.s.getConfig("pipeline", "folder-summarizer");
    const r = await t.call("example.add", { id: "folder-summarizer", answers: {}, project: "p", from: "folder-summarizer" });
    expect(r.answerErrors).toEqual({});
    const made = t.s.getConfig("pipeline", r.pipeline.id)!;
    expect(r.pipeline.id).toBe("folder-summarizer-2");
    expect(made).toMatchObject({ running: false, unreviewed: true, origin: { sample: "folder-summarizer", version: 2, answers: { folder: t.watched } } });
    expect(t.s.getConfig("pipeline", "folder-summarizer")).toEqual(old);
  });

  it("never takes a deleted pipeline's id, so its items stay out of the new pipeline's project", async () => {
    const t = await added();
    t.s.putConfig("project", { id: "q", name: "Q" });
    const { yaml } = await t.call("pipeline.export", { id: "folder-summarizer" });
    const { id: item } = await t.call("pipeline.test-item", { id: "folder-summarizer", title: "left over" });
    await t.call("pipeline.remove", { id: "folder-summarizer" });
    const add = { id: "folder-summarizer", answers: t.answers("folder-summarizer"), project: "q" };
    expect((await t.call("example.add", { ...add, dryRun: true })).pipeline.id).toBe("folder-summarizer-2");
    const r = await t.call("example.add", add);
    expect(r.pipeline.id).toBe("folder-summarizer-2");
    expect(t.s.getConfig("pipeline", "folder-summarizer-2")!.project).toBe("q");
    expect(t.s.work(item)!.pipeline).toBe("folder-summarizer");
    expect(t.s.getConfig("pipeline", "folder-summarizer")).toBeUndefined();
    // A file with the old id: not into another project while the item is unfinished, but back into its own.
    await expect(t.call("pipeline.import", { yaml, project: "q" })).rejects.toThrow(/project P .*1 unfinished item,/);
    await t.call("pipeline.import", { yaml, project: "p" });
    expect(t.s.getConfig("pipeline", "folder-summarizer")!.project).toBe("p");
  });
});
