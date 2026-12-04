import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ConnectorType, ModuleDef, ProviderModule, WorkerModule } from "../sdk/index.js";

/**
 * Module registry: built-in modules (shipped with the app) plus folder modules from
 * `<home>/modules/<name>/`. A folder module loads only once the owner has trusted its exact
 * contents: the hash covers every file in its folder, dependencies included, so any change needs a
 * new approval.
 */

export interface FolderModule {
  name: string;
  dir: string;
  hash: string;
  trusted: boolean;
  loaded: boolean;
  provides: string[];
  error?: string;
}

export class Registry {
  readonly connectors = new Map<string, ConnectorType>();
  readonly workers = new Map<string, WorkerModule>();
  readonly providers = new Map<string, ProviderModule>();
  private readonly origin = new Map<string, string>();
  folder: FolderModule[] = [];

  register(def: ModuleDef, from = "built-in") {
    const key = def.kind === "worker" ? def.name : def.type;
    const map: Map<string, ModuleDef> = def.kind === "connector" ? this.connectors : def.kind === "worker" ? this.workers : this.providers;
    if (map.has(key)) throw new Error(`${def.kind} "${key}" is already provided by ${this.origin.get(`${def.kind}:${key}`)}`);
    map.set(key, def);
    this.origin.set(`${def.kind}:${key}`, from);
  }

  list() {
    const out: { kind: string; name: string; title: string; from: string }[] = [];
    for (const [k, d] of this.connectors) out.push({ kind: "connector", name: k, title: d.title, from: this.origin.get(`connector:${k}`)! });
    for (const [k, d] of this.workers) out.push({ kind: `worker (${d.role})`, name: k, title: d.title, from: this.origin.get(`worker:${k}`)! });
    for (const [k, d] of this.providers) out.push({ kind: "provider", name: k, title: d.title, from: this.origin.get(`provider:${k}`)! });
    return out;
  }

  /** Finds folder modules and loads the trusted ones. */
  async loadFolder(dir: string, isTrusted: (name: string, hash: string) => boolean, log: (m: string) => void) {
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
      if (!m.trusted) continue;
      try {
        const entry = entryOf(mdir);
        const mod = await import(/* @vite-ignore */ `${pathToFileURL(entry).href}?v=${m.hash.slice(0, 12)}`);
        const defs: unknown[] = [mod.default ?? mod.modules].flat().filter(Boolean);
        if (!defs.length) throw new Error("exports no modules (expected a default export)");
        for (const d of defs) {
          checkDef(d);
          this.register(d, `folder:${m.name}`);
          m.provides.push(`${d.kind}:${d.kind === "worker" ? d.name : d.type}`);
        }
        m.loaded = true;
      } catch (e) {
        m.error = (e as Error).message;
        log(`module ${m.name} failed to load: ${m.error}`);
      }
    }
  }
}

function checkDef(d: unknown): asserts d is ModuleDef {
  const k = (d as { kind?: string })?.kind;
  if (k === "connector" || k === "provider") {
    if (typeof (d as ConnectorType).type !== "string" || typeof (d as ConnectorType).create !== "function") throw new Error(`${k} needs a type and create()`);
  } else if (k === "worker") {
    const w = d as WorkerModule;
    if (typeof w.name !== "string" || !["triage", "builder", "outlet", "monitor"].includes(w.role)) throw new Error("worker needs a name and a role");
    const fn = { triage: w.triage, builder: w.build, outlet: w.deliver, monitor: w.check }[w.role];
    if (typeof fn !== "function") throw new Error(`a ${w.role} worker needs its ${w.role === "builder" ? "build" : w.role === "outlet" ? "deliver" : w.role === "monitor" ? "check" : "triage"}() function`);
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
