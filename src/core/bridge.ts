import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { BridgeTool } from "../bridge/mcp.js";
import type { Access } from "../sdk/index.js";
import type { Grantee } from "./gateway.js";
import type { Gateway } from "./gateway.js";

/**
 * Per-run bridge tokens. A token is opened for one AI run, as one worker, over a chosen set of its
 * granted connectors, and revoked when the run ends or is stopped. The bridge process holds only
 * that token, so it can list and call those tools through the gateway (which checks grants and dry
 * runs again on every call) and nothing else.
 */

export interface BridgeSession {
  worker: Grantee;
  stepRun?: number;
  dryRun: boolean;
  connectors: string[];
  workId: number;
  /** The work's pipeline: every call reaches only what it uses of a connector. */
  pipeline?: string;
  /** Night Shift's own tools offered alongside the connectors' (e.g. ask_advisor). */
  extra?: OwnTools["own"];
  /** Called after each tool call, for the work item's timeline. */
  onCall?(c: { connector: string; tool: string; access: Access; input: unknown; ok: boolean; error?: string }): void;
}

/**
 * A run that gets Night Shift's own tools instead of a worker's connectors (e.g. the pipeline
 * designer chat): exactly these tools, nothing else.
 */
export interface OwnTools {
  own: {
    list(): BridgeTool[];
    call(name: string, args: unknown): Promise<unknown>;
  };
}

/** MCP server name; Claude Code's tool names become `mcp__nightshift__<name>`. No hyphens. */
export const BRIDGE_SERVER = "nightshift";

const safe = (s: string) => s.replace(/[^A-Za-z0-9_]/g, "_");

/** A tool's name in a run: 64 characters at most. One that is cut, or that another tool already has, ends in a short code of its own. */
function bridgeName(connector: string, tool: string, taken: (name: string) => boolean): string {
  const name = `${safe(connector)}__${safe(tool)}`;
  if (name.length <= 64 && !taken(name)) return name;
  return `${name.slice(0, 55)}_${createHash("sha256").update(JSON.stringify([connector, tool])).digest("hex").slice(0, 8)}`;
}

export class Bridges {
  private open_ = new Map<string, (BridgeSession & { tools?: Map<string, { connector: string; tool: string; access: Access }> }) | OwnTools>();

  constructor(private readonly gateway: Gateway) {}

  open(s: BridgeSession | OwnTools): string {
    const token = randomBytes(24).toString("base64url");
    this.open_.set(token, { ...s });
    return token;
  }

  revoke(token: string) {
    this.open_.delete(token);
  }

  get size() {
    return this.open_.size;
  }

  /** Whether a run that is going has this token. */
  known(token: string): boolean {
    try {
      return !!this.session(token);
    } catch {
      return false;
    }
  }

  private session(token: unknown) {
    if (typeof token !== "string") throw new Error("not allowed");
    for (const [t, s] of this.open_) {
      const a = Buffer.from(t);
      const b = Buffer.from(token);
      if (a.length === b.length && timingSafeEqual(a, b)) return s;
    }
    throw new Error("This bridge token isn't valid (the run has ended).");
  }

  /** The tool names a run may use, for Claude Code's allow list. */
  async toolNames(token: string): Promise<string[]> {
    return (await this.list(token)).map((t) => `mcp__${BRIDGE_SERVER}__${t.name}`);
  }

  async list(token: unknown): Promise<BridgeTool[]> {
    const s = this.session(token);
    if ("own" in s) return s.own.list();
    const out: BridgeTool[] = [];
    const map = new Map<string, { connector: string; tool: string; access: Access }>();
    for (const id of s.connectors) {
      const h = this.gateway.handle({ worker: s.worker, dryRun: s.dryRun, pipeline: s.pipeline }, id);
      for (const t of await h.tools()) {
        if (s.dryRun && t.access === "write") continue;
        const name = bridgeName(id, t.name, (n) => map.has(n));
        map.set(name, { connector: id, tool: t.name, access: t.access });
        const schema = t.inputSchema ? { ...t.inputSchema } : t.input ? (z.toJSONSchema(t.input(z)) as Record<string, unknown>) : { type: "object", properties: {} };
        delete schema.$schema;
        out.push({ name, description: `[${h.name}${t.access === "write" ? ", writes" : ""}] ${t.description}`, inputSchema: schema });
      }
    }
    s.tools = map;
    if (s.extra) out.push(...s.extra.list().filter((t) => !map.has(t.name)));
    return out;
  }

  async call(token: unknown, name: string, args: unknown): Promise<unknown> {
    const s = this.session(token);
    if ("own" in s) {
      if (!s.own.list().some((t) => t.name === name)) throw new Error(`No tool "${name}" in this run`);
      return s.own.call(name, args);
    }
    if (!s.tools) await this.list(token);
    const t = s.tools!.get(name);
    if (!t && s.extra?.list().some((x) => x.name === name)) return s.extra.call(name, args);
    if (!t) throw new Error(`No tool "${name}" in this run`);
    try {
      const r = await this.gateway.call({ worker: s.worker, dryRun: s.dryRun, workId: s.workId, stepRun: s.stepRun, pipeline: s.pipeline }, t.connector, t.tool, args);
      s.onCall?.({ ...t, input: args, ok: true });
      return r;
    } catch (e) {
      s.onCall?.({ ...t, input: args, ok: false, error: (e as Error).message });
      throw e;
    }
  }
}
