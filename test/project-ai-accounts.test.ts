import { describe, expect, it } from "vitest";
import { ProjectConfig } from "../src/core/config.js";
import { allowedProviders, providerAllowed, providerNotAllowedMessage } from "../src/core/projects.js";
import { seedWorkspace } from "../src/shared/workspace.js";

const project = (providers?: string[]): ProjectConfig =>
  ProjectConfig.parse({ id: "p", name: "P", workspace: { ...(providers ? { providers } : {}) } });

describe("per-project AI accounts", () => {
  it("is not limited without a workspace or with an empty list", () => {
    expect(allowedProviders(undefined)).toBeNull();
    expect(allowedProviders(ProjectConfig.parse({ id: "p", name: "P" }))).toBeNull();
    expect(allowedProviders(project([]))).toBeNull();
    expect(providerAllowed(project([]), "a")).toBe(true);
  });

  it("limits to the listed accounts", () => {
    const p = project(["b"]);
    expect(allowedProviders(p)).toEqual(["b"]);
    expect(providerAllowed(p, "b")).toBe(true);
    expect(providerAllowed(p, "a")).toBe(false);
    expect(providerNotAllowedMessage(p, "A", ["B"])).toContain("can't use A");
  });

  it("parses an old workspace without the field, and seeds an empty list", () => {
    expect(project().workspace?.providers).toEqual([]);
    expect(seedWorkspace([]).providers).toEqual([]);
  });
});
