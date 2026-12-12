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
const signing = publisher
  ? `The installer is code-signed by ${publisher}.`
  : "The installer isn't code-signed. Windows SmartScreen may warn that it doesn't know the publisher: press **More info**, then **Run anyway**.";
console.log(`${notes}\n\n${signing}`);
