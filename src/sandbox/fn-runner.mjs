// Night Shift's sandbox for folder-module functions. It runs in its own process under Node's
// permission model (files: the module's folder and what it declared; no child processes, workers
// or native addons). Node here can't block the network itself, so before the module loads this
// file takes away every network API it can reach and puts a `fetch` in their place that asks the
// app, which allows only the hosts the module declared. Everything else a function uses (AI,
// connectors, state, log) is asked of the app over IPC.
//
// Plain JavaScript on purpose: it is copied out of the app and run as it is.

import { createRequire, syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const NO_NET = "This function has no network access: it can only use fetch, to the hosts its module declares.";
const deny = () => {
  throw new Error(NO_NET);
};

function lockNetwork() {
  for (const name of ["net", "tls", "http", "https", "http2", "dgram", "dns", "inspector"]) {
    let m;
    try {
      m = require(`node:${name}`);
    } catch {
      continue;
    }
    for (const k of Object.keys(m)) if (typeof m[k] === "function" && !/^[A-Z]/.test(k)) m[k] = deny;
    if (m.promises && typeof m.promises === "object") for (const k of Object.keys(m.promises)) if (typeof m.promises[k] === "function") m.promises[k] = deny;
    for (const C of ["Socket", "Server", "Agent", "ClientRequest", "TLSSocket"]) if (m[C]?.prototype) for (const k of ["connect", "listen", "bind", "send"]) if (typeof m[C].prototype[k] === "function") m[C].prototype[k] = deny;
  }
  try {
    require("node:dns/promises");
    const dp = require("node:dns/promises");
    for (const k of Object.keys(dp)) if (typeof dp[k] === "function") dp[k] = deny;
  } catch {}
  syncBuiltinESMExports();
  for (const g of ["WebSocket", "EventSource", "WebTransport"]) {
    try {
      Object.defineProperty(globalThis, g, { value: undefined, configurable: false, writable: false });
    } catch {}
  }
  for (const k of ["binding", "_linkedBinding", "dlopen"]) {
    try {
      Object.defineProperty(process, k, { value: deny, configurable: false, writable: false });
    } catch {}
  }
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
  const send = async () => {
    let body = null;
    const b = init.body ?? (req && method !== "GET" && method !== "HEAD" ? await req.arrayBuffer() : null);
    if (b != null) body = Buffer.from(typeof b === "string" ? b : b instanceof ArrayBuffer ? new Uint8Array(b) : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : String(b)).toString("base64");
    const r = await ask("fetch", { url, method, headers, body });
    return new Response(r.body == null ? null : Buffer.from(r.body, "base64"), { status: r.status, statusText: r.statusText, headers: r.headers });
  };
  return send();
}

async function main(start) {
  lockNetwork();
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

process.on("message", (m) => {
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
