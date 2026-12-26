import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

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

/**
 * Lets only you, Windows itself and administrators read a file, whatever its folder allows (the mode a
 * file is made with does nothing on Windows). Elsewhere the mode does it.
 */
export async function ownerOnly(file: string): Promise<void> {
  if (process.platform !== "win32") return fs.promises.chmod(file, 0o600);
  const run = promisify(execFile);
  const system = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const { stdout } = await run(path.join(system, "whoami.exe"), ["/user", "/fo", "csv", "/nh"], { windowsHide: true, timeout: 10_000 });
  const sid = /S-1-[\d-]+/.exec(stdout)?.[0];
  if (!sid) throw new Error("Windows didn't say which account this is");
  // Your own right first: were the second step to fail, the file would still be yours to read.
  await run(path.join(system, "icacls.exe"), [file, "/grant:r", `*${sid}:F`, "*S-1-5-18:F", "*S-1-5-32-544:F"], { windowsHide: true, timeout: 10_000 });
  await run(path.join(system, "icacls.exe"), [file, "/inheritance:r"], { windowsHide: true, timeout: 10_000 });
}
