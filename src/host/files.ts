import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { outbound } from "../core/outbound.js";
import { isImagePath, IMAGE_EXT, isRemotePath, opensInApp } from "../shared/links.js";

/**
 * Showing a path in the file manager and loading an image for the pop-up. The renderer sends only
 * the text it was shown; everything is resolved and checked here. Nothing is ever run: a path is
 * revealed, or opened with its app only if it's a folder or a document type, and an image comes back as a `data:` URL (the page's CSP allows those).
 */

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 15_000;

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp", ".ico": "image/x-icon" };

export interface FilesDeps {
  /** For tests: in place of a request that refuses this computer and private networks. */
  fetch?: typeof fetch;
  execFile?: (file: string, args: string[], cb: (err: Error | null) => void) => unknown;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

/** The first candidate folder that holds the path, or an absolute path that exists. */
export function resolvePath(dirs: string[], p: string): string {
  const clean = p.trim();
  if (!clean) throw new Error("Not found: (empty path)");
  // Checked before anything looks at it: that alone would sign in to the other computer.
  if (isRemotePath(clean)) throw new Error("That's on another computer. Night Shift only opens files on this one.");
  if (path.isAbsolute(clean) || /^[A-Za-z]:[\\/]/.test(clean)) {
    const abs = path.normalize(clean);
    if (fs.existsSync(abs)) return abs;
    throw new Error(`Not found: ${p}`);
  }
  for (const d of dirs) {
    const f = path.resolve(d, clean);
    if (fs.existsSync(f)) return f;
  }
  throw new Error(`Not found: ${p}`);
}

/** What to do with a path: open a folder, open a document type with its app, or only show anything else. */
export function openTarget(dirs: string[], p: string): { path: string; kind: "folder" | "app" | "shown" } {
  const found = resolvePath(dirs, p);
  if (fs.statSync(found).isDirectory()) return { path: found, kind: "folder" };
  return { path: found, kind: opensInApp(found) ? "app" : "shown" };
}

/** Shows the path in the file manager with it selected (its folder, on Linux). Never opens the file. */
export function revealPath(dirs: string[], p: string, deps: FilesDeps = {}): { path: string } {
  const found = resolvePath(dirs, p);
  const exec = deps.execFile ?? ((f, a, cb) => nodeExecFile(f, a, cb));
  const platform = deps.platform ?? process.platform;
  const done = () => {};
  if (platform === "win32") exec("explorer.exe", [`/select,${found}`], done);
  else if (platform === "darwin") exec("open", ["-R", found], done);
  else exec("xdg-open", [fs.statSync(found).isDirectory() ? found : path.dirname(found)], done);
  return { path: found };
}

export interface LoadedImage {
  dataUrl: string;
  type: string;
  bytes: number;
}

const toDataUrl = (buf: Buffer, type: string): LoadedImage => ({ dataUrl: `data:${type};base64,${buf.toString("base64")}`, type, bytes: buf.length });

export async function loadImage(dirs: string[], src: { url?: string; path?: string }, deps: FilesDeps = {}): Promise<LoadedImage> {
  if (src.url) return loadRemote(src.url, deps);
  if (src.path) return loadLocal(dirs, src.path);
  throw new Error("Say which image: a url or a path.");
}

function loadLocal(dirs: string[], p: string): LoadedImage {
  const found = resolvePath(dirs, p);
  const ext = path.extname(found).toLowerCase();
  if (!isImagePath(found)) throw new Error(`Not an image I can show (${IMAGE_EXT.join(", ")}).`);
  const st = fs.statSync(found);
  if (!st.isFile()) throw new Error("That isn't a file.");
  if (st.size > MAX_IMAGE_BYTES) throw new Error("That image is over 5 MB; open it from its folder instead.");
  return toDataUrl(fs.readFileSync(found), MIME[ext]!);
}

async function loadRemote(url: string, deps: FilesDeps): Promise<LoadedImage> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("That isn't a link I can load.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Only http and https images can be shown.");
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), deps.timeoutMs ?? FETCH_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      // No cookies or credentials go with it. The address comes from text somebody else may have written,
      // so one on this computer or its network isn't asked for.
      const headers = { accept: "image/*" };
      res = await (deps.fetch ? deps.fetch(u.href, { signal: ac.signal, headers }) : outbound(u, { signal: ac.signal, headers }));
    } catch (e) {
      if (ac.signal.aborted) throw new Error("The image took too long to load (over 15 seconds).");
      if (/private network/.test((e as Error).message)) throw new Error("That image is on this computer or your own network, so Night Shift doesn't load it. Use Open in browser.");
      throw new Error(`Couldn't load the image: ${(e as Error).message}`);
    }
    if (!res.ok) throw new Error(`The server answered ${res.status}. If the image is private, use Open in browser.`);
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!type.startsWith("image/")) throw new Error("That link isn't an image.");
    if (type === "image/svg+xml") throw new Error("SVG images aren't shown here; use Open in browser.");
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_IMAGE_BYTES) throw new Error("That image is over 5 MB; use Open in browser.");
    const chunks: Buffer[] = [];
    let total = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > MAX_IMAGE_BYTES) {
          void reader.cancel().catch(() => {});
          throw new Error("That image is over 5 MB; use Open in browser.");
        }
        chunks.push(Buffer.from(value));
      }
    } else {
      const b = Buffer.from(await res.arrayBuffer());
      if (b.length > MAX_IMAGE_BYTES) throw new Error("That image is over 5 MB; use Open in browser.");
      chunks.push(b);
    }
    return toDataUrl(Buffer.concat(chunks), type);
  } catch (e) {
    if (ac.signal.aborted && !/too long/.test((e as Error).message)) throw new Error("The image took too long to load (over 15 seconds).");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
