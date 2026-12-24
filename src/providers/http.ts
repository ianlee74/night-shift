import type { ProviderError } from "../sdk/index.js";
import { retryAfter } from "../connectors/http.js";

export function perr(code: ProviderError["code"], message: string, resetsAt?: string): ProviderError {
  return Object.assign(new Error(message), { code, resetsAt }) as ProviderError;
}

/**
 * JSON over HTTPS for API-key providers: bearer auth (or the vendor's own key header), 429s retried after Retry-After (up to three
 * times, at most two minutes each), 401/403 reported as signed out. The key is never logged.
 */
export async function callJson<T>(o: {
  name: string;
  url: string;
  method?: string;
  key: string | undefined;
  /** The header that carries the key as it is, for vendors that don't take it as a bearer token. */
  keyHeader?: string;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Ends the call (and any wait before another try) when aborted. */
  signal?: AbortSignal;
  log: (m: string) => void;
  /**
   * Turns a vendor error body into a message and, for quota errors, a usage-limit code (with
   * `resetsAt` when known). `waitS`: how long the body says to wait, for vendors that send no
   * Retry-After header.
   */
  explain?: (status: number, body: any) => { message: string; code?: ProviderError["code"]; resetsAt?: string; waitS?: number } | undefined;
  /** Statuses worth waiting on and trying again (honouring Retry-After). Default: 429. */
  retry?: number[];
}): Promise<T> {
  if (!o.key) throw perr("signed_out", `${o.name} needs its apiKey secret`);
  for (let attempt = 0; ; attempt++) {
    o.signal?.throwIfAborted();
    const r = await fetch(o.url, {
      method: o.method ?? (o.body === undefined ? "GET" : "POST"),
      headers: { ...(o.keyHeader ? { [o.keyHeader]: o.key } : { authorization: `Bearer ${o.key}` }), accept: "application/json", ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...o.headers },
      ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
      signal: AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? 120_000), ...(o.signal ? [o.signal] : [])]),
    });
    const text = await r.text();
    let body: any = undefined;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      /* not JSON */
    }
    if (r.ok) return body as T;
    const ex = o.explain?.(r.status, body);
    if (ex?.code) throw perr(ex.code, `${o.name}: ${ex.message}`, ex.resetsAt);
    if ((o.retry ?? [429]).includes(r.status) && attempt < 3) {
      const wait = Math.min(retryAfter(r.headers.get("retry-after"), ex?.waitS ?? (r.status === 429 ? 10 : 2 ** (attempt + 1))), 120);
      o.log(`${r.status === 429 ? "rate limited" : `answered ${r.status}`}; waiting ${wait}s`);
      await new Promise((res) => setTimeout(res, wait * 1000));
      continue;
    }
    if (r.status === 401 || r.status === 403) throw perr("signed_out", `${o.name} refused the API key (${r.status})`);
    const detail = ex?.message ?? (typeof body?.error?.message === "string" ? body.error.message : text.slice(0, 300));
    throw new Error(`${o.name} answered ${r.status}${detail ? `: ${detail}` : ""}`);
  }
}
