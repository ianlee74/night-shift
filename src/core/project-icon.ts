/** Project icons: what the host accepts (PNG, JPEG, WebP by magic bytes, up to 256 KB). Pure. */

export const ICON_MAX_BYTES = 256 * 1024;
export type IconMime = "image/png" | "image/jpeg" | "image/webp";
export interface ProjectIcon {
  mime: IconMime;
  bytes: Uint8Array;
}

export class IconError extends Error {}

export function sniffImage(b: Uint8Array): IconMime | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

export function iconOf(bytes: Uint8Array): ProjectIcon {
  const mime = sniffImage(bytes);
  if (!mime) throw new IconError("An icon must be a PNG, JPEG or WebP image.");
  if (bytes.length > ICON_MAX_BYTES) throw new IconError(`The icon is ${Math.ceil(bytes.length / 1024)} KB; the most is 256 KB. Use a smaller image (256×256 is plenty).`);
  return { mime, bytes };
}

/** Base64, or a data: URL with base64 data. The declared type is ignored. */
export function iconFromInput(input: string): ProjectIcon {
  let text = input.trim();
  const m = /^data:[^,]*;base64,/i.exec(text);
  if (m) text = text.slice(m[0].length);
  if (!text || !/^[A-Za-z0-9+/\s]*=*$/.test(text)) throw new IconError("An icon must be a PNG, JPEG or WebP image.");
  return iconOf(new Uint8Array(Buffer.from(text, "base64")));
}

export function toDataUrl(icon: { mime: string; bytes: Uint8Array }): string {
  return `data:${icon.mime};base64,${Buffer.from(icon.bytes).toString("base64")}`;
}

export function iconExt(mime: string): string {
  return mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png";
}
