import { nextVersions } from "./test/helpers/sample-host.js";
import { updateFor } from "./src/core/samples.js";
const l = nextVersions({ "request-routing": ["Requests that come in", "Requests which come in"] });
console.log(l.map((s) => s.id + ":" + s.version).join(" "));
console.log(updateFor({ id: "x", steps: [], origin: { sample: "request-routing", version: 1 } }, l, {}));
