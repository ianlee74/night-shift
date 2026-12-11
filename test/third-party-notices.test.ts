import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { buildNotices, type Lock } from "../src/shared/notices.js";
import { lock, readPkg } from "../scripts/third-party-notices.js";

const root = path.join(import.meta.dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");
const l: Lock = lock();
const fresh = () => buildNotices(l, readPkg);
const shipped = Object.entries(l.packages).filter(
  ([k, e]) => k && !e.dev && (!e.os || e.os.includes("win32")) && (!e.cpu || e.cpu.includes("x64")),
);

describe("third-party notices", () => {
  it("is up to date with the lockfile (run `npm run notices`)", () => {
    expect(read("THIRD-PARTY-NOTICES.md") === fresh(), "THIRD-PARTY-NOTICES.md is out of date. Run: npm run notices").toBe(true);
  });

  it("lists every production package that ships for win32-x64", () => {
    const text = read("THIRD-PARTY-NOTICES.md");
    for (const [k] of shipped) {
      const n = k.slice(k.lastIndexOf("node_modules/") + 13);
      expect(text, n).toContain(`### ${n} `);
    }
  });

  it("lists the packages the renderer bundles", () => {
    const text = read("THIRD-PARTY-NOTICES.md");
    for (const n of ["react", "react-dom", "scheduler"]) expect(text).toContain(`### ${n} `);
  });

  it("puts the Agent SDK under the proprietary heading", () => {
    const text = read("THIRD-PARTY-NOTICES.md");
    const at = text.indexOf("## Proprietary components (not open source)");
    expect(at).toBeGreaterThan(0);
    expect(text.indexOf("### @anthropic-ai/claude-agent-sdk ")).toBeGreaterThan(at);
    expect(text.indexOf("### @anthropic-ai/sdk ")).toBeLessThan(at);
  });

  it("declares the MIT license", () => {
    expect(JSON.parse(read("package.json")).license).toBe("MIT");
    const lic = read("LICENSE");
    expect(lic.startsWith("MIT License")).toBe(true);
    expect(lic).toContain("Permission is hereby granted, free of charge");
  });

  it("ships both files with the installer", () => {
    const cfg = parse(read("electron-builder.yml")) as { extraResources: { from: string; to: string }[] };
    expect(cfg.extraResources).toEqual(
      expect.arrayContaining([
        { from: "LICENSE", to: "LICENSE.txt" },
        { from: "THIRD-PARTY-NOTICES.md", to: "THIRD-PARTY-NOTICES.md" },
      ]),
    );
  });
});
