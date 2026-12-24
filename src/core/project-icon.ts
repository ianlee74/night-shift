import { checkSvg, looksLikeSvg } from "./svg-icon.js";

/** Project icons: what the host accepts (PNG, JPEG and WebP by magic bytes, SVG by its root element, up to 256 KB). Pure. */

export const ICON_MAX_BYTES = 256 * 1024;
export type IconMime = "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
export interface ProjectIcon {
  mime: IconMime;
  bytes: Uint8Array;
}

/** Why an icon was refused: not an accepted type, too big, or an SVG that can't be used. */
export class IconError extends Error {
  constructor(
    public code: "type" | "size" | "svg",
    message: string,
  ) {
    super(message);
  }
}

const wrongType = () => new IconError("type", "An icon must be a PNG, JPEG, WebP or SVG image.");

export function sniffImage(b: Uint8Array): IconMime | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (looksLikeSvg(b)) return "image/svg+xml";
  return null;
}

export function iconOf(bytes: Uint8Array): ProjectIcon {
  const mime = sniffImage(bytes);
  if (!mime) throw wrongType();
  const svg = mime === "image/svg+xml";
  if (bytes.length > ICON_MAX_BYTES) throw new IconError("size", `The icon is ${Math.ceil(bytes.length / 1024)} KB; the most is 256 KB. ${svg ? "Simplify the SVG, or use a 256×256 PNG." : "Use a smaller image (256×256 is plenty)."}`);
  const problem = svg ? checkSvg(bytes) : null;
  if (problem) throw new IconError("svg", problem);
  return { mime, bytes };
}

/** Base64, or a data: URL with base64 data. The declared type is ignored. */
export function iconFromInput(input: string): ProjectIcon {
  let text = input.trim();
  const m = /^data:[^,]*;base64,/i.exec(text);
  if (m) text = text.slice(m[0].length);
  if (!text || !/^[A-Za-z0-9+/\s]*=*$/.test(text)) throw wrongType();
  return iconOf(new Uint8Array(Buffer.from(text, "base64")));
}

export function toDataUrl(icon: { mime: string; bytes: Uint8Array }): string {
  return `data:${icon.mime};base64,${Buffer.from(icon.bytes).toString("base64")}`;
}

export function iconExt(mime: string): string {
  return mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : mime === "image/svg+xml" ? "svg" : "png";
}
