import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProjectConfig } from "../src/projectConfig.js";

describe("project config", () => {
  it("accepts the Reckless Realms example and fills defaults", () => {
    const r = parseProjectConfig(fs.readFileSync("examples/reckless-realms.project.yaml", "utf8"));
    if (!r.ok) throw new Error(r.errors.join("\n"));
    expect(r.config.labels.ready).toBe("AI READY");
    expect(Object.keys(r.config.labels).sort()).toEqual(["manual_review", "needs_triage", "question", "ready"]);
    expect(r.config.jobs.pull_requests.ticket_prs).toBe("together");
    expect(r.config.jobs.implementation.approval).toBe("never");
    expect(r.config.jobs.pull_requests.creator_grace_min).toBe(10);
    expect(r.config.jobs.implementation.interval_min).toBe(5);
  });

  it("fills every default for a minimal config", () => {
    const r = parseProjectConfig("version: 1\nname: X\nrepos:\n  - { repo: a/b, short: b, default: true }\n");
    if (!r.ok) throw new Error(r.errors.join("\n"));
    expect(r.config.labels.ready).toBe("ai-ready");
    expect(r.config.jobs.triage).toMatchObject({ enabled: true, cap_per_instance: 3, claim_hours: 2 });
    expect(r.config.jobs.pull_requests.merge_order).toEqual([]);
  });

  it("reports precise errors", () => {
    const bad = parseProjectConfig(
      [
        "version: 1",
        "name: X",
        "repos:",
        "  - { repo: a/b, short: b }",
        "  - { repo: nope, short: b, checkout: 'zzz:sub/' }",
        "jobs: { pull_requests: { merge_order: [q] } }",
      ].join("\n"),
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    const text = bad.errors.join("\n");
    expect(text).toMatch(/repos\.1\.repo: must be owner\/name/);
    expect(text).toMatch(/exactly one repo must have default: true/);
    expect(text).toMatch(/duplicate short name b/);
    expect(text).toMatch(/unknown repo zzz/);
    expect(text).toMatch(/merge_order\.0: unknown repo q/);
  });

  it("rejects bad YAML", () => {
    const r = parseProjectConfig("version: [1");
    expect(r.ok).toBe(false);
  });
});
