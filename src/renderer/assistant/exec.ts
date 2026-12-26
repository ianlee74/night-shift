/** Engine commands for the Assistant: a failure keeps its code, which some answers depend on. */

export class Failed extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Calls an engine command, keeping the error's code (the page helper drops it). */
export async function exec<T = unknown>(cmd: string, args?: unknown): Promise<T> {
  const r = await window.nightShift.call<T>(cmd, args);
  if (!r.ok) throw new Failed(r.error.code, r.error.message);
  return r.result;
}
