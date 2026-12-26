import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (v: string) => Buffer.from(`enc:${v}`),
    decryptStringAsync: async (b: Buffer) => ({ result: b.toString().slice(4), shouldReEncrypt: false }),
  },
}));
const { SecretFile } = await import("../src/main/secrets.js");

/** A secrets file that can't be read must never be taken for an empty one: the next save would wipe it. */

let dir = "";
let file = "";
const logs: string[] = [];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-sec-"));
  file = path.join(dir, "secrets.json");
  logs.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});
const make = () => new SecretFile(file, (m) => logs.push(m));

describe("the secrets file", () => {
  it("starts empty, saves and deletes, and a deleted secret is gone from the backup too", async () => {
    const s = make();
    expect(s.list()).toEqual([]);
    await s.set("a", "1");
    await s.set("b", "2");
    expect(await s.get("a")).toBe("1");
    s.delete("a");
    expect(s.list()).toEqual(["b"]);
    expect(Object.keys(JSON.parse(fs.readFileSync(`${file}.bak`, "utf8")))).toEqual(["b"]);
  });

  it("a file that can't be opened is an error, and the save after it keeps everything", async () => {
    const s = make();
    await s.set("a", "1");
    const real = fs.readFileSync;
    const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((p: string, o: never) => {
      if (p === file) throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
      return real(p, o);
    }) as never);
    await expect(s.set("b", "2")).rejects.toThrow(/can't be read right now/);
    spy.mockRestore();
    await s.set("b", "2");
    expect(s.list()).toEqual(["a", "b"]);
  });

  it("a damaged file is kept aside and the backup used", async () => {
    await make().set("a", "1");
    fs.writeFileSync(file, "\0\0\0");
    const s = make();
    expect(await s.get("a")).toBe("1");
    expect(fs.readdirSync(dir).some((f) => f.startsWith("secrets.json.damaged-"))).toBe(true);
    expect(logs[0]).toMatch(/was damaged/);
    await s.set("b", "2");
    expect(s.list()).toEqual(["a", "b"]);
  });
});
