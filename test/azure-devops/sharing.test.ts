import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import ado from "../../src/connectors/azure-devops.js";
import { SharedStore } from "../../src/core/shared-calls.js";
import { setAzureDevOpsFetchForTests } from "../../src/azure-devops/client.js";
import type { ConnectorImpl } from "../../src/sdk/index.js";
import { FakeAzureDevOps } from "./fake.js";

/** Pipelines on one Azure DevOps connection share their queries and fetches. */

let f: FakeAzureDevOps;
let store: SharedStore;
beforeEach(() => {
  f = new FakeAzureDevOps();
  store = new SharedStore(undefined, 5);
  setAzureDevOpsFetchForTests(f.fetch);
});
afterEach(() => setAzureDevOpsFetchForTests(null));

async function instance(repos: string[]) {
  const whole = (ado.configSchema!(z as never) as z.ZodType).parse({ organization: "org" });
  const parsed = ado.forPipeline!(whole, { repos: repos.map((repo) => ({ repo, access: "merge" })), project: "Game" });
  const impl = (await ado.create({ id: "ado", name: "Azure DevOps", config: parsed, secret: async () => "pat", log: () => {}, z: z as never, shared: store })) as ConnectorImpl;
  return { impl, poll: (q: unknown) => impl.intake!.poll(q, null) };
}
const count = (suffix: string) => f.calls.filter((c) => c.path.endsWith(suffix)).length;

describe("shared Azure DevOps calls", () => {
  it("runs one WIQL query and one work item fetch for the same search, and each item names its own instance's repo", async () => {
    const a = await instance(["Game/App"]);
    const b = await instance(["Game/Lib"]);
    f.addItem(1, { tags: ["bug"] });
    f.addItem(2, { tags: ["bug"] });
    const [ra, rb] = await Promise.all([a.poll({ search: "label:bug" }), b.poll({ search: "label:bug" })]);
    expect(count("/wiql")).toBe(1);
    expect(count("/workitemsbatch")).toBe(1);
    expect(count("/workitemtypes")).toBe(1);
    expect(ra.items.map((i) => (i.data as { repo: string }).repo)).toEqual(["Game/App", "Game/App"]);
    expect(rb.items.map((i) => (i.data as { repo: string }).repo)).toEqual(["Game/Lib", "Game/Lib"]);
  });

  it("fetches the union of work items once when searches differ", async () => {
    const a = await instance(["Game/App"]);
    const b = await instance(["Game/App"]);
    f.addItem(1, { tags: ["bug"] });
    f.addItem(2, { tags: ["bug", "backlog"] });
    const [ra, rb] = await Promise.all([a.poll({ search: "label:bug" }), b.poll({ search: "label:backlog" })]);
    expect(count("/wiql")).toBe(2);
    expect(count("/workitemsbatch")).toBe(1);
    const sent = f.calls.find((c) => c.path.endsWith("/workitemsbatch"))!.body.ids as number[];
    expect(sent.sort()).toEqual([1, 2]);
    expect(ra.items).toHaveLength(2);
    expect(rb.items).toHaveLength(1);
  });

  it("lists a repo's pull requests once for triggers checking together", async () => {
    const a = await instance(["Game/App"]);
    const b = await instance(["Game/App"]);
    f.addPR(7, { labels: ["bug"] });
    await Promise.all([a.poll({ search: "is:pr" }), b.poll({ search: "is:pr" })]);
    expect(f.calls.filter((c) => c.method === "GET" && c.path.endsWith("/pullrequests")).length).toBe(1);
  });

  it("says what a poll would share under, and still refuses a repo outside the project", async () => {
    const a = await instance(["Game/App"]);
    const b = await instance(["Game/Lib"]);
    const k = (i: { impl: ConnectorImpl }, q: unknown) => i.impl.intake!.shareKey!(q);
    expect(k(a, { search: "label:bug" })).toBe(k(b, { search: "label:bug" }));
    expect(k(a, { search: "label:bug" })).not.toBeNull();
    expect(k(a, { search: "is:pr" })).toBeNull();
    expect(k(a, { search: "repo:Other/Thing" })).toBeNull();
    await expect(a.poll({ search: "repo:Other/Thing" })).rejects.toThrow(/isn't in the project/);
  });
});
