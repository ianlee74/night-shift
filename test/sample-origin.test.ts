import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { setSamplesForTest } from "../src/core/samples.js";
import { disposeHarness } from "./helpers/e2e-harness.js";
import { nextVersions, sampleHost } from "./helpers/sample-host.js";

/** A pipeline added from a sample remembers where it came from (#315), and keeps that through saves, copies and exports. */

afterEach(() => {
  setSamplesForTest(undefined);
  disposeHarness();
});

describe("a pipeline's origin", () => {
  it("is recorded by example.add: the sample, its version, the answers, and its own connections", async () => {
    const t = await sampleHost();
    await t.call("example.add", { id: "folder-summarizer", answers: t.answers("folder-summarizer"), project: "p" });
    const p = t.s.getConfig("pipeline", "folder-summarizer")!;
    expect(p.origin).toMatchObject({ sample: "folder-summarizer", version: 1, answers: { folder: t.watched } });
    expect(Object.keys(p.origin!.connectors!).length).toBeGreaterThan(0);
    await t.call("example.add", { id: "request-routing", answers: t.answers("request-routing"), project: "p" });
    const r = t.s.getConfig("pipeline", "request-routing")!;
    expect(r.origin).toMatchObject({ sample: "request-routing", version: 2 });
    expect(r.origin!.answers).toMatchObject({ slack: "slack" });
    expect(r.origin!.connectors).toBeUndefined();
  });

  it("is kept when the canvas saves the pipeline without it", async () => {
    const t = await sampleHost();
    await t.call("example.add", { id: "request-routing", answers: t.answers("request-routing"), project: "p" });
    const { origin, ...bare } = t.s.getConfig("pipeline", "request-routing")!;
    await t.call("pipeline.put", { config: { ...bare, description: "edited" } });
    expect(t.s.getConfig("pipeline", "request-routing")).toMatchObject({ description: "edited", origin });
    // Nor can a save change it.
    await t.call("pipeline.put", { config: { ...bare, origin: { sample: "other", version: 9, answers: {} } } });
    expect(t.s.getConfig("pipeline", "request-routing")!.origin).toEqual(origin);
  });

  it("is kept by a copy", async () => {
    const t = await sampleHost();
    await t.call("example.add", { id: "request-routing", answers: t.answers("request-routing"), project: "p" });
    const made = await t.call("pipeline.copy", { id: "request-routing", project: "p" });
    expect(t.s.getConfig("pipeline", made.id)!.origin).toEqual(t.s.getConfig("pipeline", "request-routing")!.origin);
  });

  it("survives a pipeline export and import, without the local paths", async () => {
    const t = await sampleHost();
    await t.call("example.add", { id: "folder-summarizer", answers: t.answers("folder-summarizer"), project: "p" });
    const { yaml } = await t.call("pipeline.export", { id: "folder-summarizer" });
    const doc = parseYaml(yaml);
    expect(doc.pipelines[0].origin).toMatchObject({ sample: "folder-summarizer", version: 1 });
    expect(doc.pipelines[0].origin.answers.folder).toBeUndefined();
    expect(stringifyYaml(doc.pipelines[0].origin)).not.toContain(t.watched);
    doc.pipelines[0].id = "imported";
    await t.call("pipeline.import", { yaml: stringifyYaml(doc), project: "p" });
    expect(t.s.getConfig("pipeline", "imported")!.origin).toMatchObject({ sample: "folder-summarizer", version: 1, answers: {} });
  });

  it("survives a project export and import, without the local paths", async () => {
    const a = await sampleHost();
    await a.call("example.add", { id: "request-routing", answers: a.answers("request-routing"), project: "p" });
    await a.call("example.add", { id: "folder-organizer", answers: a.answers("folder-organizer"), project: "p" });
    const file = await a.call("project.export", { id: "p", pipelines: ["request-routing"] });
    const doc = parseYaml(file.yaml);
    expect(doc.pipelines[0].origin).toMatchObject({ sample: "request-routing", version: 2, answers: { slack: "slack" } });
    const b = await sampleHost();
    await b.call("project.import", { yaml: file.yaml, name: "Copy" });
    const got = b.s.listConfig("pipeline").find((x) => x.id === "request-routing")!;
    expect(got.origin).toMatchObject({ sample: "request-routing", version: 2 });
  });

  it("leaves the checkout path out of a project export, and keeps the rest of the answers", async () => {
    const t = await sampleHost();
    await t.call("example.add", { id: "sdlc-intent", answers: t.answers("sdlc-intent"), project: "p" });
    expect(t.s.getConfig("pipeline", "sdlc-intent")!.origin!.answers.checkout).toBe(t.repo.checkout);
    const file = await t.call("project.export", { id: "p", pipelines: ["sdlc-intent"] });
    const origin = parseYaml(file.yaml).pipelines[0].origin;
    expect(origin.answers.checkout).toBeUndefined();
    expect(origin.answers).toMatchObject({ github: "github", repo: t.answers("sdlc-intent").repo });
    // The stored pipeline keeps its own.
    expect(t.s.getConfig("pipeline", "sdlc-intent")!.origin!.answers.checkout).toBe(t.repo.checkout);
  });

  it("is used by pipeline.docs, whatever the steps now look like", async () => {
    const t = await sampleHost();
    await t.call("example.add", { id: "sdlc-intent", answers: t.answers("sdlc-intent"), project: "p" });
    const p = t.s.getConfig("pipeline", "sdlc-intent")!;
    expect((await t.call("pipeline.docs", { id: "sdlc-intent" }))?.id).toBe("sdlc");
    // Its steps no longer look like the sample's, but its origin still names it.
    t.s.putConfig("pipeline", { ...p, steps: p.steps.map((s) => ({ ...s, id: `x-${s.id}` })), edges: [], triggers: p.triggers });
    expect((await t.call("pipeline.docs", { id: "sdlc-intent" }))?.id).toBe("sdlc");
    t.s.putConfig("pipeline", { ...p, steps: p.steps.map((s) => ({ ...s, id: `x-${s.id}` })), edges: [], triggers: p.triggers, origin: undefined });
    expect(await t.call("pipeline.docs", { id: "sdlc-intent" })).toBeNull();
  });
});

describe("dismissing an update", () => {
  it("makes no build, and hides the update from the list until a newer version", async () => {
    const t = await sampleHost();
    await t.call("example.add", { id: "request-routing", answers: t.answers("request-routing"), project: "p" });
    const row = async () => (await t.call("pipeline.overview")).find((x: any) => x.id === "request-routing");
    expect(await row()).not.toHaveProperty("update");
    await expect(t.call("pipeline.dismiss-update", { id: "request-routing" })).rejects.toThrow(/no update to dismiss/);

    setSamplesForTest(nextVersions({ "request-routing": ["Requests that come in", "Requests which come in"] }));
    expect((await row()).update).toMatchObject({ sample: "request-routing", from: 2, to: 3, upgrade: true });
    expect((await t.call("pipeline.update-status", { id: "request-routing" })).update).toMatchObject({ to: 3 });

    const builds = (await t.call("pipeline.versions", { id: "request-routing" })).length;
    expect(await t.call("pipeline.dismiss-update", { id: "request-routing" })).toEqual({ id: "request-routing", dismissed: 3 });
    expect((await t.call("pipeline.versions", { id: "request-routing" })).length).toBe(builds);
    expect(await row()).not.toHaveProperty("update");
    expect((await t.call("pipeline.update-status", { id: "request-routing" })).update).toBeNull();
  });
});
