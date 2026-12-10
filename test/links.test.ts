import { describe, expect, it } from "vitest";
import { isImagePath, isImageUrl, linkify, opensInApp } from "../src/shared/links.js";

describe("opensInApp", () => {
  it("allows document types by their final extension", () => {
    for (const p of ["a.HTML", "x/y.md", "C:\\r\\report.pdf", "p.png", "a.html."]) expect(opensInApp(p), p).toBe(true);
  });
  it("refuses anything that could run", () => {
    for (const p of ["a.exe", "a.bat", "a.cmd", "a.ps1", "a.js", "a.vbs", "a.lnk", "a.url", "a.hta", "report.html.exe", "a.exe:b.html", "Makefile", ".env"])
      expect(opensInApp(p), p).toBe(false);
  });
});

const kinds = (s: string) => linkify(s).filter((t) => t.t !== "text");

describe("linkify", () => {
  it("finds URLs and leaves trailing punctuation out", () => {
    const t = linkify("See https://example.com/a, and (https://example.com/b).");
    expect(t.filter((x) => x.t === "url").map((x) => x.v)).toEqual(["https://example.com/a", "https://example.com/b"]);
    expect(t.map((x) => x.v).join("")).toBe("See https://example.com/a, and (https://example.com/b).");
  });

  it("keeps a balanced parenthesis in a URL", () => {
    expect(kinds("https://en.wikipedia.org/wiki/Foo_(bar)")[0]!.v).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
  });

  it("finds Windows, file:/// and relative paths, and drops :line when opening", () => {
    const w = kinds("Open C:\\Code\\app\\main.ts now");
    expect(w[0]).toMatchObject({ t: "path", v: "C:\\Code\\app\\main.ts", open: "C:\\Code\\app\\main.ts" });
    expect(kinds("C:/a/b.png")[0]).toMatchObject({ t: "path", image: true });
    expect(kinds("file:///C:/a/b.txt")[0]).toMatchObject({ t: "path", open: "C:/a/b.txt" });
    expect(kinds("see src/core/engine.ts:12:3 please")[0]).toMatchObject({ t: "path", v: "src/core/engine.ts:12:3", open: "src/core/engine.ts" });
    expect(kinds("in src/core/")[0]).toMatchObject({ t: "path", open: "src/core/" });
  });

  it("finds a quoted path with spaces", () => {
    const t = linkify("Look at `C:\\My Docs\\a b.png` or \"my dir/file x.txt\".");
    const p = t.filter((x) => x.t === "path");
    expect(p.map((x) => x.v)).toEqual(["C:\\My Docs\\a b.png", "my dir/file x.txt"]);
    expect(p[0]).toMatchObject({ image: true });
  });

  it("detects images", () => {
    expect(isImageUrl("https://x.com/a.PNG?raw=1#top")).toBe(true);
    expect(isImageUrl("https://github.com/user-attachments/assets/abc-123")).toBe(true);
    expect(isImageUrl("https://x.com/a.svg")).toBe(false);
    expect(isImageUrl("https://x.com/page")).toBe(false);
    expect(isImagePath("a/b.webp")).toBe(true);
    expect(isImagePath("a/b.svg")).toBe(false);
    expect(kinds("https://x.com/a.png")[0]).toMatchObject({ t: "url", image: true });
  });

  it("has no false positives on and/or, versions or e.g.", () => {
    expect(kinds("use this and/or that, e.g. version 1.2.3 or 1/2, w/o it")).toEqual([]);
  });
});
