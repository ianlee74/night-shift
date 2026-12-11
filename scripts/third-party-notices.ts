import fs from "node:fs";
import path from "node:path";
import { buildNotices, LICENSE_FILE, NOTICE_FILE, type Lock, type PkgFiles } from "../src/shared/notices.js";

/** Writes THIRD-PARTY-NOTICES.md from package-lock.json and node_modules. */
export const root = path.join(import.meta.dirname, "..");

export function readPkg(key: string): PkgFiles {
  const dir = path.join(root, ...key.split("/"));
  const out: PkgFiles = {};
  if (!fs.existsSync(dir)) return out;
  const files = fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();
  const lic = files.find((f) => LICENSE_FILE.test(f));
  const notice = files.find((f) => NOTICE_FILE.test(f));
  if (lic) out.license = fs.readFileSync(path.join(dir, lic), "utf8");
  if (notice) out.notice = fs.readFileSync(path.join(dir, notice), "utf8");
  try {
    const repo = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).repository;
    const url = typeof repo === "string" ? repo : repo?.url;
    if (url) out.repository = String(url);
  } catch {
    /* no readable package.json */
  }
  return out;
}

export const lock = (): Lock => JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const file = path.join(root, "THIRD-PARTY-NOTICES.md");
  fs.writeFileSync(file, buildNotices(lock(), readPkg));
  console.log(`Wrote ${file}`);
}
