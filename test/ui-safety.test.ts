import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COUNTDOWN_SEC, countDown } from "../src/renderer/pages/work/askAnswers.js";
import { followTicks, setTicks } from "../src/renderer/pages/work/ticks.js";
import { daysOf, retentionLosses } from "../src/renderer/pages/settings/retention.js";
import { watchesConnector } from "../src/renderer/pages/settings/slack-channels.js";
import { widened } from "../src/renderer/pages/settings/widening.js";
import type { Workspace } from "../src/shared/workspace.js";

describe("ticks on a group of approvals", () => {
  it("never ticks again what you unticked when another arrives or leaves", () => {
    let t = followTicks(undefined, [1, 2, 3]);
    expect([...t.on]).toEqual([1, 2, 3]);
    t = setTicks(t, [2], false);
    t = followTicks(t, [1, 2, 3, 4]);
    expect(t.on.has(2)).toBe(false);
    // The new one was never looked at: unticked, and marked new.
    expect(t.on.has(4)).toBe(false);
    expect([...t.fresh]).toEqual([4]);
    t = followTicks(t, [2, 4]);
    expect(t.on.has(2)).toBe(false);
    expect(t.on.has(4)).toBe(false);
  });
  it("ticking or unticking one takes its new mark away", () => {
    const t = setTicks(followTicks(followTicks(undefined, [1]), [1, 2]), [2], true);
    expect(t.on.has(2)).toBe(true);
    expect(t.fresh.size).toBe(0);
  });
});

describe("the Ask me countdown", () => {
  it("starts over while its card can't be seen, and never gets to 0 there", () => {
    let left = COUNTDOWN_SEC;
    for (let i = 0; i < 3; i++) left = countDown(left, true);
    expect(left).toBe(COUNTDOWN_SEC - 3);
    for (let i = 0; i < 20; i++) left = countDown(left, false);
    expect(left).toBe(COUNTDOWN_SEC);
    for (let i = 0; i < COUNTDOWN_SEC; i++) left = countDown(left, true);
    expect(left).toBe(0);
  });
});

describe("shorter retention", () => {
  const now = { transcriptDays: 90, logDays: 0, projectLogDays: 30 };
  it("says what a lower number deletes, also after keeping everything", () => {
    expect(retentionLosses(now, { transcriptDays: 14 })).toEqual(["Transcripts of finished work older than 14 days (kept 90 days until now)."]);
    expect(retentionLosses(now, { logDays: 7 })).toEqual(["Full step and AI logs of finished work older than 7 days (kept forever until now)."]);
  });
  it("has nothing to say when nothing is deleted", () => {
    expect(retentionLosses(now, { transcriptDays: 120, logDays: 0, projectLogDays: 0 })).toEqual([]);
    expect(retentionLosses(now, {})).toEqual([]);
  });
  it("doesn't take an empty box for 0", () => {
    expect(daysOf("")).toBeNull();
    expect(daysOf("-3")).toBeNull();
    expect(daysOf("1.5")).toBeNull();
    expect(daysOf("0")).toBe(0);
  });
});

describe("a boundary that lets pipelines do more", () => {
  const ws = (x: Partial<Workspace> = {}): Workspace => ({ repos: [{ connector: "gh", repo: "me/app", access: "branch" }], folders: [{ path: "D:\\docs", write: false }], connectors: ["slack"], providers: ["cc"], worktrees: { where: "data" }, env: {}, shell: [], ...x });
  const names = { connector: (id: string) => id.toUpperCase(), provider: (id: string) => id };
  const says = (after: Workspace | undefined, before: Workspace | undefined = ws()) => widened(before, after, names).join(" ");

  it("warns when the boundary goes", () => expect(says(undefined)).toContain("every connection, repo and folder"));
  it("warns about each thing it adds", () => {
    expect(says(ws({ repos: [{ connector: "gh", repo: "Me/App", access: "merge" }] }))).toContain("merge pull requests");
    expect(says(ws({ repos: [...ws().repos, { connector: "gh", repo: "me/other", access: "read" }] }))).toContain("me/other");
    expect(says(ws({ folders: [{ path: "D:\\docs", write: true }] }))).toContain("Change files in the folder D:\\docs");
    expect(says(ws({ connectors: ["slack", "mail"] }))).toContain("MAIL");
    expect(says(ws({ providers: [] }))).toContain("any AI account");
    expect(says(ws({ shell: ["npm test:*"] }))).toContain("npm test:*");
    expect(says(ws({ worktrees: { where: "data", setup: "npm ci" } }))).toContain("npm ci");
  });
  it("is quiet when it narrows or only changes names", () => {
    expect(says(ws())).toBe("");
    expect(says(ws({ repos: [], folders: [], connectors: [] }))).toBe("");
    expect(says(ws(), undefined)).toBe("");
    // Its connection was already in through its repo.
    expect(says(ws({ connectors: ["slack", "gh"] }))).toBe("");
  });
});

describe("the Slack connector's guide", () => {
  it("knows a connection pipelines watch from their triggers", () => {
    expect(watchesConnector([{ triggers: [{ connector: "slack" }] }], "slack")).toBe(true);
    expect(watchesConnector([{ triggers: [{ connector: "gh" }] }, {}], "slack")).toBe(false);
  });
});

describe("a group of controls", () => {
  it("is a fieldset with a legend, so clicking its name ticks nothing", async () => {
    const FILE: string = "../src/renderer/components.tsx";
    const { FieldGroup } = (await import(FILE)) as { FieldGroup: never };
    const html = renderToStaticMarkup(createElement(FieldGroup, { label: "Connections" } as never, createElement("input", { type: "checkbox" })));
    expect(html).toMatch(/^<fieldset class="field field-group"><legend/);
    expect(html).not.toContain("<label");
  });
});
