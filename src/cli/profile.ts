import fs from "node:fs";
import path from "node:path";
import { POWERSHELL_SCRIPT } from "./complete.js";

/**
 * Tab completion in the owner's PowerShell profiles, on by default: the installer runs
 * `ns completion install --documents <Documents>` and the uninstaller `ns completion uninstall`.
 * The completer goes in a marked block, so installing again replaces it and uninstalling removes
 * only it. PowerShell 7's profile is created if missing. Windows PowerShell's is edited only if it
 * already exists: its default execution policy (Restricted) would print an error on every start
 * for a new profile, and Night Shift doesn't change execution policy.
 */

const BEGIN = "# >>> Night Shift tab completion (added by the installer; removed on uninstall) >>>";
const END = "# <<< Night Shift tab completion <<<";
const FILE = "Microsoft.PowerShell_profile.ps1";

/** The profiles: PowerShell 7 (created if missing) and Windows PowerShell (only if present). */
export function profilePaths(documents: string): { file: string; create: boolean }[] {
  return [
    { file: path.join(documents, "PowerShell", FILE), create: true },
    { file: path.join(documents, "WindowsPowerShell", FILE), create: false },
  ];
}

type Text = { text: string; encoding: "utf8" | "utf8bom" | "utf16le" };

function read(file: string): Text {
  const buf = fs.readFileSync(file);
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.subarray(2).toString("utf16le"), encoding: "utf16le" };
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.subarray(3).toString("utf8"), encoding: "utf8bom" };
  return { text: buf.toString("utf8"), encoding: "utf8" };
}

function write(file: string, t: Text): void {
  const body = t.encoding === "utf16le" ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(t.text, "utf16le")])
    : t.encoding === "utf8bom" ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(t.text, "utf8")])
    : Buffer.from(t.text, "utf8");
  fs.writeFileSync(file, body);
}

/** The text without our block (and the blank line before it, if we added one). */
export function withoutBlock(text: string): string {
  const re = new RegExp(`(\\r?\\n)?${escape(BEGIN)}[\\s\\S]*?${escape(END)}\\r?\\n?`, "g");
  return text.replace(re, "");
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The text with exactly one current block at the end. */
export function withBlock(text: string): string {
  const eol = text.includes("\r\n") || !text ? "\r\n" : "\n";
  const block = [BEGIN, ...POWERSHELL_SCRIPT.trimEnd().split(/\r?\n/), END].join(eol) + eol;
  const rest = withoutBlock(text);
  if (!rest) return block;
  return rest + (rest.endsWith("\n") ? "" : eol) + eol + block;
}

/** Adds or refreshes the block in each profile; returns the files changed. */
export function installCompletion(documents: string): string[] {
  const changed: string[] = [];
  for (const p of profilePaths(documents)) {
    const exists = fs.existsSync(p.file);
    if (!exists && !p.create) continue;
    const cur: Text = exists ? read(p.file) : { text: "", encoding: "utf8bom" };
    const next = withBlock(cur.text);
    if (next === cur.text) continue;
    fs.mkdirSync(path.dirname(p.file), { recursive: true });
    write(p.file, { ...cur, text: next });
    changed.push(p.file);
  }
  return changed;
}

/** Removes the block from each profile; a profile left empty is deleted. Returns the files changed. */
export function uninstallCompletion(documents: string): string[] {
  const changed: string[] = [];
  for (const p of profilePaths(documents)) {
    if (!fs.existsSync(p.file)) continue;
    const cur = read(p.file);
    const next = withoutBlock(cur.text);
    if (next === cur.text) continue;
    if (next.trim()) write(p.file, { ...cur, text: next });
    else fs.rmSync(p.file);
    changed.push(p.file);
  }
  return changed;
}
