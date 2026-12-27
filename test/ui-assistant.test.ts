import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openReport, withReply, type ReportEntry } from "../src/renderer/assistant/report-draft.js";
import { atEnd, mustWait, oneAtATime, Stopped } from "../src/renderer/assistant/turn.js";
import { clearUnsaved, leaveQuestion, setUnsaved } from "../src/renderer/unsaved.js";
import { dropChange, fingerprint, offerChange, takeChange } from "../src/renderer/waiting-change.js";
import type { ReportDraft } from "../src/shared/report.js";

describe("the Assistant's turn with the AI", () => {
  it("lets one question run at a time, from before anything is read for it", () => {
    const t = oneAtATime<string>();
    const a = t.begin("a")!;
    expect(a.session).toBe("a");
    expect(t.begin("b")).toBeNull();
    t.end(a);
    expect(t.begin("b")!.id).not.toBe(a.id);
  });
  it("Stop ends the wait at once, and every later one", async () => {
    const t = oneAtATime<string>();
    const a = t.begin("a")!;
    const never = a.until(new Promise(() => {}));
    expect(t.stop()).toBe(a.id);
    await expect(never).rejects.toBeInstanceOf(Stopped);
    // Stopped while its context was read: the call after it isn't made.
    await expect(a.until(Promise.resolve(1))).rejects.toBeInstanceOf(Stopped);
  });
  it("a turn that ended can't end or stop the next one", () => {
    const t = oneAtATime<string>();
    const a = t.begin("a")!;
    t.end(a);
    const b = t.begin("b")!;
    t.end(a);
    expect(t.begin("c")).toBeNull();
    expect(t.stop()).toBe(b.id);
    t.end(b);
    expect(t.stop()).toBeNull();
  });
  it("keeps what's typed in the box while it has to wait", () => {
    const ai = ["analyze"];
    expect(mustWait({ kind: "question" }, true, ai)).toBe(true);
    expect(mustWait({ kind: "slash", name: "analyze" }, true, ai)).toBe(true);
    expect(mustWait({ kind: "slash", name: "status" }, true, ai)).toBe(false);
    expect(mustWait({ kind: "question" }, false, ai)).toBe(false);
  });
  it("follows new entries only from the end", () => {
    expect(atEnd({ scrollHeight: 1000, scrollTop: 590, clientHeight: 400 })).toBe(true);
    expect(atEnd({ scrollHeight: 1000, scrollTop: 300, clientHeight: 400 })).toBe(false);
  });
});

describe("a change left for a pipeline's canvas", () => {
  const v1 = { id: "p", name: "One" };
  const change = { id: "p", name: "Two" };
  afterEach(() => dropChange("p"));

  it("goes in once the pipeline has loaded, once", async () => {
    const put = offerChange("p", change, fingerprint(v1));
    const apply = vi.fn();
    takeChange("another", v1, apply);
    expect(apply).not.toHaveBeenCalled();
    takeChange("p", v1, apply);
    takeChange("p", v1, apply);
    expect(apply.mock.calls).toEqual([[change]]);
    await expect(put).resolves.toBe("in");
  });
  it("is never put on a newer version", async () => {
    const put = offerChange("p", change, fingerprint(v1));
    const apply = vi.fn();
    takeChange("p", { ...v1, name: "Changed since" }, apply);
    takeChange("p", v1, apply);
    expect(apply).not.toHaveBeenCalled();
    await expect(put).resolves.toBe("changed");
  });
  it("goes when the canvas closes first, or another change is left", async () => {
    const first = offerChange("p", change, fingerprint(v1));
    const second = offerChange("p", change, fingerprint(v1));
    await expect(first).resolves.toBe("closed");
    dropChange("another");
    dropChange("p");
    await expect(second).resolves.toBe("closed");
    const apply = vi.fn();
    takeChange("p", v1, apply);
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("a change button under an answer", () => {
  const HOOK: string = "../src/renderer/assistant/use-change.ts";
  const saved = { id: "p", name: "One" };
  const offer = { label: "Add a step", pipeline: "p", base: fingerprint(saved), config: { id: "p", name: "Two" } };
  const go = vi.fn();
  const note = vi.fn();
  let applyChange: (c: typeof offer) => Promise<void>;
  beforeEach(async () => {
    vi.stubGlobal("window", { nightShift: { call: async () => ({ ok: true, result: saved }) } });
    clearUnsaved();
    go.mockClear();
    note.mockClear();
    const { useChange } = await import(HOOK);
    const Get = () => ((applyChange = useChange({ go, note, dock: () => {} }).applyChange), null);
    renderToStaticMarkup(createElement(Get));
  });
  afterEach(() => {
    leaveQuestion()?.answer(false);
    clearUnsaved();
    dropChange("p");
    vi.unstubAllGlobals();
  });

  it("asks about unsaved work first, and leaves nothing behind when they stay", async () => {
    setUnsaved("project:x", "the project Website");
    const done = applyChange(offer);
    await vi.waitFor(() => expect(leaveQuestion()).not.toBeNull());
    leaveQuestion()!.answer(false);
    await done;
    expect(go).not.toHaveBeenCalled();
    expect(note.mock.lastCall![0]).toContain("isn't in the editor");
    const apply = vi.fn();
    takeChange("p", saved, apply);
    expect(apply).not.toHaveBeenCalled();
  });
  it("says it's in the editor only once it is", async () => {
    const done = applyChange(offer);
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith("pipelines", { id: "p", mode: "edit" }));
    expect(note).not.toHaveBeenCalled();
    const apply = vi.fn();
    takeChange("p", saved, apply);
    await done;
    expect(apply).toHaveBeenCalledWith(offer.config);
    expect(note.mock.lastCall![0]).toMatch(/^Put "Add a step" in the editor/);
  });
  it("offers to put it in anyway when the pipeline changed while it opened", async () => {
    const done = applyChange(offer);
    await vi.waitFor(() => expect(go).toHaveBeenCalled());
    takeChange("p", { ...saved, name: "Newer" }, vi.fn());
    await done;
    expect(note.mock.lastCall![2][0].label).toBe("Put it in anyway");
  });
});

describe("the issue report's draft", () => {
  const draft = (d: Partial<ReportDraft> = {}): ReportDraft => ({ kind: "bug", title: "It broke", summary: "s", includeShot: true, ...d });
  const entry = (e: Partial<ReportEntry> = {}): ReportEntry => ({ id: 1, kind: "report-draft", draft: draft(), ready: true, ...e });
  const reply = { draft: draft({ title: "It breaks on Save" }), ready: true };

  it("never turns back on what the owner left out while the AI was answering", () => {
    const sent = entry();
    const now = entry({ draft: draft({ includeShot: false }), noDetails: true, connection: "gh2" });
    const next = openReport(withReply([now], 2, sent, reply))!;
    expect(next).toMatchObject({ id: 2, noDetails: true, connection: "gh2", draft: { includeShot: false, title: "It breaks on Save" } });
    // Nor does the reply after that, or one after the report was filed.
    expect(openReport(withReply([next], 3, next, reply))).toMatchObject({ noDetails: true, draft: { includeShot: false } });
    expect(openReport(withReply([{ ...now, filed: { ref: "x#1", url: "u" } }], 4, sent, reply))).toMatchObject({ noDetails: true, draft: { includeShot: false } });
  });
  it("keeps a title and a body typed meanwhile, and drops a body that was rebuilt", () => {
    const sent = entry({ body: "old", edited: true });
    const typed = entry({ draft: draft({ title: "Mine" }), body: "typed", edited: true });
    expect(openReport(withReply([typed], 2, sent, reply))).toMatchObject({ body: "typed", edited: true, draft: { title: "Mine" } });
    const rebuilt = openReport(withReply([entry({ edited: false, body: undefined })], 2, sent, reply))!;
    expect(rebuilt.body).toBeUndefined();
    expect(rebuilt.draft.title).toBe("It breaks on Save");
  });
  it("starts with everything included, in place of the draft before it", () => {
    const xs = withReply([], 1, undefined, reply);
    expect(xs).toHaveLength(1);
    expect(xs[0]).toMatchObject({ draft: { includeShot: true } });
    expect(xs[0]).not.toHaveProperty("noDetails");
    expect(withReply(xs, 2, openReport(xs), reply)).toHaveLength(1);
  });
});
