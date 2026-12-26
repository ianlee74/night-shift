// Night Shift's sandbox for folder-module functions and code Decide scripts. It runs in its own process
// under Node's permission model (files: the module's folder and what it declared; no child processes,
// workers or native addons). That model covers neither SQLite, nor signals, nor (before Node 25) the
// network, so before the code loads this file disables every built-in module that isn't on a short list
// of harmless ones, and puts a `fetch` in the network's place that asks the app, which allows only the
// hosts the module declared. Everything else a function uses (AI, connectors, state, log) is asked of
// the app over IPC.
//
// Plain JavaScript on purpose: it is copied out of the app and run as it is.

import nodeModule, { createRequire, syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);

/**
 * Built-ins that reach nothing outside this process, or only files (which the permission model limits).
 * Anything not named here is disabled, so one a later Node adds is off until someone has looked at it.
 */
const SAFE = new Set([
  "assert", "assert/strict", "async_hooks", "buffer", "console", "constants", "crypto", "diagnostics_channel", "events", "fs", "fs/promises", "module",
  "os", "path", "path/posix", "path/win32", "perf_hooks", "process", "punycode", "querystring", "readline", "readline/promises", "stream", "stream/consumers",
  "stream/promises", "stream/web", "string_decoder", "sys", "timers", "timers/promises", "tty", "url", "util", "util/types", "vm", "zlib",
]);
const NETWORK = /^(net|tls|http|https|http2|dgram|dns|dns\/promises|inspector|inspector\/promises|quic|_http_|_tls_)/;
const NO_NET = "This function has no network access: it can only use fetch, to the hosts its module declares.";

const never = (message) =>
  // A plain function, not an arrow: packages extend these classes as they load, long before (or without) using them.
  function denied() {
    throw new Error(message);
  };
const set = (o, k, value) => {
  try {
    Object.defineProperty(o, k, { value, configurable: false, writable: false, enumerable: true });
  } catch {
    try {
      o[k] = value;
    } catch {}
  }
};

/** Replaces every function and class a built-in exports with one that refuses. Its plain values stay. */
function disable(name) {
  let m;
  try {
    m = require(name);
  } catch {
    return;
  }
  const bare = name.replace(/^node:/, "");
  const why = NETWORK.test(bare) ? NO_NET : `This function can't use node:${bare}: Night Shift's sandbox leaves it out.`;
  // Objects already made from these classes (stdin and stdout are sockets) lead back to them.
  for (const C of ["Socket", "Server", "Agent", "ClientRequest", "TLSSocket"]) if (m[C]?.prototype) for (const k of ["connect", "listen", "_listen2", "bind", "send"]) if (typeof m[C].prototype[k] === "function") set(m[C].prototype, k, never(why));
  for (const o of [m, m.promises]) if (o && typeof o === "object") for (const k of Object.getOwnPropertyNames(o)) if (typeof o[k] === "function") set(o, k, never(why));
}

function lockDown() {
  // Node makes these from its own network modules the first time they're touched: touch them before those go.
  void [process.stdin, process.stdout, process.stderr];
  for (const g of ["Response", "Request", "Headers", "FormData", "Blob", "File", "AbortController", "MessageChannel", "BroadcastChannel", "performance", "crypto"]) void globalThis[g];
  for (const name of nodeModule.builtinModules) if (!SAFE.has(name.replace(/^node:/, ""))) disable(name.startsWith("node:") ? name : `node:${name}`);
  // Hooks would let the code swap what an import gives, and SQLite isn't always in the list above.
  for (const k of ["register", "registerHooks"]) if (nodeModule[k]) set(nodeModule, k, never("This function can't change how modules load."));
  disable("node:sqlite");
  syncBuiltinESMExports();
  for (const g of ["WebSocket", "EventSource", "WebTransport", "BroadcastChannel", "Worker"]) set(globalThis, g, undefined);
  for (const k of ["binding", "_linkedBinding", "dlopen"]) set(process, k, never("This function can't load native code."));
  // The permission model doesn't cover signals: without this it could end the app or any program of yours.
  for (const k of ["kill", "_kill", "_debugProcess", "_debugEnd"]) set(process, k, never("This function can't stop or signal other programs."));
}

// ── talking to the app ──
let nextId = 1;
const waiting = new Map();
function ask(op, args) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    process.send({ type: "call", id, op, args });
  });
}
function tell(op, args) {
  process.send({ type: "tell", op, args });
}

function sandboxFetch(input, init = {}) {
  const req = input instanceof Request ? input : null;
  const url = String(req ? req.url : input instanceof URL ? input.href : input);
  const method = init.method ?? req?.method ?? "GET";
  const headers = Object.fromEntries(new Headers(init.headers ?? req?.headers ?? {}).entries());
  const signal = init.signal ?? req?.signal;
  const send = async () => {
    signal?.throwIfAborted();
    let body = null;
    if (init.body != null) {
      // Response knows how to write every kind of body (forms, blobs, search params, streams) and names its type.
      const b = new Response(init.body);
      const type = b.headers.get("content-type");
      if (type && !headers["content-type"]) headers["content-type"] = type;
      body = Buffer.from(await b.arrayBuffer()).toString("base64");
    } else if (req && method !== "GET" && method !== "HEAD") body = Buffer.from(await req.arrayBuffer()).toString("base64");
    const answer = ask("fetch", { url, method, headers, body });
    const r = await (signal
      ? Promise.race([
          answer,
          new Promise((_, reject) => {
            const stop = () => reject(signal.reason);
            signal.addEventListener("abort", stop, { once: true });
            answer.then(() => signal.removeEventListener("abort", stop), () => {});
          }),
        ])
      : answer);
    return new Response(r.body == null ? null : Buffer.from(r.body, "base64"), { status: r.status, statusText: r.statusText, headers: r.headers });
  };
  return send();
}

async function main(start) {
  lockDown();
  Object.defineProperty(globalThis, "fetch", { value: sandboxFetch, configurable: false, writable: false });
  const { z } = await import(start.zod);
  const mod = await import(pathToFileURL(start.entry).href);
  const defs = [mod.default ?? mod.modules].flat().filter(Boolean);
  if (start.mode === "probe") {
    return defs.map((d) => {
      if (d?.kind !== "function") return { kind: String(d?.kind ?? "?"), name: d?.type ?? d?.name ?? "?" };
      let configJsonSchema = null;
      try {
        if (typeof d.configSchema === "function") configJsonSchema = z.toJSONSchema(d.configSchema(z), { io: "input", unrepresentable: "any" });
      } catch {}
      return { kind: "function", name: d.name, title: d.title, description: d.description, step: d.step, outputs: d.outputs, writes: d.writes, configJsonSchema, hasRun: typeof d.run === "function", hasUndo: typeof d.undo === "function" };
    });
  }
  const fn = defs.find((d) => d?.kind === "function" && d.name === start.name);
  if (!fn) throw new Error(`The module no longer has the function "${start.name}"`);
  const c = start.ctx;
  const state = new Map(Object.entries(c.state ?? {}));
  const toJson = (schema) => z.toJSONSchema(typeof schema === "function" ? schema(z) : schema);
  const parseWith = (schema, value) => (typeof schema === "function" ? schema(z) : schema).parse(value);
  const ctx = {
    item: c.item,
    config: fn.configSchema ? fn.configSchema(z).parse(c.config ?? {}) : (c.config ?? {}),
    answers: c.answers,
    ai: {
      ask: async (o) => parseWith(o.schema, await ask("ai.ask", { prompt: o.prompt, system: o.system, jsonSchema: toJson(o.schema) })),
      decide: (o) => ask("ai.decide", o),
    },
    connectors: {
      get: (id) => {
        const info = c.connectors.find((x) => x.id === id);
        if (!info) throw new Error(`This step has no connection "${id}"`);
        return { ...info, tools: () => ask("connector.tools", { id }), call: (tool, input) => ask("connector.call", { id, tool, input }) };
      },
      list: () => c.connectors,
    },
    state: {
      get: (k) => state.get(k),
      set: (k, v) => {
        state.set(k, v);
        tell("state.set", { key: k, value: v });
      },
    },
    once: async (key, f) => {
      const k = `once:${key}`;
      const saved = state.get(k);
      if (saved) return saved.value;
      const value = await f();
      ctx.state.set(k, { value });
      return value;
    },
    log: (m) => tell("log", { message: String(m) }),
    created: (link) => tell("created", link),
    workspace: { dir: () => c.workspace },
    z,
    signal: new AbortController().signal,
  };
  if (start.mode === "undo") return fn.undo ? await fn.undo(ctx) : [];
  return await fn.run(ctx);
}

/** A code Decide step's script: no app to ask, so nothing but its input, its output and its own file. */
async function script(file) {
  lockDown();
  set(globalThis, "fetch", never("This script has no network access."));
  // It sees itself as the program that was started.
  process.argv.splice(1, 2, file);
  await import(pathToFileURL(file).href);
}

if (process.argv[2]) await script(process.argv[2]);
else process.on("message", (m) => {
  if (m?.type === "start") {
    main(m).then(
      (result) => process.send({ type: "done", result: result === undefined ? null : result }, () => process.exit(0)),
      (e) => process.send({ type: "fail", message: String(e?.message ?? e) }, () => process.exit(0)),
    );
  } else if (m?.type === "reply") {
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error !== undefined) w.reject(new Error(m.error));
    else w.resolve(m.value);
  }
});
