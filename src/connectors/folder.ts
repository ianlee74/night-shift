import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { defineConnector, type ConnectorImpl, type IntakeItem, type ToolDef, type UndoHint } from "../sdk/index.js";
import { cant } from "../core/step-errors.js";

/**
 * Folder connector: a directory on this machine (or a shared drive).
 *
 * - Intake offers each file matching the include/exclude globs once. Its ref is the path relative
 *   to the folder (with `/`) and its version is a hash of the content, so the core's "already
 *   taken in" record does the once-only part. Changed files are ignored by default, so a builder
 *   that edits its own file doesn't bring it back in.
 * - A file a pipeline's own action wrote, appended to, moved or copied (write/append/move/copy say
 *   `creates`) is never taken in by that pipeline's triggers, even when it lands in a watched folder.
 * - A file is offered only once its size and modified time have settled, so a file still being
 *   copied isn't taken in half-written. Empty files aren't offered at all: a file made with
 *   "New > Text Document" is empty until it's first saved, and is offered once it has content.
 * - `fs.watch` makes polls happen sooner; the poll's full rescan is what counts.
 * - Tools read and change files under the folder only. Paths that leave it (absolute, `..`,
 *   symlinks or junctions) are refused, and `.night-shift/` (its trash) is Night Shift's own.
 * - Undoing a change first checks that the file is still as the change left it (`expect`). If someone
 *   has edited it since, it's left alone.
 * - There is no built-in layout: what happens to a file afterwards is up to the pipeline.
 */

const RESERVED = ".night-shift";
const MAX_LIST = 2000;
const FILE_PATTERN =
  "A file pattern, relative to the folder, with / between folders. * matches any name and ** any number of folders, e.g. *.pdf (PDFs at the top), **/*.pdf (PDFs anywhere) or inbox/** (everything in inbox).";

/** Names that mean a device in every folder on Windows, with any extension: writing to NUL loses the text. */
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;

/** Whether `p` is `root` or in it. (A drive or a share is a root too, and its path already ends in a separator.) */
export function inside(root: string, p: string): boolean {
  const r = path.relative(root, p);
  return !path.isAbsolute(r) && r !== ".." && !r.startsWith(`..${path.sep}`);
}

const NONE = "none";
const expected = (z: any) =>
  z
    .string()
    .regex(/^(none|[0-9a-f]{64})$/, "none, or a SHA-256 in hex")
    .optional()
    .describe("Optional, used when undoing. The SHA-256 of what should be in the file now, or none when there should be no file. If it's different, the file is left alone and the call fails.")
    .meta({ title: "Only if unchanged" });

const filePath = (z: any, what = "The file's path") => z.string().min(1).describe(`${what}, relative to the folder, e.g. reports/today.md.`).meta({ title: "Path" });

/** The folder's tools: every input is described, so the app can draw a form for it. */
export function folderTools(): ToolDef[] {
  return [
    {
      name: "list",
      access: "read",
      description: "Lists files under a folder path (recursive), with size and modified time. Paths are relative to the connector's folder.",
      input: (z) =>
        z.object({
          dir: z.string().default("").describe("The folder to list, relative to the connector's folder, e.g. inbox. Empty lists the whole folder.").meta({ title: "Folder" }),
          glob: z.string().optional().describe("Only files matching this pattern, e.g. *.pdf or **/*.md. Empty lists every file.").meta({ title: "Pattern" }),
        }),
    },
    {
      name: "read",
      access: "read",
      description: "Reads a text file. Large files are cut at maxKb.",
      input: (z) =>
        z.object({
          path: filePath(z),
          maxKb: z.number().int().min(1).max(4096).default(512).describe("Where to cut a large file, in kilobytes, 1 to 4096, e.g. 512.").meta({ title: "Largest size (KB)" }),
        }),
    },
    {
      name: "write",
      access: "write",
      creates: { ref: "{{path}}" },
      description: "Writes a text file, creating folders as needed. Replaces an existing file unless overwrite is false.",
      input: (z) =>
        z.object({
          path: filePath(z, "Where to write the file"),
          content: z.string().describe("The file's text."),
          overwrite: z.boolean().default(true).describe("On: replace a file already there. Off: fail if there is one."),
        }),
    },
    {
      name: "append",
      access: "write",
      creates: { ref: "{{path}}" },
      description: "Adds text to the end of a file (creating it if needed).",
      input: (z) => z.object({ path: filePath(z, "The file to add to"), content: z.string().describe("The text to add at the end of the file.") }),
    },
    {
      name: "move",
      access: "write",
      creates: { ref: "{{to}}" },
      description: "Moves a file to another path in the folder, creating folders as needed.",
      input: (z) =>
        z.object({
          from: z.string().min(1).describe("The file to move, relative to the folder, e.g. inbox/a.pdf.").meta({ title: "From" }),
          to: z.string().min(1).describe("Where it goes, relative to the folder, e.g. done/a.pdf.").meta({ title: "To" }),
          overwrite: z.boolean().default(false).describe("On: replace a file already at the new path. Off: fail if there is one."),
        }),
    },
    {
      name: "copy",
      access: "write",
      creates: { ref: "{{to}}" },
      description: "Copies a file to another path in the folder, creating folders as needed.",
      input: (z) =>
        z.object({
          from: z.string().min(1).describe("The file to copy, relative to the folder, e.g. inbox/a.pdf.").meta({ title: "From" }),
          to: z.string().min(1).describe("Where the copy goes, relative to the folder, e.g. backup/a.pdf.").meta({ title: "To" }),
          overwrite: z.boolean().default(false).describe("On: replace a file already at the new path. Off: fail if there is one."),
        }),
    },
    {
      name: "rename",
      access: "write",
      creates: { ref: "{{to}}" },
      description: "Renames a file in place (a new file name, same folder).",
      input: (z) => z.object({ path: filePath(z, "The file to rename"), name: z.string().min(1).describe("The new file name only, with no folder, e.g. final.md.").meta({ title: "New name" }) }),
    },
    {
      name: "delete",
      access: "write",
      description: "Deletes a file by moving it to the folder's .night-shift/trash, so it can be recovered.",
      input: (z) => z.object({ path: filePath(z, "The file to delete"), expect: expected(z) }),
    },
    {
      name: "restore",
      access: "write",
      creates: { ref: "{{restored}}" },
      description: "Puts a file back from .night-shift/trash (a deleted file, or the copy kept before a change), replacing what's at path. A copy of what it replaces is kept there too.",
      input: (z) =>
        z.object({
          backup: z.string().min(1).describe("The kept copy to put back, relative to the folder, e.g. .night-shift/trash/2026-05-01/a.md.").meta({ title: "Kept copy" }),
          path: filePath(z, "Where to put it back"),
          expect: expected(z),
        }),
    },
  ];
}

export interface FolderQuery {
  include?: string[];
  exclude?: string[];
}

export class PathError extends Error {
  code = "bad_path";
}

export default defineConnector({
  kind: "connector",
  type: "folder",
  title: "Folder",
  description: "Files in a folder. New files become work; tools list, read, write and move files inside it.",
  changedItems: "ignore",
  configSchema: (z) =>
    z.object({
      dir: z
        .string()
        .min(1, "Choose a folder")
        .describe("The folder to watch, on this computer or a shared drive. New files in it (and in folders inside it) become work.")
        .meta({ title: "Folder" }),
      /** Globs (relative, `/`-separated) a file must match to be taken in. */
      include: z
        .array(z.string().min(1, "Type a file pattern, or remove this entry").describe(FILE_PATTERN))
        .default(["**/*"])
        .describe("Only files matching one of these patterns become work. The default, **/*, takes every file in the folder and the folders inside it.")
        .meta({ title: "Take in files matching" }),
      exclude: z
        .array(z.string().min(1, "Type a file pattern, or remove this entry").describe(FILE_PATTERN))
        .default([])
        .describe("Files matching any of these patterns are skipped, even if they match the list above. Leave it empty to skip none.")
        .meta({ title: "Skip files matching" }),
      /** Text up to this size goes into the work item's description; larger files are read with tools. */
      maxBodyKb: z
        .number()
        .int("Type a whole number")
        .min(0, "Use 0 to 4096 KB")
        .max(4096, "Use 0 to 4096 KB")
        .default(100)
        .describe("A text file up to this size, in kilobytes, is copied into the work item's description. Larger files are opened when the work needs them. 0 never copies a file in.")
        .meta({ title: "Copy text into the work item up to (KB)" }),
      /** Files larger than this are never taken in. */
      maxFileMb: z
        .number()
        .int("Type a whole number")
        .min(1, "Use 1 to 2048 MB")
        .max(2048, "Use 1 to 2048 MB")
        .default(50)
        .describe("Files bigger than this, in megabytes, are never taken in.")
        .meta({ title: "Largest file (MB)" }),
      /** A file is offered once its size and modified time are this old. */
      settleMs: z
        .number()
        .int("Type a whole number")
        .min(0, "Use 0 to 600000 milliseconds")
        .max(600_000, "Use 0 to 600000 milliseconds")
        .default(2000)
        .describe("How long a file must stay unchanged, in milliseconds (1000 is one second), before it is taken in, so a file still being copied isn't picked up half-written.")
        .meta({ title: "Wait for files to settle (ms)" }),
      watch: z
        .boolean()
        .default(true)
        .describe("Notice new files as soon as they appear. Off: the folder is only checked at the regular interval.")
        .meta({ title: "Watch for changes" }),
    }),
  intakeQuery: (z) =>
    z
      .object({
        include: z
          .array(z.string().describe(FILE_PATTERN))
          .optional()
          .describe("Only files matching one of these patterns. When set, these replace the connector's own list; leave it empty to use the connector's list.")
          .meta({ title: "Take in files matching" }),
        exclude: z
          .array(z.string().describe(FILE_PATTERN))
          .optional()
          .describe("Also skip files matching these patterns, on top of the ones the connector already skips.")
          .meta({ title: "Also skip files matching" }),
      })
      .describe("Which of the folder's files to take in.")
      .meta({ title: "Which files" }),
  create(ctx) {
    const cfg = ctx.config as {
      dir: string;
      include: string[];
      exclude: string[];
      maxBodyKb: number;
      maxFileMb: number;
      settleMs: number;
      watch: boolean;
    };
    const root = path.resolve(cfg.dir);
    const f = new FolderFs(root);
    let watcher: fs.FSWatcher | null = null;
    let settleTimer: NodeJS.Timeout | null = null;
    const wake = () => ctx.changed?.();

    if (cfg.watch && fs.existsSync(root)) {
      try {
        watcher = fs.watch(root, { recursive: true }, (_e, name) => {
          const rel = name ? String(name).replaceAll("\\", "/") : "";
          if (rel === RESERVED || rel.startsWith(`${RESERVED}/`)) return;
          wake();
        });
        watcher.on("error", (e) => {
          ctx.log(`watch stopped: ${e.message}; new files are still found by the regular scan`);
          watcher?.close();
          watcher = null;
        });
      } catch (e) {
        ctx.log(`can't watch ${root}: ${(e as Error).message}; new files are still found by the regular scan`);
      }
    }

    const matches = (rel: string, q: FolderQuery) => {
      const inc = q.include?.length ? q.include : cfg.include;
      const exc = [...cfg.exclude, ...(q.exclude ?? [])];
      return inc.some((g) => glob(rel, g)) && !exc.some((g) => glob(rel, g));
    };

    const impl: ConnectorImpl = {
      tools: folderTools,

      async call(tool, input, cctx) {
        const a = input as Record<string, any>;
        // Copies for undo are only worth keeping when a work item could be cancelled.
        f.backups = cctx?.workId !== undefined;
        switch (tool) {
          case "list":
            return f.list(a.dir ?? "", a.glob);
          case "read":
            return f.read(a.path, a.maxKb ?? 512);
          case "write":
            return f.write(a.path, a.content, a.overwrite ?? true);
          case "append":
            return f.append(a.path, a.content);
          case "move":
            return f.move(a.from, a.to, a.overwrite ?? false, false);
          case "copy":
            return f.move(a.from, a.to, a.overwrite ?? false, true);
          case "rename": {
            if (/[\\/:]/.test(a.name) || a.name === "." || a.name === "..") throw new PathError("A new name is a file name, not a path");
            const to = path.posix.join(path.posix.dirname(f.rel(a.path)), a.name);
            return f.move(a.path, to, false, false);
          }
          case "delete":
            return f.trash(a.path, a.expect);
          case "restore":
            return f.restore(a.backup, a.path, a.expect);
        }
        throw new Error(`The folder connector has no tool "${tool}"`);
      },

      intake: {
        live: () => watcher !== null,
        // Every check reads the whole folder.
        onePass: () => false,
        async poll(query) {
          const q = (query ?? {}) as FolderQuery;
          if (!fs.existsSync(root)) throw new Error(`${root} doesn't exist`);
          const now = Date.now();
          let unsettled = false;
          const items: IntakeItem[] = [];
          for (const e of f.walk("")) {
            if (!matches(e.rel, q)) continue;
            if (e.size === 0 || e.size > cfg.maxFileMb * 1024 * 1024) continue;
            if (now - e.mtimeMs < cfg.settleMs) {
              unsettled = true;
              continue;
            }
            const buf = await fs.promises.readFile(e.abs).catch(() => null);
            if (!buf) continue;
            // Changed while we read it: wait for the next round.
            if (buf.length !== e.size) {
              unsettled = true;
              continue;
            }
            const version = createHash("sha256").update(buf).digest("hex");
            const text = buf.length <= cfg.maxBodyKb * 1024 && isText(buf) ? buf.toString("utf8") : undefined;
            items.push({
              ref: e.rel,
              title: e.rel,
              url: pathToFileURL(e.abs).href,
              body: text,
              version,
              data: { path: e.rel, size: e.size, modified: new Date(e.mtimeMs).toISOString(), text: text !== undefined },
            });
          }
          // Look again once the files still being written have settled.
          if (unsettled && !settleTimer) {
            settleTimer = setTimeout(() => {
              settleTimer = null;
              wake();
            }, cfg.settleMs + 250);
            settleTimer.unref?.();
          }
          return { items, cursor: null };
        },
      },

      async status() {
        try {
          const st = fs.statSync(root);
          if (!st.isDirectory()) return { ok: false, detail: `${root} isn't a folder` };
          fs.accessSync(root, fs.constants.R_OK);
          return { ok: true, detail: `${root}${watcher ? "" : " (not watched; scanned on each poll)"}` };
        } catch (e) {
          return { ok: false, detail: `can't read ${root}: ${(e as Error).message}` };
        }
      },

      close() {
        watcher?.close();
        watcher = null;
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = null;
      },
    };
    return impl;
  },
});

/** Matches a `/`-separated relative path against a glob. Dotfiles match only when the glob names them. */
export function glob(rel: string, pattern: string): boolean {
  return path.posix.matchesGlob(rel, pattern.replaceAll("\\", "/"));
}

function isText(buf: Buffer) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

/** File operations confined to one root folder. */
export class FolderFs {
  private realRoot: string | null = null;

  /** Whether writes keep a copy in the trash so they can be undone (set per call). */
  backups = true;
  constructor(readonly root: string) {}

  /** Normalises a tool path to a relative `/` path inside the root, or throws. */
  rel(p: unknown): string {
    if (typeof p !== "string") throw new PathError("A path is needed");
    const s = p.replaceAll("\\", "/").trim();
    if (!s || s.includes("\0")) throw new PathError("A path is needed");
    if (path.isAbsolute(s) || path.win32.isAbsolute(s) || /^[a-zA-Z]:/.test(s)) throw new PathError(`"${p}" is absolute; use a path relative to the folder`);
    // Windows alternate data streams and device names.
    if (s.includes(":")) throw new PathError(`"${p}" isn't a plain file path`);
    let n = path.posix.normalize(s).replace(/^\.\/+/, "").replace(/\/+$/, "");
    if (n === ".." || n.startsWith("../")) throw new PathError(`"${p}" is outside the folder`);
    if (n === "." || n === "") return "";
    if (process.platform === "win32") {
      // Windows drops dots and spaces at the end of a name: without them, it's the name the file really gets.
      const parts = n.split("/").map((x) => x.replace(/[. ]+$/, ""));
      if (parts.includes("")) throw new PathError(`"${p}" has a name of only dots or spaces`);
      const device = parts.find((x) => DEVICE.test(x.split(".")[0]!.trimEnd()));
      if (device) throw new PathError(`"${device}" is a name Windows keeps for a device; use another`);
      n = parts.join("/");
    }
    const first = n.split("/")[0]!;
    if (first.toLowerCase() === RESERVED) throw new PathError(`${RESERVED}/ is Night Shift's own; it can't be used`);
    return n;
  }

  /** The absolute path for a relative one, after checking no symlink or junction leads out of the root. */
  abs(p: unknown): string {
    const rel = this.rel(p);
    const abs = path.resolve(this.root, rel);
    if (!inside(this.root, abs)) throw new PathError(`"${String(p)}" is outside the folder`);
    this.checkReal(abs);
    return abs;
  }

  private checkReal(abs: string) {
    this.realRoot ??= fs.realpathSync.native(this.root);
    let probe = abs;
    // lstat, so a link to a file that isn't there yet counts as there: writing would follow it.
    while (!fs.lstatSync(probe, { throwIfNoEntry: false })) {
      const up = path.dirname(probe);
      if (up === probe) break;
      probe = up;
    }
    let real: string;
    try {
      real = fs.realpathSync.native(probe);
    } catch {
      throw new PathError("That path goes through a link that leads nowhere");
    }
    if (!inside(this.realRoot, real)) throw new PathError("That path leads outside the folder (a link or junction)");
    // Its short name (NIGHT-~1) or a link would reach it too.
    if (path.relative(this.realRoot, real).split(path.sep)[0]!.toLowerCase() === RESERVED) throw new PathError(`${RESERVED}/ is Night Shift's own; it can't be used`);
  }

  /** Every regular file under `dir`, skipping links and `.night-shift/`. */
  *walk(dir: string): Generator<{ rel: string; abs: string; size: number; mtimeMs: number }> {
    const start = dir ? this.abs(dir) : this.root;
    const stack = [start];
    while (stack.length) {
      const d = stack.pop()!;
      let ents: fs.Dirent[];
      try {
        ents = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of ents) {
        const abs = path.join(d, e.name);
        const rel = path.relative(this.root, abs).split(path.sep).join("/");
        if (rel === RESERVED || rel.startsWith(`${RESERVED}/`)) continue;
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) stack.push(abs);
        else if (e.isFile()) {
          let st: fs.Stats;
          try {
            st = fs.lstatSync(abs);
          } catch {
            continue;
          }
          yield { rel, abs, size: st.size, mtimeMs: st.mtimeMs };
        }
      }
    }
  }

  list(dir: string, pattern?: string) {
    const out: { path: string; size: number; modified: string }[] = [];
    let more = false;
    for (const e of this.walk(dir)) {
      if (pattern && !glob(e.rel, pattern)) continue;
      if (out.length >= MAX_LIST) {
        more = true;
        break;
      }
      out.push({ path: e.rel, size: e.size, modified: new Date(e.mtimeMs).toISOString() });
    }
    out.sort((a, b) => a.path.localeCompare(b.path));
    return { files: out, ...(more ? { note: `Only the first ${MAX_LIST} files are listed; narrow it with dir or glob.` } : {}) };
  }

  read(p: string, maxKb: number) {
    const abs = this.abs(p);
    const st = fs.statSync(abs);
    if (!st.isFile()) throw new PathError(`"${p}" isn't a file`);
    const max = maxKb * 1024;
    const fd = fs.openSync(abs, "r");
    try {
      const buf = Buffer.alloc(Math.min(st.size, max));
      fs.readSync(fd, buf, 0, buf.length, 0);
      if (!isText(buf)) return { path: this.rel(p), size: st.size, binary: true, content: "" };
      return { path: this.rel(p), size: st.size, truncated: st.size > max, content: buf.toString("utf8") };
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * Keeps a copy of a file in .night-shift/trash before it's changed, so the change can be undone.
   * Returns the copy's path, or undefined when there was no file.
   */
  private keep(abs: string, rel: string, always = false): string | undefined {
    if (!this.backups && !always) return undefined;
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return undefined;
    const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 8)}`;
    const dest = path.join(this.root, RESERVED, "trash", stamp, ...rel.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(abs, dest);
    return path.relative(this.root, dest).split(path.sep).join("/");
  }

  /** What's in a file now, as undo hints name it: its SHA-256, or `none` when there's no file. */
  private state(abs: string): string {
    if (!fs.existsSync(abs)) return NONE;
    const fd = fs.openSync(abs, "r");
    try {
      const h = createHash("sha256");
      const buf = Buffer.alloc(1024 * 1024);
      for (let n: number; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0; ) h.update(buf.subarray(0, n));
      return h.digest("hex");
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Refuses to undo over somebody's later work. */
  private unchanged(abs: string, rel: string, expect: string | undefined) {
    if (expect === undefined || this.state(abs) === expect) return;
    throw cant(expect === NONE ? `${rel} is there again, so it was left as it is` : fs.existsSync(abs) ? `${rel} has been changed since, so it was left as it is` : `${rel} has been removed since, so it was left that way`);
  }

  /** How to reverse a change to `rel`, which is as it left it now: put the kept copy back, or remove the new file. */
  private undoChange(abs: string, rel: string, kept: string | undefined): UndoHint {
    const expect = this.backups ? { expect: this.state(abs) } : {};
    return kept ? { tool: "restore", input: { backup: kept, path: rel, ...expect }, summary: `Put back the earlier ${rel}` } : { tool: "delete", input: { path: rel, ...expect }, summary: `Remove ${rel}` };
  }

  write(p: string, content: string, overwrite: boolean) {
    const abs = this.abs(p);
    const rel = this.rel(p);
    if (abs === this.root) throw new PathError("A file path is needed");
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    this.checkReal(abs);
    if (!overwrite && fs.existsSync(abs)) throw new Error(`"${p}" already exists`);
    const kept = this.keep(abs, rel);
    fs.writeFileSync(abs, content);
    return { path: rel, bytes: Buffer.byteLength(content), undo: this.undoChange(abs, rel, kept) };
  }

  append(p: string, content: string) {
    const abs = this.abs(p);
    const rel = this.rel(p);
    if (abs === this.root) throw new PathError("A file path is needed");
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    this.checkReal(abs);
    const kept = this.keep(abs, rel);
    fs.appendFileSync(abs, content);
    return { path: rel, bytes: Buffer.byteLength(content), undo: this.undoChange(abs, rel, kept) };
  }

  restore(backup: string, p: string, expect?: string) {
    const b = String(backup ?? "").replaceAll("\\", "/");
    const n = path.posix.normalize(b);
    if (!n.startsWith(`${RESERVED}/trash/`) || n.split("/").includes("..")) throw new PathError(`"${backup}" isn't in ${RESERVED}/trash`);
    const src = path.resolve(this.root, ...n.split("/"));
    if (!fs.existsSync(src)) throw new Error(`"${backup}" is gone`);
    const abs = this.abs(p);
    if (abs === this.root) throw new PathError("A file path is needed");
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    this.checkReal(abs);
    const rel = this.rel(p);
    // Put back already: an undo that was cut off runs again.
    if (expect !== undefined && this.state(abs) === this.state(src)) return { restored: rel, from: n };
    this.unchanged(abs, rel, expect);
    const kept = this.keep(abs, rel, true);
    fs.copyFileSync(src, abs);
    return { restored: rel, from: n, undo: this.undoChange(abs, rel, kept) };
  }

  move(from: string, to: string, overwrite: boolean, copy: boolean) {
    const a = this.abs(from);
    const b = this.abs(to);
    if (a === this.root || b === this.root) throw new PathError("A file path is needed");
    if (!fs.statSync(a).isFile()) throw new PathError(`"${from}" isn't a file`);
    if (a === b) return { from: this.rel(from), to: this.rel(to) };
    if (!overwrite && fs.existsSync(b)) throw new Error(`"${to}" already exists`);
    fs.mkdirSync(path.dirname(b), { recursive: true });
    this.checkReal(b);
    const rf = this.rel(from);
    const rt = this.rel(to);
    // Undo runs newest first: take the file back (or remove the copy), then put back what it replaced.
    const kept = this.keep(b, rt);
    const undo: UndoHint[] = [
      ...(kept ? [{ tool: "restore", input: { backup: kept, path: rt, expect: NONE }, summary: `Put back the earlier ${rt}` }] : []),
      copy
        ? { tool: "delete", input: { path: rt, ...(this.backups ? { expect: this.state(a) } : {}) }, summary: `Remove the copy ${rt}` }
        : { tool: "move", input: { from: rt, to: rf, overwrite: false }, summary: `Move ${rt} back to ${rf}` },
    ];
    if (copy) fs.copyFileSync(a, b);
    else {
      try {
        fs.renameSync(a, b);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
        fs.copyFileSync(a, b);
        fs.rmSync(a);
      }
    }
    return { from: rf, to: rt, undo };
  }

  trash(p: string, expect?: string) {
    const a = this.abs(p);
    if (expect !== undefined && !fs.existsSync(a)) return { deleted: this.rel(p), already: true };
    if (a === this.root || !fs.statSync(a).isFile()) throw new PathError(`"${p}" isn't a file`);
    this.unchanged(a, this.rel(p), expect);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const dest = path.join(this.root, RESERVED, "trash", stamp, ...this.rel(p).split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(a, dest);
    const trash = path.relative(this.root, dest).split(path.sep).join("/");
    return { deleted: this.rel(p), trash, undo: { tool: "restore", input: { backup: trash, path: this.rel(p), expect: NONE }, summary: `Put back ${this.rel(p)}` } satisfies UndoHint };
  }
}
