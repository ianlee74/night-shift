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
 * new approval.
 *
 * A folder module that provides only functions never runs inside the app: it's read in a sandboxed
 * process (see sandbox.ts) and each step runs there, with only the permissions its package.json
 * declares. A module that provides a connector or a provider runs inside the app, with full access
 * to this PC, and the Modules screen says so.
 */

export interface FolderModule {
  name: string;
  dir: string;
  hash: string;
  trusted: boolean;
  loaded: boolean;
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

  list() {
    const out: { kind: string; name: string; title: string; from: string }[] = [];
    for (const [k, d] of this.connectors) out.push({ kind: "connector", name: k, title: d.title, from: this.origin.get(`connector:${k}`)! });
    for (const [k, d] of this.functions) out.push({ kind: `function (${d.step})`, name: k, title: d.title, from: this.origin.get(`function:${k}`)! });
    for (const [k, d] of this.providers) out.push({ kind: "provider", name: k, title: d.title, from: this.origin.get(`provider:${k}`)! });
    return out;
  }

  /** Finds folder modules and loads the trusted ones. */
  async loadFolder(dir: string, isTrusted: (name: string, hash: string) => boolean, log: (m: string) => void, home = path.dirname(dir)) {
    // Modules already loaded stay loaded (a changed one needs a restart once it's trusted again).
    const prev = new Map(this.folder.filter((m) => m.loaded).map((m) => [m.name, m]));
    this.folder = [];
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const mdir = path.join(dir, ent.name);
      const m: FolderModule = { name: ent.name, dir: mdir, hash: hashDir(mdir), trusted: false, loaded: false, provides: [] };
      m.trusted = isTrusted(m.name, m.hash);
      const old = prev.get(m.name);
      if (old) {
        this.folder.push(old.hash === m.hash ? old : { ...m, loaded: false, provides: old.provides, error: "changed since it loaded; restart after trusting it" });
        continue;
      }
      this.folder.push(m);
      try {
        m.permissions = readPermissions(mdir);
      } catch (e) {
        m.error = (e as Error).message;
        continue;
      }
      if (!m.trusted) continue;
      try {
        const entry = entryOf(mdir);
        // Read it in the sandbox first: functions only, and it never loads inside the app.
        const probe = (await runSandboxed({ mode: "probe", dir: mdir, entry, permissions: m.permissions, home, timeoutMs: 30_000 })) as ProbedDef[];
        if (!Array.isArray(probe) || !probe.length) throw new Error("exports no modules (expected a default export)");
        if (probe.every((d) => d.kind === "function")) {
          for (const d of probe) {
            const fn = probedFunction(d);
            checkDef(fn);
            this.register(fn, `folder:${m.name}`);
            this.sandboxed.set(fn.name, { dir: mdir, entry, permissions: m.permissions, hasUndo: !!d.hasUndo });
            m.provides.push(`function:${fn.name}`);
          }
          m.access = "sandboxed";
          m.loaded = true;
          continue;
        }
        m.access = "full";
        const mod = await import(/* @vite-ignore */ `${pathToFileURL(entry).href}?v=${m.hash.slice(0, 12)}`);
        const defs: unknown[] = [mod.default ?? mod.modules].flat().filter(Boolean);
        if (!defs.length) throw new Error("exports no modules (expected a default export)");
        for (const d of defs) {
          checkDef(d);
          this.register(d, `folder:${m.name}`);
          m.provides.push(`${d.kind}:${d.kind === "function" ? d.name : d.type}`);
        }
        m.loaded = true;
      } catch (e) {
        m.error = (e as Error).message;
        log(`module ${m.name} failed to load: ${m.error}`);
      }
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

/** sha256 over every file's relative path and contents, in a fixed order. */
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
      }
    }
  };
  walk(dir);
  return h.digest("hex");
}
