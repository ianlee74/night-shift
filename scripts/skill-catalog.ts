import fs from "node:fs";
import path from "node:path";
import { catalog } from "../src/skills/catalog.js";

/** Writes the pipeline-designer skill's catalog; `--check` fails when the saved one is out of date. */
const file = path.join(import.meta.dirname, "..", "skills", "night-shift-pipeline", "reference", "catalog.md");
const text = catalog();
if (process.argv.includes("--check")) {
  const saved = fs.existsSync(file) ? fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n") : "";
  if (saved !== text) {
    console.error(`${file} is out of date. Run: npm run skill:catalog`);
    process.exit(1);
  }
} else {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  console.log(`Wrote ${file}`);
}
