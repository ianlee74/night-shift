import fs from "node:fs";
import path from "node:path";
import folder from "../../src/connectors/folder.js";
import freshdesk from "../../src/connectors/freshdesk.js";
import github from "../../src/connectors/github.js";
import { parseSample, SAMPLES, type Sample } from "../../src/core/samples.js";
import { fakeAi, fakeSlack, makeHarness, makeRepo, newSlackState } from "./e2e-harness.js";
import { answersFor } from "./sample-answers.js";

/** A host with the connections the samples ask for, and plausible answers to their questions. */
export async function sampleHost() {
  const slack = newSlackState();
  const t = makeHarness([fakeSlack(() => slack), freshdesk, github, folder, fakeAi(() => ({}))]);
  await t.call("connector.put", { config: { id: "slack", name: "Slack", type: "slack", config: {}, enabled: true } });
  await t.call("connector.put", { config: { id: "freshdesk", name: "Freshdesk", type: "freshdesk", config: { domain: "acme", baseUrl: "http://127.0.0.1:9" }, enabled: true } });
  await t.call("connector.put", { config: { id: "github", name: "GitHub", type: "github", config: {}, enabled: true } });
  await t.call("provider.put", { config: { id: "ai", name: "AI", type: "fake-ai", config: {}, isDefault: true } });
  t.s.putConfig("project", { id: "p", name: "P" });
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

/**
 * The bundled samples, with these ones at the next version: `edits` gives, per sample id, text in its
 * file and what to change it to. Pass the result to `setSamplesForTest`.
 */
export function nextVersions(edits: Record<string, [from: string, to: string]>, extra: (id: string, yaml: string) => string = (_i, y) => y): Sample[] {
  return SAMPLES.map((s) => {
    const e = edits[s.id];
    if (!e) return s;
    if (!s.yaml.includes(e[0])) throw new Error(`${s.id} has no "${e[0]}"`);
    const yaml = extra(s.id, s.yaml.replace(e[0], e[1]).replace(/^ {2}version: \d+$/m, `  version: ${s.version + 1}`));
    return { ...parseSample(s.id, yaml), docs: s.docs };
  });
}
