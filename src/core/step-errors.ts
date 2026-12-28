/**
 * What a step's failure means for what happens next (docs/STEP-STANDARD.md, rules 1 to 3). The
 * engine reads three marks off an error, whoever threw it:
 *
 * - `retry: false`: trying again can't help, or could do a write twice. It skips the retries.
 * - `until`: the service said when it takes calls again (a rate limit). The step waits, using no retry.
 * - `unavailable`: the service couldn't be reached. The step waits and looks again, using no retry.
 */
export interface StepErrorMarks {
  retry?: boolean;
  until?: Date;
  unavailable?: boolean;
}

/** How long a step waits before it looks again at a service that couldn't be reached (a blip passes soon), then between looks, and for how long in all. */
export const OUTAGE_FIRST_MS = 60_000;
export const OUTAGE_RECHECK_MS = 5 * 60_000;
export const OUTAGE_MAX_MS = 2 * 3_600_000;

/** An error no retry can fix: a missing setting, an empty text, a function that isn't installed. */
export const cant = (message: string, cause?: unknown): Error & { retry: false } => Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { retry: false as const });

/** The call never got there. */
const NOT_SENT = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "UND_ERR_CONNECT_TIMEOUT"]);
/** The call went out and no answer came back, so it may have been carried out. */
const NO_ANSWER = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

/** What a failed call to a service says: it wasn't reached, it didn't answer, or it answered with an error (null). */
export function outageOf(e: unknown): "not-sent" | "no-answer" | null {
  for (let x = e as { name?: string; code?: unknown; status?: unknown; cause?: unknown } | undefined, n = 0; x && typeof x === "object" && n < 5; x = x.cause as typeof x, n++) {
    if (x.status === 503 || (typeof x.code === "string" && NOT_SENT.has(x.code))) return "not-sent";
    if (x.status === 502 || x.status === 504 || x.name === "TimeoutError" || (typeof x.code === "string" && NO_ANSWER.has(x.code))) return "no-answer";
  }
  return null;
}

/**
 * An AI provider's outage: it answered with a server error, or couldn't be reached. Not a call that ran
 * into a time limit: that question or run may just take long, on any account, and was maybe billed.
 */
export function providerOutage(e: unknown): boolean {
  for (let x = e as { name?: string; code?: unknown; status?: unknown; cause?: unknown } | undefined, n = 0; x && typeof x === "object" && n < 5; x = x.cause as typeof x, n++) {
    if (x.name === "TimeoutError" || x.code === "UND_ERR_HEADERS_TIMEOUT" || x.code === "UND_ERR_BODY_TIMEOUT") return false;
    if (x.code === "unavailable" || (typeof x.status === "number" && x.status >= 500)) return true;
    if (typeof x.code === "string" && (NOT_SENT.has(x.code) || NO_ANSWER.has(x.code))) return true;
  }
  return false;
}

/** Errors already read, or that aren't a connection's (an AI provider's): what they mean isn't worked out again further up. */
const settled = new WeakSet<object>();
export function settleError(e: unknown): unknown {
  if (e && typeof e === "object") settled.add(e);
  return e;
}
const isSettled = (e: unknown): boolean => {
  for (let x = e as { cause?: unknown } | undefined, n = 0; x && typeof x === "object" && n < 5; x = x.cause as typeof x, n++) if (settled.has(x)) return true;
  return false;
};

/** The address has no such name: a mistyped one looks like this, and so does being offline. */
export function nameNotFound(e: unknown): boolean {
  for (let x = e as { code?: unknown; cause?: unknown } | undefined, n = 0; x && typeof x === "object" && n < 5; x = x.cause as typeof x, n++) if (x.code === "ENOTFOUND") return true;
  return false;
}

/**
 * Marks a connection's error. A write with no answer may have happened: unless doing it again is
 * harmless (`repeatable`), it is never tried again by itself.
 */
export function markCallError(e: unknown, call: { write: boolean; repeatable?: boolean }): unknown {
  if (!e || typeof e !== "object" || isSettled(e)) return e;
  return settleError(mark(e, call));
}

function mark(e: object, call: { write: boolean; repeatable?: boolean }): unknown {
  const m = e as StepErrorMarks & Error;
  if (m.retry === false || m.until instanceof Date) return e;
  const o = outageOf(e);
  if (!o) return e;
  if (o === "no-answer" && call.write && !call.repeatable) return cant(`${m.message}. It may or may not have happened, so it isn't tried again by itself: check before you retry`, e);
  try {
    m.unavailable = true;
    return e;
  } catch {
    return Object.assign(new Error(m.message, { cause: e }), { unavailable: true });
  }
}

/** The marks of an error, to put on another one made from its message (across a process, say). */
export function marksOf(e: unknown): StepErrorMarks {
  const m = (e ?? {}) as StepErrorMarks;
  return { ...(m.retry === false ? { retry: false } : {}), ...(m.until instanceof Date ? { until: m.until } : {}), ...(m.unavailable ? { unavailable: true } : {}) };
}
