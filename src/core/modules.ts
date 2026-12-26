import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { ConnectorType, FunctionModule, ModuleDef, ProviderModule } from "../sdk/index.js";
import { readPermissions, runSandboxed, type Permissions } from "./sandbox.js";

/**
 * Module registry: built-in modules (shipped with the app) plus folder modules from
 * `<home>/modules/<name>/`. A folder module loads only once the owner has trusted its exact
 * contents: the hash covers every file in its folder, dependencies included, so any change needs a
 * new approval. What runs is a copy of what was approved, kept in `<home>/module-store`, so editing
 * the folder changes nothing until the new contents are trusted.
 *
 * A folder module that provides only functions never runs inside the app: it's read in a sandboxed
 * process (see sandbox.ts) and each step runs there, with only the permissions its package.json
 * declares. A module that provides a connector or a provider runs inside the app, with full access
 * to this PC. That only shows once its code has been read, so it takes a second approval.
 */

export interface FolderModule {
  name: string;
  dir: string;
  hash: string;
  trusted: boolean;
  loaded: boolean;
  /** The contents running now: what was approved, which the folder may have moved on from. */
  running?: string;
  /** It provides a connector or provider, and the owner hasn't yet let it run inside the app. */
  needsFull?: boolean;
  provides: string[];
  /** What its package.json asks for (nightShift.permissions), shown before you trust it. */
  permissions?: Permissions;
  /** "sandboxed": functions only, run apart from the app. "full": a connector or provider, run inside it. */
  access?: "sandboxed" | "full";
  error?: string;
}

/** Where a sandboxed function's code lives, and what it may reach. */
export interface SandboxedFn {
  dir: string;
  entry: string;
  permissions: Permissions;
  hasUndo: boolean;
}

export class Registry {
  readonly connectors = new Map<string, ConnectorType>();
  /** Step functions (code Decide steps, actions, monitors, builds), by name. */
  readonly functions = new Map<string, FunctionModule>();
  readonly providers = new Map<string, ProviderModule>();
  private readonly origin = new Map<string, string>();
  /** Functions from folder modules that run sandboxed, by name. */
  readonly sandboxed = new Map<string, SandboxedFn>();
  folder: FolderModule[] = [];

  register(def: ModuleDef, from = "built-in") {
    const key = def.kind === "function" ? def.name : def.type;
    const map: Map<string, ModuleDef> = def.kind === "connector" ? this.connectors : def.kind === "function" ? this.functions : this.providers;
    if (map.has(key)) throw new Error(`${def.kind} "${key}" is already provided by ${this.origin.get(`${def.kind}:${key}`)}`);
    map.set(key, def);
    this.origin.set(`${def.kind}:${key}`, from);
  }

  /** Takes out everything a folder module gave. Code already running inside the app stays in memory until a restart. */
  private unregister(name: string) {
    for (const [k, from] of this.origin) {
      if (from !== `folder:${name}`) continue;
      const [kind, key] = [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)];
      (kind === "connector" ? this.connectors : kind === "function" ? this.functions : this.providers).delete(key);
      this.sandboxed.delete(key);
      this.origin.delete(k);
    }
  }

  list() {
    const out: { kind: string; name: string; title: string; from: string }[] = [];
    for (const [k, d] of this.connectors) out.push({ kind: "connector", name: k, title: d.title, from: this.origin.get(`connector:${k}`)! });
    for (const [k, d] of this.functions) out.push({ kind: `function (${d.step})`, name: k, title: d.title, from: this.origin.get(`function:${k}`)! });
    for (const [k, d] of this.providers) out.push({ kind: "provider", name: k, title: d.title, from: this.origin.get(`provider:${k}`)! });
    return out;
  }

  /**
   * Finds folder modules and loads the trusted ones. `isTrusted` is asked with the hash of a module's
   * contents, and with `full:<hash>` for whether it may run inside the app.
   */
  async loadFolder(dir: string, isTrusted: (name: string, hash: string) => boolean, log: (m: string) => void, home = path.dirname(dir)) {
    const prev = new Map(this.folder.filter((m) => m.loaded).map((m) => [m.name, m]));
    const store = path.join(home, "module-store");
    this.folder = [];
    const names = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name) : [];
    // One whose folder is gone stops too.
    for (const name of prev.keys()) if (!names.includes(name)) this.unregister(name);
    for (const name of names) {
      const mdir = path.join(dir, name);
      const m: FolderModule = { name, dir: mdir, hash: "", trusted: false, loaded: false, provides: [] };
      this.folder.push(m);
      const old = prev.get(name);
      try {
        m.hash = hashDir(mdir);
        m.permissions = readPermissions(mdir);
      } catch (e) {
        m.error = (e as Error).message;
      }
      m.trusted = !m.error && isTrusted(name, m.hash);
      if (old) {
        const stillOk = isTrusted(name, old.running!) && (old.access !== "full" || isTrusted(name, `full:${old.running}`));
        const keep = { loaded: true, running: old.running, access: old.access, provides: old.provides };
        if (!stillOk) {
          this.unregister(name);
          if (old.access === "full") m.error = "No longer trusted. It ran inside Night Shift, so restart to stop it completely";
        } else if (m.error) {
          Object.assign(m, keep);
          continue;
        } else if (m.hash === old.running) {
          Object.assign(m, keep);
          continue;
        } else if (!m.trusted) {
          Object.assign(m, keep, { error: "changed since you trusted it; the version you trusted keeps running until you trust the new one" });
          continue;
        } else if (old.access === "full") {
          Object.assign(m, keep, { error: "The new version is trusted; restart Night Shift to run it" });
          continue;
        } else this.unregister(name);
      }
      if (!m.trusted || m.error) continue;
      try {
        await this.load(m, storedCopy(m, store), home, isTrusted(name, `full:${m.hash}`));
      } catch (e) {
        this.unregister(name);
        m.provides = [];
        m.error = (e as Error).message;
        log(`module ${name} failed to load: ${m.error}`);
      }
    }
    // Copies of contents nobody runs any more, from earlier versions: only at start, when nothing uses one.
    if (!prev.size) dropUnused(store, new Set(this.folder.filter((x) => x.running).map((x) => copyName(x))));
  }

  /** Loads one trusted module from its approved copy. */
  private async load(m: FolderModule, dir: string, home: string, full: boolean) {
    const entry = entryOf(dir);
    // Read it in the sandbox first: functions only, and it never loads inside the app.
    const probe = (await runSandboxed({ mode: "probe", dir, entry, permissions: m.permissions!, home, timeoutMs: 30_000 })) as ProbedDef[];
    if (!Array.isArray(probe) || !probe.length) throw new Error("exports no modules (expected a default export)");
    if (probe.every((d) => d.kind === "function")) {
      for (const d of probe) {
        const fn = probedFunction(d);
        checkDef(fn);
        this.register(fn, `folder:${m.name}`);
        this.sandboxed.set(fn.name, { dir, entry, permissions: m.permissions!, hasUndo: !!d.hasUndo });
        m.provides.push(`function:${fn.name}`);
      }
      m.access = "sandboxed";
    } else {
      m.access = "full";
      if (!full) {
        m.needsFull = true;
        m.error = "It provides a connector or an AI provider, which runs inside Night Shift with full access to this PC. Allow that to load it";
        return;
      }
      const mod = await import(/* @vite-ignore */ pathToFileURL(entry).href);
      const defs: unknown[] = [mod.default ?? mod.modules].flat().filter(Boolean);
      if (!defs.length) throw new Error("exports no modules (expected a default export)");
      for (const d of defs) {
        checkDef(d);
        this.register(d, `folder:${m.name}`);
        m.provides.push(`${d.kind}:${d.kind === "function" ? d.name : d.type}`);
      }
    }
    m.loaded = true;
    m.running = m.hash;
  }
}

const copyName = (m: { name: string; hash: string }) => `${m.name}-${m.hash.slice(0, 32)}`;

/**
 * The copy of a trusted module's exact contents that runs, made when it isn't there yet. It is checked
 * each time, so neither a file changed while it was copied nor one changed in the store gets to run.
 */
function storedCopy(m: FolderModule, store: string): string {
  const to = path.join(store, copyName(m));
  if (fs.existsSync(to)) {
    if (safeHash(to) === m.hash) return to;
    fs.rmSync(to, { recursive: true, force: true });
  }
  const part = `${to}.part`;
  fs.rmSync(part, { recursive: true, force: true });
  fs.cpSync(m.dir, part, { recursive: true });
  if (safeHash(part) !== m.hash) {
    fs.rmSync(part, { recursive: true, force: true });
    throw new Error("its files changed while it was loading; check it and trust it again");
  }
  fs.renameSync(part, to);
  return to;
}

function safeHash(dir: string): string | null {
  try {
    return hashDir(dir);
  } catch {
    return null;
  }
}

function dropUnused(store: string, used: ReadonlySet<string>) {
  if (!fs.existsSync(store)) return;
  for (const name of fs.readdirSync(store)) {
    if (used.has(name)) continue;
    try {
      fs.rmSync(path.join(store, name), { recursive: true, force: true });
    } catch {
      /* in use or locked: next start */
    }
  }
}

interface ProbedDef {
  kind: string;
  name: string;
  title?: string;
  description?: string;
  step?: FunctionModule["step"];
  outputs?: string[];
  writes?: FunctionModule["writes"];
  configJsonSchema?: Record<string, unknown> | null;
  hasRun?: boolean;
  hasUndo?: boolean;
}

/** The app's stand-in for a sandboxed function: its description; running it goes to the sandbox. */
function probedFunction(d: ProbedDef): FunctionModule {
  const json = d.configJsonSchema;
  return {
    kind: "function",
    name: d.name,
    title: d.title ?? d.name,
    description: d.description,
    step: d.step!,
    outputs: d.outputs as string[],
    writes: d.writes,
    ...(json ? { configSchema: (zz: typeof z) => zz.fromJSONSchema(json as never) as never } : {}),
    run: d.hasRun ? async () => Promise.reject(new Error(`${d.name} runs in its sandbox`)) : (undefined as never),
    ...(d.hasUndo ? { undo: async () => Promise.reject(new Error(`${d.name} undoes in its sandbox`)) } : {}),
  };
}

function checkDef(d: unknown): asserts d is ModuleDef {
  const k = (d as { kind?: string })?.kind;
  if (k === "connector" || k === "provider") {
    if (typeof (d as ConnectorType).type !== "string" || typeof (d as ConnectorType).create !== "function") throw new Error(`${k} needs a type and create()`);
  } else if (k === "function") {
    const f = d as FunctionModule;
    // Modules written before the step kind was renamed say "triage".
    if ((f.step as string) === "triage") (f as { step: string }).step = "decision";
    if (typeof f.name !== "string" || !["decision", "action", "monitor", "build"].includes(f.step)) throw new Error("a function needs a name and a step kind (decision, action, monitor or build)");
    if (typeof f.run !== "function" || !Array.isArray(f.outputs)) throw new Error("a function needs outputs and run()");
  } else throw new Error(`unknown module kind: ${String(k)}`);
}

function entryOf(dir: string) {
  const pkg = path.join(dir, "package.json");
  if (fs.existsSync(pkg)) {
    const main = (JSON.parse(fs.readFileSync(pkg, "utf8")) as { main?: string }).main;
    if (main) return path.join(dir, main);
  }
  for (const f of ["index.mjs", "index.js"]) if (fs.existsSync(path.join(dir, f))) return path.join(dir, f);
  throw new Error("no entry file (package.json main, index.mjs or index.js)");
}

/**
 * sha256 over every file's relative path and contents, in a fixed order. A folder with links in it has
 * no hash: what a link leads to can change without the folder changing.
 */
export function hashDir(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        h.update(path.relative(dir, full).replaceAll("\\", "/"));
        h.update("\0");
        h.update(fs.readFileSync(full));
        h.update("\0");
      } else throw new Error(`${path.relative(dir, full)} is a link; a module must hold its own files (npm install copies them, pnpm and npm link don't)`);
    }
  };
  walk(dir);
  return h.digest("hex");
}
