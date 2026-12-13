import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ZipError, crc32, isZip, readZip, writeZip } from "../src/core/zip.js";

const u8 = (s: string) => new Uint8Array(Buffer.from(s));
const DATE = new Date(2024, 0, 2, 3, 4, 6);

/** A one-entry zip built by hand, so hostile fields can be set. */
function raw(o: { name?: string; data?: Uint8Array; method?: number; flags?: number; crc?: number; usize?: number; csize?: number; body?: Uint8Array } = {}): Uint8Array {
  const name = Buffer.from(o.name ?? "a.txt");
  const data = Buffer.from(o.data ?? u8("hello"));
  const body = Buffer.from(o.body ?? (o.method === 8 ? deflateRawSync(data) : data));
  const method = o.method ?? 0;
  const crc = o.crc ?? crc32(data);
  const usize = o.usize ?? data.length;
  const csize = o.csize ?? body.length;
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4);
  lh.writeUInt16LE(o.flags ?? 0, 6);
  lh.writeUInt16LE(method, 8);
  lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(csize, 18);
  lh.writeUInt32LE(usize, 22);
  lh.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(o.flags ?? 0, 8);
  cd.writeUInt16LE(method, 10);
  cd.writeUInt32LE(crc, 16);
  cd.writeUInt32LE(csize, 20);
  cd.writeUInt32LE(usize, 24);
  cd.writeUInt16LE(name.length, 28);
  const local = Buffer.concat([lh, name, body]);
  const dir = Buffer.concat([cd, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(local.length, 16);
  return new Uint8Array(Buffer.concat([local, dir, end]));
}

describe("zip", () => {
  it("round-trips stored and deflated entries, deterministically", () => {
    const entries = [
      { name: "project.yaml", data: u8("a: 1\n".repeat(200)) },
      { name: "icon.png", data: new Uint8Array([0x89, 0x50, 1, 2, 3]) },
      { name: "empty.txt", data: new Uint8Array() },
    ];
    const z = writeZip(entries, DATE);
    expect(isZip(z)).toBe(true);
    expect(Buffer.from(writeZip(entries, DATE)).equals(Buffer.from(z))).toBe(true);
    const back = readZip(z);
    expect([...back.keys()]).toEqual(["project.yaml", "icon.png", "empty.txt"]);
    for (const e of entries) expect(Array.from(back.get(e.name)!)).toEqual(Array.from(e.data));
  });

  it("reads a hand-built stored and deflated entry", () => {
    expect(Buffer.from(readZip(raw()).get("a.txt")!).toString()).toBe("hello");
    expect(Buffer.from(readZip(raw({ method: 8 })).get("a.txt")!).toString()).toBe("hello");
  });

  it("refuses what isn't a zip, or is cut short", () => {
    expect(() => readZip(u8("not a zip at all, just text, long enough"))).toThrow(ZipError);
    const z = raw();
    expect(() => readZip(z.subarray(0, z.length - 5))).toThrow(ZipError);
  });

  it.each(["../x", "/x", "C:/x", "a\\b", "a/../b"])("refuses the name %s", (name) => {
    expect(() => readZip(raw({ name }))).toThrow(/unsafe file name/);
  });

  it("refuses duplicates", () => {
    const buf = Buffer.from(writeZip([{ name: "a", data: u8("1") }, { name: "b", data: u8("2") }], DATE));
    // Rename b to a in the headers (the names are the only "b" bytes: the data is "1" and "2").
    let at = buf.indexOf("b");
    while (at >= 0) {
      buf[at] = 0x61;
      at = buf.indexOf("b", at + 1);
    }
    expect(() => readZip(new Uint8Array(buf))).toThrow(/twice/);
  });

  it("refuses encryption, zip64 markers and other methods", () => {
    expect(() => readZip(raw({ flags: 1 }))).toThrow(/Encrypted/);
    expect(() => readZip(raw({ usize: 0xffffffff }))).toThrow(/Zip64/);
    expect(() => readZip(raw({ method: 12 }))).toThrow(/compression method/);
  });

  it("refuses a checksum or size mismatch", () => {
    expect(() => readZip(raw({ crc: 1 }))).toThrow(/checksum/);
    expect(() => readZip(raw({ method: 8, usize: 3 }))).toThrow(ZipError);
  });

  it("refuses a zip bomb, too many entries and too big an entry", () => {
    const body = deflateRawSync(new Uint8Array(20 * 1024 * 1024));
    expect(() => readZip(raw({ method: 8, data: new Uint8Array(1), body, usize: 10, crc: crc32(new Uint8Array(1)) }))).toThrow(ZipError);
    const many = writeZip(Array.from({ length: 5 }, (_, i) => ({ name: `f${i}`, data: u8("x") })), DATE);
    expect(() => readZip(many, { maxEntries: 4 })).toThrow(/too many/);
    expect(() => readZip(writeZip([{ name: "a", data: new Uint8Array(100) }], DATE), { maxEntryBytes: 50 })).toThrow(/too big/);
  });

  it("skips directory entries", () => {
    expect(readZip(writeZip([{ name: "d/", data: new Uint8Array() }, { name: "d/a", data: u8("x") }], DATE)).has("d/")).toBe(false);
  });
});
