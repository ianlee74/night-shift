import type { ProviderError, ProviderStatus, Usage } from "../sdk/index.js";
import { retryAfter } from "../connectors/http.js";
import { providerOutage } from "../core/step-errors.js";

export function perr(code: ProviderError["code"], message: string, resetsAt?: string): ProviderError {
  return Object.assign(new Error(message), { code, resetsAt }) as ProviderError;
}

/** A failed status check's answer: an outage says nothing about the sign-in, so it's told apart. */
export const notOk = (e: unknown): ProviderStatus => ({ ok: false, detail: (e as Error).message, ...(providerOutage(e) ? { unavailable: true } : {}) });

/** An error of a call that was made and billed all the same: Night Shift records what it used. */
export function billed<E extends Error>(e: E, usage: Usage | undefined, model?: string): E {
  return Object.assign(e, usage ? { usage } : {}, model ? { model } : {});
}

/** Waits, unless `signal` stops the call first (it then throws the signal's reason). */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(t);
      reject(signal!.reason);
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * JSON over HTTPS for API-key providers: bearer auth (or the vendor's own key header), 429s retried after Retry-After (up to three
 * times, at most two minutes each), 401 reported as signed out. A 403 is only this call's failure (a
 * model or feature the key may not use), so it doesn't hold the account's other work. An error keeps the
 * answer's `status`, or the network's error as its `cause`, so routing knows an outage. The key is never logged.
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
    let r: Response;
    let text: string;
    try {
      r = await fetch(o.url, {
        method: o.method ?? (o.body === undefined ? "GET" : "POST"),
        headers: { ...(o.keyHeader ? { [o.keyHeader]: o.key } : { authorization: `Bearer ${o.key}` }), accept: "application/json", ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...o.headers },
        ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
        signal: AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? 120_000), ...(o.signal ? [o.signal] : [])]),
      });
      text = await r.text();
    } catch (e) {
      if (o.signal?.aborted || (e as Error).name === "TimeoutError") throw e;
      const c = (e as { cause?: { code?: string; message?: string } }).cause;
      throw new Error(`${o.name} couldn't be reached: ${c?.code ?? c?.message ?? (e as Error).message}`, { cause: e });
    }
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
      await pause(wait * 1000, o.signal);
      continue;
    }
    if (r.status === 401) throw perr("signed_out", `${o.name} refused the API key (401)`);
    const detail = ex?.message ?? (typeof body?.error?.message === "string" ? body.error.message : text.slice(0, 300));
    throw Object.assign(new Error(`${o.name} answered ${r.status}${detail ? `: ${detail}` : ""}`), { status: r.status });
  }
}
