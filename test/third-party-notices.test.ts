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
const stableView = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("### ") || line.startsWith("- License: "))
    .join("\n");
const shipped = Object.entries(l.packages).filter(
  ([k, e]) => k && !e.dev && (!e.os || e.os.includes("win32")) && (!e.cpu || e.cpu.includes("x64")),
);

describe("third-party notices", () => {
  it("is up to date with the lockfile (run `npm run notices`)", () => {
    expect(
      stableView(read("THIRD-PARTY-NOTICES.md")) === stableView(fresh()),
      "THIRD-PARTY-NOTICES.md is out of date. Run: npm run notices",
    ).toBe(true);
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

  it("lists no vendor SDK and no proprietary section", () => {
    const text = read("THIRD-PARTY-NOTICES.md");
    expect(text).not.toContain("### @anthropic-ai/");
    expect(text).not.toContain("Proprietary components");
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
