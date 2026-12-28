import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BridgeTool } from "../bridge/mcp.js";
import type { ImageRequest, ImageResult } from "../sdk/index.js";
import type { OwnTools } from "./bridge.js";

/**
 * The make_image tool of agent runs: the Images job's image generator makes a picture, and Night
 * Shift saves it in the run's own folder, where the agent can look at it and use it.
 */

/** The tool's name in a run (Claude Code: `mcp__nightshift__make_image`). */
export const IMAGE_TOOL = "make_image";
/** How many images one run may ask for, counting those that failed (they may be billed too). */
export const IMAGE_MAX_CALLS = 10;
export const IMAGE_NOTE = `You can have a picture made by an image model with the ${IMAGE_TOOL} tool: photos, illustrations, painted or realistic images. It saves the file in your folder; look at it before you rely on it. For diagrams, charts and simple icons, writing an SVG yourself is usually better.`;

const FORMATS: Record<string, NonNullable<ImageRequest["format"]>> = { ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp" };
const EXTENSIONS: Record<string, string[]> = { "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/webp": [".webp"] };
const SIZES: Record<string, string> = { square: "1024x1024", landscape: "1536x1024", portrait: "1024x1536" };

/** Whether a run with these tools may make files: only such a run gets the tool. */
export const mayWrite = (tools: string[]) => tools.some((t) => /^(Write|Edit)\b/.test(t));

/** Where a file the agent named goes: inside `root`, never through a link out of it, nor in a dot folder such as .git. */
export function imagePath(root: string, file: string): string {
  const parts = file.trim().split(/[\\/]+/).filter((p) => p && p !== ".");
  if (!parts.length || path.isAbsolute(file.trim()) || parts.some((p) => p.startsWith(".") || /[<>:"|?*\u0000-\u001f]|[. ]$/.test(p))) throw new Error(`"${file}" isn't a file name in your folder. Give one such as images/cover.png.`);
  const full = path.join(root, ...parts);
  // The nearest folder that's there already says where the rest really is.
  let dir = path.dirname(full);
  while (!fs.existsSync(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir);
  const rel = path.relative(fs.realpathSync(root), fs.realpathSync(dir));
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error(`"${file}" leads out of your folder.`);
  return full;
}

/** `full`, or the first of `name-2`, `name-3`, … that isn't there. */
function free(full: string): string {
  const { dir, name, ext } = path.parse(full);
  let to = full;
  for (let n = 2; fs.existsSync(to); n++) to = path.join(dir, `${name}-${n}${ext}`);
  return to;
}

export function imageTool(o: { root: string; signal: AbortSignal; make(req: ImageRequest): Promise<ImageResult>; log(text: string): void }): OwnTools["own"] {
  let used = 0;
  /** Files this run's calls made: asking for the same name again replaces them, never anything else. */
  const made = new Set<string>();
  const tools: BridgeTool[] = [
    {
      name: IMAGE_TOOL,
      description: `Makes one picture from a description with an image model and saves it in your folder. Returns the file's path. It sees only the prompt, so describe everything: subject, style, colours, composition, any text to show. Asking again with the same file name replaces the picture you made; other files are never replaced. Each picture costs money: at most ${IMAGE_MAX_CALLS} a run.`,
      inputSchema: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "What the picture shows, in full." },
          file: { type: "string", description: "Where to save it in your folder, e.g. images/cover.png (.png, .jpg or .webp). Default: images/image.png." },
          shape: { type: "string", enum: Object.keys(SIZES), description: "Left out: the model chooses." },
        },
        required: ["prompt"],
      },
    },
  ];
  return {
    list: () => tools,
    call: async (_name, args) => {
      const a = (args ?? {}) as { prompt?: unknown; file?: unknown; shape?: unknown };
      const prompt = typeof a.prompt === "string" ? a.prompt.trim() : "";
      if (!prompt) throw new Error("Give a prompt.");
      let file = typeof a.file === "string" && a.file.trim() ? a.file.trim() : "images/image.png";
      if (!FORMATS[path.extname(file).toLowerCase()]) file += ".png";
      // Checked before the picture is paid for.
      imagePath(o.root, file);
      if (used >= IMAGE_MAX_CALLS) throw new Error(`This run has asked for ${IMAGE_MAX_CALLS} images, the most it may; carry on with what you have.`);
      used++;
      const size = typeof a.shape === "string" ? SIZES[a.shape] : undefined;
      const r = await o.make({ prompt, format: FORMATS[path.extname(file).toLowerCase()]!, ...(size ? { size } : {}), signal: o.signal });
      o.signal.throwIfAborted();
      const image = r.images[0];
      if (!image) throw new Error("No image came back.");
      // Some models choose the format themselves: the name says what the file really is.
      const exts = EXTENSIONS[image.mime] ?? [];
      const ext = path.extname(file);
      const want = imagePath(o.root, exts.length && !exts.includes(ext.toLowerCase()) ? `${file.slice(0, -ext.length)}${exts[0]}` : file);
      const to = made.has(want) ? want : free(want);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      // Renamed into place, so a link put there since is replaced rather than followed.
      const tmp = path.join(path.dirname(to), `${randomUUID()}.tmp`);
      try {
        fs.writeFileSync(tmp, Buffer.from(image.base64, "base64"), { flag: "wx" });
        fs.renameSync(tmp, to);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
      made.add(to);
      const shown = to.replace(/\\/g, "/");
      o.log(`made an image${r.model ? ` with ${r.model}` : ""}: ${shown}`);
      return `Saved ${shown} (${image.mime}). Open it to check it if you can see images.`;
    },
  };
}
