/**
 * A small zip reader and writer on node:zlib. Host/core only: never import it from the renderer.
 * The reader treats archives as hostile: it parses the central directory, refuses encryption,
 * zip64, odd methods and unsafe names, and caps entry counts and sizes (also while inflating).
 * Nothing is written to disk from an entry name.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";

export class ZipError extends Error {}

export interface ZipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}
export const ZIP_LIMITS: ZipLimits = { maxEntries: 200, maxEntryBytes: 10 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024 };
/** The most zip data the host takes in. */
export const ZIP_INPUT_MAX = 25 * 1024 * 1024;

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** True when the bytes start with a zip local file header. */
export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;
}

export function writeZip(entries: { name: string; data: Uint8Array }[], date: Date = new Date()): Uint8Array {
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dosDate = (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const raw = Buffer.from(e.data.buffer, e.data.byteOffset, e.data.byteLength);
    let body: Buffer = raw;
    let method = 0;
    if (raw.length) {
      const d = deflateRawSync(raw);
      if (d.length < raw.length) {
        body = d;
        method = 8;
      }
    }
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // utf-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt16LE(dosTime, 12);
    c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, dir, end]));
}

function badName(name: string): boolean {
  if (!name || name.includes("\0") || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) return true;
  return name.split("/").some((seg) => seg === "..");
}

export function readZip(bytes: Uint8Array, limits: Partial<ZipLimits> = {}): Map<string, Uint8Array> {
  const lim = { ...ZIP_LIMITS, ...limits };
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 22) throw new ZipError("That isn't a zip file.");
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("That isn't a zip file (no end-of-archive record).");
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === 0x07064b50) throw new ZipError("Zip64 archives aren't supported.");
  const count = buf.readUInt16LE(eocd + 10);
  const dirSize = buf.readUInt32LE(eocd + 12);
  const dirOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) throw new ZipError("Zip64 archives aren't supported.");
  if (count > lim.maxEntries) throw new ZipError(`The zip has too many files (${count}; the most is ${lim.maxEntries}).`);
  if (dirOffset + dirSize > eocd) throw new ZipError("The zip is damaged (bad directory).");
  const out = new Map<string, Uint8Array>();
  let pos = dirOffset;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw new ZipError("The zip is damaged (bad directory entry).");
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const csize = buf.readUInt32LE(pos + 20);
    const usize = buf.readUInt32LE(pos + 24);
    const nlen = buf.readUInt16LE(pos + 28);
    const xlen = buf.readUInt16LE(pos + 30);
    const clen = buf.readUInt16LE(pos + 32);
    const disk = buf.readUInt16LE(pos + 34);
    const lho = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nlen > buf.length) throw new ZipError("The zip is damaged (bad directory entry).");
    const name = buf.toString("utf8", pos + 46, pos + 46 + nlen);
    pos += 46 + nlen + xlen + clen;
    if (csize === 0xffffffff || usize === 0xffffffff || lho === 0xffffffff || disk === 0xffff) throw new ZipError("Zip64 archives aren't supported.");
    if (flags & 1) throw new ZipError("Encrypted zips aren't supported.");
    if (method !== 0 && method !== 8) throw new ZipError(`The zip uses an unsupported compression method (${method}).`);
    if (badName(name.endsWith("/") ? name.slice(0, -1) || "x" : name)) throw new ZipError(`The zip has an unsafe file name: ${JSON.stringify(name)}.`);
    if (out.has(name)) throw new ZipError(`The zip has the file ${name} twice.`);
    if (name.endsWith("/")) continue;
    if (usize > lim.maxEntryBytes) throw new ZipError(`${name} is too big (the most is ${Math.round(lim.maxEntryBytes / 1024 / 1024)} MB).`);
    total += usize;
    if (total > lim.maxTotalBytes) throw new ZipError("The zip's files are too big in total.");
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) throw new ZipError("The zip is damaged (bad file header).");
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    if (start + csize > buf.length) throw new ZipError("The zip is damaged (a file runs past the end).");
    const raw = buf.subarray(start, start + csize);
    let data: Buffer;
    if (method === 0) {
      data = raw;
    } else {
      try {
        data = inflateRawSync(raw, { maxOutputLength: Math.max(1, Math.min(usize, lim.maxEntryBytes)) });
      } catch (err) {
        throw new ZipError(`${name} can't be unpacked (${(err as Error).message}).`);
      }
    }
    if (data.length !== usize) throw new ZipError(`${name} doesn't match its recorded size.`);
    if (crc32(data) !== crc) throw new ZipError(`${name} is damaged (checksum mismatch).`);
    out.set(name, new Uint8Array(data));
  }
  return out;
}
