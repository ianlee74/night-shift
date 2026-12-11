import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseDn } from "builder-util-runtime";

/**
 * Fails unless every .exe under dist/win-unpacked and the installer named in dist/latest.yml is
 * validly signed by the expected publisher (the same CN rule as electron-updater) and timestamped.
 * Publisher: first argument or SIGN_PUBLISHER.
 */
export type SignatureResult = {
  file: string;
  Status: number | string;
  Subject?: string | null;
  Timestamped?: boolean;
};

export function signatureProblems(results: SignatureResult[], publisher: string): string[] {
  const found: string[] = [];
  if (!publisher) return ["No expected publisher: set SIGN_PUBLISHER."];
  if (results.length === 0) return ["No files to check."];
  for (const r of results) {
    const status = r.Status === 0 || r.Status === "Valid" ? "Valid" : String(r.Status);
    if (status !== "Valid") {
      found.push(`${r.file}: signature is ${status}, not Valid`);
      continue;
    }
    const cn = r.Subject ? parseDn(r.Subject).get("CN") : undefined;
    if (cn !== publisher) found.push(`${r.file}: signed by "${cn ?? r.Subject ?? "nobody"}", expected "${publisher}"`);
    if (!r.Timestamped) found.push(`${r.file}: no timestamp`);
  }
  return found;
}

function exes(d: string): string[] {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? exes(p) : /\.exe$/i.test(e.name) ? [p] : [];
  });
}

function inspect(file: string): SignatureResult {
  const script =
    "$s = Get-AuthenticodeSignature -LiteralPath $args[0]; " +
    "[pscustomobject]@{ Status = [int]$s.Status; Subject = $s.SignerCertificate.Subject; Timestamped = ($null -ne $s.TimeStamperCertificate) } | ConvertTo-Json -Compress";
  const out = execFileSync("powershell", ["-NoProfile", "-Command", script, file], { encoding: "utf8" });
  return { file, ...(JSON.parse(out) as Omit<SignatureResult, "file">) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const dist = path.join(import.meta.dirname, "..", "dist");
  const publisher = process.argv[2] ?? process.env.SIGN_PUBLISHER ?? "";
  const yml = path.join(dist, "latest.yml");
  if (!fs.existsSync(yml) || !fs.existsSync(path.join(dist, "win-unpacked"))) {
    console.error("Nothing to check: build the installer first.");
    process.exit(1);
  }
  const m = /^path:\s*(.+)$/m.exec(fs.readFileSync(yml, "utf8"));
  const installer = m?.[1]?.trim().replace(/^["']|["']$/g, "");
  if (!installer) {
    console.error("No path: line in dist/latest.yml");
    process.exit(1);
  }
  const files = [...exes(path.join(dist, "win-unpacked")), path.join(dist, installer)];
  const bad = signatureProblems(files.map(inspect), publisher);
  if (bad.length) {
    console.error(`Signature check failed:\n${bad.map((b) => `  ${b}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`Signature check passed: ${files.length} files signed by ${publisher}.`);
}
