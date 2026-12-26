import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadImage, MAX_IMAGE_BYTES, openTarget, resolvePath, revealPath } from "../src/host/files.js";

let a: string;
let b: string;
beforeEach(() => {
  a = fs.mkdtempSync(path.join(os.tmpdir(), "ns-files-a-"));
  b = fs.mkdtempSync(path.join(os.tmpdir(), "ns-files-b-"));
});
afterEach(() => {
  fs.rmSync(a, { recursive: true, force: true });
  fs.rmSync(b, { recursive: true, force: true });
});

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const reply = (body: Uint8Array | string, type: string, status = 200) => new Response(body as BodyInit, { status, headers: { "content-type": type } });

describe("openTarget", () => {
  it("classifies folders, documents and programs", () => {
    fs.writeFileSync(path.join(a, "x.html"), "x");
    fs.writeFileSync(path.join(a, "run.bat"), "x");
    fs.mkdirSync(path.join(a, "sub"));
    fs.writeFileSync(path.join(b, "only-b.md"), "x");
    expect(openTarget([a], "x.html")).toEqual({ path: path.join(a, "x.html"), kind: "app" });
    expect(openTarget([a], "sub").kind).toBe("folder");
    expect(openTarget([a], "run.bat").kind).toBe("shown");
    expect(openTarget([a, b], "only-b.md").path).toBe(path.join(b, "only-b.md"));
    expect(() => openTarget([a], "nope.html")).toThrow(/Not found/);
  });
});

describe("resolvePath and revealPath", () => {
  it("looks in each folder in order and says Not found", () => {
    fs.writeFileSync(path.join(b, "only-b.txt"), "x");
    fs.writeFileSync(path.join(a, "both.txt"), "a");
    fs.writeFileSync(path.join(b, "both.txt"), "b");
    expect(resolvePath([a, b], "only-b.txt")).toBe(path.join(b, "only-b.txt"));
    expect(resolvePath([a, b], "both.txt")).toBe(path.join(a, "both.txt"));
    expect(() => resolvePath([a, b], "nope.txt")).toThrow(/Not found: nope\.txt/);
    expect(() => resolvePath([], "nope.txt")).toThrow(/Not found/);
  });

  it("reveals with explorer.exe /select, without a shell", () => {
    fs.writeFileSync(path.join(a, "f.txt"), "x");
    const calls: [string, string[]][] = [];
    const r = revealPath([a], "f.txt", { platform: "win32", execFile: (f, args) => void calls.push([f, args]) });
    expect(r.path).toBe(path.join(a, "f.txt"));
    expect(calls).toEqual([["explorer.exe", [`/select,${path.join(a, "f.txt")}`]]]);
    const mac: [string, string[]][] = [];
    revealPath([a], "f.txt", { platform: "darwin", execFile: (f, args) => void mac.push([f, args]) });
    expect(mac[0]![0]).toBe("open");
    expect(mac[0]![1][0]).toBe("-R");
  });
});

describe("loadImage", () => {
  it("turns a local image into a data URL and refuses others", async () => {
    fs.writeFileSync(path.join(a, "p.png"), PNG);
    const r = await loadImage([a], { path: "p.png" });
    expect(r.type).toBe("image/png");
    expect(r.dataUrl).toBe(`data:image/png;base64,${PNG.toString("base64")}`);
    fs.writeFileSync(path.join(a, "n.txt"), "x");
    fs.writeFileSync(path.join(a, "v.svg"), "<svg/>");
    await expect(loadImage([a], { path: "n.txt" })).rejects.toThrow(/Not an image/);
    await expect(loadImage([a], { path: "v.svg" })).rejects.toThrow(/Not an image/);
    fs.writeFileSync(path.join(a, "big.png"), Buffer.alloc(MAX_IMAGE_BYTES + 1));
    await expect(loadImage([a], { path: "big.png" })).rejects.toThrow(/over 5 MB/);
    await expect(loadImage([a], { path: "gone.png" })).rejects.toThrow(/Not found/);
  });

  it("loads a URL only over http(s), as image/*, within the cap", async () => {
    const ok = await loadImage([], { url: "https://x.test/a.png" }, { fetch: (async () => reply(PNG, "image/png")) as typeof fetch });
    expect(ok.type).toBe("image/png");
    expect(ok.bytes).toBe(PNG.length);
    await expect(loadImage([], { url: "file:///etc/passwd" })).rejects.toThrow(/http/);
    await expect(loadImage([], { url: "ftp://x/a.png" })).rejects.toThrow(/http/);
    await expect(loadImage([], { url: "https://x.test/a" }, { fetch: (async () => reply("<html>", "text/html")) as typeof fetch })).rejects.toThrow(/isn't an image/);
    await expect(loadImage([], { url: "https://x.test/a" }, { fetch: (async () => reply("<svg/>", "image/svg+xml")) as typeof fetch })).rejects.toThrow(/SVG/);
    await expect(loadImage([], { url: "https://x.test/a.png" }, { fetch: (async () => reply(Buffer.alloc(MAX_IMAGE_BYTES + 10), "image/png")) as typeof fetch })).rejects.toThrow(/over 5 MB/);
    await expect(loadImage([], { url: "https://x.test/a.png" }, { fetch: (async () => reply("no", "text/plain", 404)) as typeof fetch })).rejects.toThrow(/404/);
  });

  it("doesn't load one from this computer or its network", async () => {
    for (const url of ["http://127.0.0.1:9/a.png", "http://localhost:9/a.png", "http://192.168.1.1/a.png", "http://intranet/a.png"]) await expect(loadImage([], { url })).rejects.toThrow(/your own network.*Open in browser/);
  });

  it("gives up after the timeout", async () => {
    const hang = ((_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted"))))) as unknown as typeof fetch;
    await expect(loadImage([], { url: "https://x.test/a.png" }, { fetch: hang, timeoutMs: 20 })).rejects.toThrow(/too long/);
  });
});
