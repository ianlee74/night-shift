import { plainVersionProblem } from "../src/shared/release.js";

/** Checks a version is plain X.Y.Z (`npm run release:check -- 1.99.0`), for the test feed's version input. */
const v = process.argv[2] ?? "";
const bad = plainVersionProblem(v);
if (bad) {
  console.error(bad);
  process.exit(1);
}
console.log(`OK: ${v}`);
