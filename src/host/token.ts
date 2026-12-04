import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** The install token: made once per home, read by the CLI, never printed or logged. */
export function ensureToken(file: string): string {
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    if (t.length >= 32) return t;
  } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const t = randomBytes(32).toString("hex");
  fs.writeFileSync(file, t, { mode: 0o600 });
  return t;
}
