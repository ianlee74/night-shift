import fs from "node:fs";
import path from "node:path";
import { changelogSection } from "../src/shared/release.js";

/** Prints the release notes for a version (`npm run release:notes -- X.Y.Z > notes.md`). */
const version = (process.argv[2] ?? "").replace(/^v/, "");
const log = fs.readFileSync(path.join(import.meta.dirname, "..", "CHANGELOG.md"), "utf8");
const notes = changelogSection(log, version);
if (!notes) {
  console.error(`CHANGELOG.md has no notes for ${version}`);
  process.exit(1);
}
const publisher = process.env.SIGN_PUBLISHER;
console.log(notes + (publisher ? `\n\nThe installer is code-signed by ${publisher}.` : ""));
