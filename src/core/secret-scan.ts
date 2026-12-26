import { SECRET_VALUE } from "../shared/secrets-shape.js";

/**
 * Looks for keys and tokens typed where they don't belong, before a file leaves this computer: an
 * exported project or pipeline, or a project's backup, which is pushed by itself.
 */

/** The paths of every value in a document that looks like a key or token. */
export function scanSecrets(doc: unknown): string[] {
  const hits: string[] = [];
  const walk = (v: unknown, at: string) => {
    if (typeof v === "string") {
      if (SECRET_VALUE.test(v)) hits.push(at);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v)) {
        const p = at ? `${at}.${k}` : k;
        if (SECRET_VALUE.test(k)) hits.push(`${at ? `${at}: ` : ""}a name`);
        walk(x, p);
      }
  };
  walk(doc, "");
  return hits;
}

export class ExportRefused extends Error {
  constructor(
    public hits: string[],
    what = "This project",
    done = "exported",
  ) {
    super(`${what} holds values that look like keys or tokens, so it wasn't ${done}: ${hits.join("; ")}. Move each to a secret (Secret headers, Secret environment, or a secret variable) and try again.`);
  }
}

/** Throws when the document holds something shaped like a key. */
export function refuseSecrets(doc: unknown, what: string, done: string): void {
  const hits = scanSecrets(doc);
  if (hits.length) throw new ExportRefused(hits, what, done);
}
