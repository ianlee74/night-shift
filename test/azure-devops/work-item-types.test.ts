import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import ado from "../../src/connectors/azure-devops.js";
import { setAzureDevOpsFetchForTests } from "../../src/azure-devops/client.js";
import { workItemTypes } from "../../src/azure-devops/work-item-types.js";
import type { ConnectorImpl } from "../../src/sdk/index.js";
import { FakeAzureDevOps } from "./fake.js";

let f: FakeAzureDevOps;

beforeEach(() => {
  f = new FakeAzureDevOps();
  setAzureDevOpsFetchForTests(f.fetch);
  f.typesByProject = {
    Game: [{ name: "Issue" }, { name: "Bug", description: "A defect" }, { name: "Test Case" }, { name: "Old Type", isDisabled: true }],
    Other: [{ name: "Bug" }, { name: "User Story" }],
  };
});
afterEach(() => setAzureDevOpsFetchForTests(null));

async function connector(secrets: Record<string, string> = { token: "pat-123" }) {
  const whole = (ado.configSchema!(z as never) as z.ZodType).parse({ organization: "org" });
  return (await ado.create({ id: "ado", name: "Azure DevOps", config: whole, secret: async (n) => secrets[n], log: () => {}, z: z as never })) as ConnectorImpl;
}

const typeCalls = () => f.calls.filter((c) => c.path.endsWith("/_apis/wit/workitemtypes"));

describe("work item type lookup", () => {
  it("unions the types of the projects and says where each exists", async () => {
    const r = await workItemTypes(await connector());
    expect(r.projects).toEqual(["Game", "Other"]);
    expect(r.types.map((t) => [t.name, t.projects, t.inAll])).toEqual([
      ["Bug", ["Game", "Other"], true],
      ["Issue", ["Game"], false],
      ["User Story", ["Other"], false],
    ]);
    expect(r.types[0]!.description).toBe("A defect");
    expect(r.skipped).toEqual([]);
    expect(r.truncated).toBe(false);
  });

  it("drops disabled and hidden test types", async () => {
    const names = (await workItemTypes(await connector())).types.map((t) => t.name);
    expect(names).not.toContain("Test Case");
    expect(names).not.toContain("Old Type");
  });

  it("skips a project it can't read and lists the rest", async () => {
    f.failTypes.add("Other");
    const r = await workItemTypes(await connector());
    expect(r.skipped).toEqual(["Other"]);
    expect(r.types.map((t) => t.name)).toEqual(["Bug", "Issue"]);
    expect(r.types.every((t) => t.inAll)).toBe(true);
  });

  it("asks once per project, however many repos it has", async () => {
    await workItemTypes(await connector());
    expect(typeCalls()).toHaveLength(2);
  });

  it("gives an empty list when there are no repos", async () => {
    f.repos.length = 0;
    expect(await workItemTypes(await connector())).toEqual({ types: [], projects: [], skipped: [], truncated: false });
  });

  it("throws the connector's message when it can't sign in", async () => {
    await expect(workItemTypes(await connector({}))).rejects.toThrow(/token/);
  });

  it("checks at most 25 projects", async () => {
    f.repos.length = 0;
    for (let n = 1; n <= 30; n++) f.repos.push({ project: `P${String(n).padStart(2, "0")}`, projectId: `id${n}`, name: "R", defaultBranch: "refs/heads/main", visibility: "private" });
    const r = await workItemTypes(await connector());
    expect(r.truncated).toBe(true);
    expect(r.projects).toHaveLength(25);
    expect(typeCalls().length).toBeLessThanOrEqual(25);
  });
});
