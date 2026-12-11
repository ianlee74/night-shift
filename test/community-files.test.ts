import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { ALLOWED_LABELS } from "../src/shared/report.js";

/** The issue forms, PR template and code of conduct that GitHub's Community Standards looks for. */

const root = path.join(import.meta.dirname, "..");
const dir = path.join(root, ".github", "ISSUE_TEMPLATE");
const read = (...p: string[]) => fs.readFileSync(path.join(root, ...p), "utf8");
const forms = fs.readdirSync(dir).filter((f) => f.endsWith(".yml") && f !== "config.yml");
const KNOWN = ["markdown", "textarea", "input", "dropdown", "checkboxes"];

/** True when some "](" is not followed by http, # or mailto:. */
const hasRelativeLink = (text: string) => /\]\((?!https?:|#|mailto:)/.test(text);

describe("issue forms", () => {
  it("has the three forms", () => {
    expect(forms.sort()).toEqual(["bug.yml", "connector.yml", "feature.yml"]);
  });

  for (const f of forms) {
    describe(f, () => {
      const raw = fs.readFileSync(path.join(dir, f), "utf8");
      const form = parse(raw) as {
        name: string;
        description: string;
        type?: string;
        labels?: string[];
        body: { type: string; id?: string; attributes?: { options?: unknown[] } }[];
      };

      it("parses with a name, description and body", () => {
        expect(form.name).toBeTruthy();
        expect(form.description).toBeTruthy();
        expect(form.body.length).toBeGreaterThan(0);
      });

      it("uses known element types and unique ids", () => {
        const ids = form.body.filter((b) => b.type !== "markdown").map((b) => b.id);
        for (const b of form.body) expect(KNOWN).toContain(b.type);
        expect(ids.every(Boolean)).toBe(true);
        expect(new Set(ids).size).toBe(ids.length);
      });

      it("gives dropdowns options and checkboxes labels", () => {
        for (const b of form.body) {
          if (b.type === "dropdown") expect((b.attributes?.options ?? []).length).toBeGreaterThan(0);
          if (b.type === "checkboxes") {
            const opts = (b.attributes?.options ?? []) as { label?: string }[];
            expect(opts.length).toBeGreaterThan(0);
            for (const o of opts) expect(o.label).toBeTruthy();
          }
        }
      });

      it("template labels must never feed a pipeline (SECURITY.md): only bug or enhancement", () => {
        const safe = ALLOWED_LABELS.filter((l) => l !== "from-app");
        expect(safe).toEqual(["bug", "enhancement"]);
        for (const l of form.labels ?? []) expect(safe).toContain(l);
      });

      it("has type Bug or Feature, if any", () => {
        if (form.type !== undefined) expect(["Bug", "Feature"]).toContain(form.type);
      });

      it("has no relative markdown links", () => {
        expect(hasRelativeLink(raw)).toBe(false);
      });
    });
  }
});

describe("issue chooser config", () => {
  const raw = fs.readFileSync(path.join(dir, "config.yml"), "utf8");
  const cfg = parse(raw) as { blank_issues_enabled: boolean; contact_links: { url: string }[] };

  it("keeps blank issues on, and says why", () => {
    expect(cfg.blank_issues_enabled).toBe(true);
    expect(raw).toMatch(/#.*newIssueUrl/);
  });

  it("links to Discussions and private security reporting", () => {
    const urls = cfg.contact_links.map((c) => c.url);
    expect(urls.some((u) => u.includes("/discussions"))).toBe(true);
    expect(urls.some((u) => u.includes("/security/advisories/new"))).toBe(true);
  });
});

describe("pull request template", () => {
  const raw = read(".github", "PULL_REQUEST_TEMPLATE.md");
  it("has the sections and no relative links", () => {
    for (const h of ["## What changed", "## How it was tested", "## Docs", "## Screenshots"]) expect(raw).toContain(h);
    expect(hasRelativeLink(raw)).toBe(false);
  });
});

describe("code of conduct", () => {
  const raw = read("CODE_OF_CONDUCT.md");
  it("is the Contributor Covenant with a contact filled in", () => {
    expect(raw).toContain("Contributor Covenant");
    expect(raw).not.toContain("[INSERT CONTACT METHOD]");
  });
});
