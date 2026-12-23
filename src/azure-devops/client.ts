import { createHash } from "node:crypto";
import { callSignal } from "../core/call-signal.js";
import { run } from "../github/exec.js";

/**
 * Azure DevOps REST client: one organization (or an Azure DevOps Server collection), signed in
 * with the Azure CLI, a personal access token, or a service principal (a Microsoft Entra app). The
 * token lives only in this object's closure: never written to disk, logged, or put in an error.
 *
 * It keeps what the GitHub client keeps, the Azure DevOps way: a cooldown after a 429 (honouring
 * Retry-After), a short gap between writes, and a few calls in flight at once. Every Azure DevOps
 * connector that signs in the same way shares one client. Tests swap `fetch` for an in-memory
 * Azure DevOps (`setAzureDevOpsFetchForTests`).
 */

/** Azure DevOps' resource id in Microsoft Entra: tokens for it reach the REST API. */
export const ADO_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798";

export class AzureDevOpsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** A rate limit: when calls resume. A step that meets it waits until then, using no retry. */
    readonly until?: Date,
  ) {
    super(message);
  }
}

export interface AdoAuth {
  /** "az": the Azure CLI's sign-in; "secret": a personal access token; "app": a service principal. */
  mode: "az" | "secret" | "app";
  pat?: string;
  app?: { tenantId: string; clientId: string; clientSecret: string };
}

export interface AdoClientOptions {
  /** https://dev.azure.com/{organization}, or an Azure DevOps Server collection's address. */
  base: string;
  auth: AdoAuth;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface AzureDevOps {
  readonly base: string;
  /** A call to the REST API: `path` is under the organization (e.g. `/{project}/_apis/wit/wiql`); `api-version` is added when missing. */
  request<T = any>(method: string, path: string, body?: unknown, o?: { contentType?: string; version?: string; allow404?: boolean }): Promise<T>;
  /** Until when calls are paused by a rate limit, if they are. */
  blockedUntil(): Date | null;
  /** How it signs in. */
  readonly mode: AdoAuth["mode"];
}

const API_VERSION = "7.1";
const CONCURRENCY = 4;
const WRITE_GAP_MS = 250;
const DEFAULT_COOLDOWN_MS = 60_000;
/** The longest one call may take. */
const CALL_TIMEOUT_MS = 60_000;

class Slots {
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(private readonly n: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.n) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

/** A token from the Azure CLI's sign-in on this machine. */
export async function azToken(): Promise<{ token: string; expires: number }> {
  const args = ["account", "get-access-token", "--resource", ADO_RESOURCE, "--query", "{t:accessToken,e:expires_on}", "-o", "json"];
  // On Windows az is az.cmd, which Node won't start without a shell: go through cmd.exe (the arguments are fixed, never user text).
  const r = process.platform === "win32" ? await run("cmd.exe", ["/d", "/s", "/c", "az", ...args], { timeoutMs: 30_000 }) : await run("az", args, { timeoutMs: 30_000 });
  if (r.code !== 0) {
    const said = r.stderr.trim().split(/\r?\n/)[0]?.replace(/^ERROR:\s*/, "").slice(0, 200);
    throw new AzureDevOpsError(`The Azure CLI gave no token${said ? ` (${said})` : ""}. Run \`az login\` (install it from https://aka.ms/azcli if it's missing).`, 401);
  }
  try {
    const j = JSON.parse(r.stdout) as { t: string; e?: number };
    if (!j.t) throw new Error();
    return { token: j.t, expires: j.e ? j.e * 1000 : Date.now() + 30 * 60_000 };
  } catch {
    throw new AzureDevOpsError("The Azure CLI gave no token for Azure DevOps.", 401);
  }
}

/** Organization or collection address, without a trailing slash. */
export function baseOf(o: { organization?: string; serverUrl?: string }): string {
  if (o.serverUrl?.trim()) return o.serverUrl.trim().replace(/\/+$/, "");
  const org = (o.organization ?? "").trim();
  if (!org) throw new AzureDevOpsError("Set the Azure DevOps organization in this connector's settings.", 400);
  const m = /^https?:\/\/dev\.azure\.com\/([^/]+)/i.exec(org) ?? /^https?:\/\/([^.]+)\.visualstudio\.com/i.exec(org);
  return `https://dev.azure.com/${encodeURIComponent(m ? decodeURIComponent(m[1]!) : org)}`;
}

export function createAzureDevOps(o: AdoClientOptions): AzureDevOps {
  const send = o.fetch ?? fetch;
  /** Every call has a time limit: one that hangs would hold its step for good. `status` says whether it may have been carried out (504) or not (503). */
  const f = (url: string, init: RequestInit, status = 504): Promise<Response> =>
    send(url, { ...init, signal: callSignal(CALL_TIMEOUT_MS) }).catch((e) => {
      if ((e as Error)?.name === "TimeoutError") throw new AzureDevOpsError(`Azure DevOps didn't answer within ${CALL_TIMEOUT_MS / 1000} seconds`, status);
      throw e;
    });
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const slots = new Slots(CONCURRENCY);
  let cooldownUntil = 0;
  let lastWrite = 0;
  let writeChain: Promise<void> = Promise.resolve();
  let bearer: { token: string; expires: number } | null = null;

  const authHeader = async (): Promise<string> => {
    if (o.auth.mode === "secret") {
      if (!o.auth.pat) throw new AzureDevOpsError('No "token" secret is set for this connector: paste a personal access token.', 401);
      return `Basic ${Buffer.from(`:${o.auth.pat}`).toString("base64")}`;
    }
    if (!bearer || bearer.expires - now() < 5 * 60_000) {
      if (o.auth.mode === "az") bearer = await azToken();
      else {
        const app = o.auth.app!;
        const r = await f(`https://login.microsoftonline.com/${encodeURIComponent(app.tenantId)}/oauth2/v2.0/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "client_credentials", client_id: app.clientId, client_secret: app.clientSecret, scope: "https://app.vssps.visualstudio.com/.default" }).toString(),
        }, 503);
        const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
        if (!r.ok || !j.access_token) throw new AzureDevOpsError(`Microsoft Entra refused the service principal: ${(j.error_description ?? `HTTP ${r.status}`).split("\n")[0]}`, 401);
        bearer = { token: j.access_token, expires: now() + (j.expires_in ?? 3600) * 1000 };
      }
    }
    return `Bearer ${bearer.token}`;
  };

  const spaceWrite = async () => {
    const turn = writeChain.then(async () => {
      const wait = lastWrite + WRITE_GAP_MS - now();
      if (wait > 0) await sleep(wait);
      lastWrite = now();
    });
    writeChain = turn.catch(() => {});
    await turn;
  };

  const client: AzureDevOps = {
    base: o.base,
    mode: o.auth.mode,
    blockedUntil: () => (cooldownUntil > now() ? new Date(cooldownUntil) : null),
    async request(method, path, body, opts = {}) {
      if (cooldownUntil > now()) throw new AzureDevOpsError(`Azure DevOps asked Night Shift to slow down; calls resume at ${new Date(cooldownUntil).toISOString()}`, 429, new Date(cooldownUntil));
      const url = new URL(path.startsWith("http") ? path : `${o.base}${path}`);
      if (!url.searchParams.has("api-version")) url.searchParams.set("api-version", opts.version ?? API_VERSION);
      const write = method !== "GET";
      if (write) await spaceWrite();
      return slots.run(async () => {
        const headers: Record<string, string> = { authorization: await authHeader(), accept: "application/json" };
        if (body !== undefined) headers["content-type"] = opts.contentType ?? "application/json";
        let r = await f(url.toString(), { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        if (r.status === 401 && o.auth.mode !== "secret") {
          // An Entra token can be revoked early: get a new one once.
          bearer = null;
          headers.authorization = await authHeader();
          r = await f(url.toString(), { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        }
        if (r.status === 429) {
          const after = Number(r.headers.get("retry-after"));
          cooldownUntil = now() + (Number.isFinite(after) && after > 0 ? after * 1000 : DEFAULT_COOLDOWN_MS);
          throw new AzureDevOpsError(`Azure DevOps' rate limit: calls resume at ${new Date(cooldownUntil).toISOString()}`, 429, new Date(cooldownUntil));
        }
        if (r.status === 404 && opts.allow404) return null as never;
        const text = await r.text();
        if (!r.ok) {
          let msg = text.slice(0, 300);
          try {
            msg = (JSON.parse(text) as { message?: string }).message ?? msg;
          } catch {
            /* not JSON */
          }
          if (r.status === 401 || r.status === 203) msg = "Azure DevOps refused the sign-in: check the connector's token or sign-in.";
          throw new AzureDevOpsError(`Azure DevOps ${method} ${url.pathname}: ${r.status} ${msg}`, r.status);
        }
        // A sign-in page instead of JSON means the token wasn't accepted (Azure DevOps answers 203).
        if (r.status === 203) throw new AzureDevOpsError("Azure DevOps refused the sign-in: check the connector's token or sign-in.", 401);
        return (text ? JSON.parse(text) : null) as never;
      });
    },
  };
  return client;
}

/** How a shared client signs in. */
export interface SharedAdoAuth {
  base: string;
  auth: AdoAuth;
}

const shared = new Map<string, AzureDevOps>();
let testFetch: typeof fetch | null = null;

/** Tests install an in-memory Azure DevOps here. Under vitest a real one is refused unless installed. */
export function setAzureDevOpsFetchForTests(f: typeof fetch | null) {
  testFetch = f;
  shared.clear();
}

/** The shared client for an organization and sign-in. */
export function sharedAzureDevOps(o: SharedAdoAuth): AzureDevOps {
  if (!testFetch && process.env.VITEST) throw new AzureDevOpsError("Refusing to reach Azure DevOps from a test: install a fake with setAzureDevOpsFetchForTests.", 500);
  const secret = o.auth.mode === "secret" ? (o.auth.pat ?? "") : o.auth.mode === "app" ? `${o.auth.app?.tenantId}:${o.auth.app?.clientId}:${o.auth.app?.clientSecret}` : "az";
  const key = createHash("sha256").update(`${o.base}\n${o.auth.mode}\n${secret}`).digest("hex").slice(0, 16);
  let c = shared.get(key);
  if (!c) {
    c = createAzureDevOps({ base: o.base, auth: o.auth, ...(testFetch ? { fetch: testFetch, sleep: async () => {} } : {}) });
    shared.set(key, c);
  }
  return c;
}
