import { describe, expect, it } from "vitest";
import { connectionsOf, seedWorkspace } from "../src/shared/workspace.js";

describe("the connections a pipeline uses", () => {
  it("come from its triggers, steps, AI tools and repos, each once", () => {
    const p = {
      triggers: [{ connector: "inbox" }, {}],
      steps: [
        { connector: "slack" },
        { connector: "slack", grants: [{ connector: "search" }] },
        { workspace: { type: "git", connector: "github", repo: "org/app" } },
        { workspace: { type: "repo", connector: "azure" } },
        { workspace: { type: "none", connector: "unused" } },
      ],
    };
    expect([...connectionsOf(p)].sort()).toEqual(["azure", "github", "inbox", "search", "slack"]);
    expect(seedWorkspace([p]).connectors.sort()).toEqual(["azure", "github", "inbox", "search", "slack"]);
  });

  it("are none for a pipeline that names none", () => {
    expect(connectionsOf({}).size).toBe(0);
    expect(connectionsOf({ triggers: [{}], steps: [{}] }).size).toBe(0);
  });
});
