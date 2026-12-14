// A stand-in for the Claude Code program, for tests. Run with Node; reads its plan from the file in
// FAKE_PLAN ({ lines: [...], stderr?, code?, models?, error?, hang? }) and appends what it was
// given (arguments, environment, MCP file contents, stdin lines) to the JSON array in FAKE_REC.
import fs from "node:fs";

const argv = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(process.env.FAKE_PLAN, "utf8"));
const env = { ...process.env };
delete env.FAKE_PLAN;
delete env.FAKE_REC;

let mcp;
const at = argv.indexOf("--mcp-config");
if (at >= 0) {
  try {
    mcp = JSON.parse(fs.readFileSync(argv[at + 1], "utf8"));
  } catch {}
}
const record = (extra = {}) => {
  let all = [];
  try {
    all = JSON.parse(fs.readFileSync(process.env.FAKE_REC, "utf8"));
  } catch {}
  all.push({ argv, env, mcp, mcpFile: at >= 0 ? argv[at + 1] : undefined, ...extra });
  // Write then rename, so a run killed mid-write (an aborted run) never leaves a half-written file.
  const tmp = `${process.env.FAKE_REC}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all));
  fs.renameSync(tmp, process.env.FAKE_REC);
};

let input = "";
process.stdin.setEncoding("utf8");
if (argv.includes("--input-format")) {
  // The control protocol: answer one initialize request; never expect a user message.
  process.stdin.on("data", (d) => {
    input += d;
    const lines = input.split("\n").filter(Boolean);
    record({ stdin: lines });
    if (plan.hang) return;
    const req = JSON.parse(lines[0]);
    const response = plan.error ? { subtype: "error", request_id: req.request_id, error: plan.error } : { subtype: "success", request_id: req.request_id, response: { models: plan.models, account: {} } };
    process.stdout.write(JSON.stringify({ type: "control_response", response }) + "\n");
  });
  process.stdin.on("end", () => process.exit(0));
} else {
  process.stdin.on("data", (d) => (input += d));
  process.stdin.on("end", () => {
    record({ prompt: input });
    for (const l of plan.lines ?? []) process.stdout.write((typeof l === "string" ? l : JSON.stringify(l)) + "\n");
    if (plan.stderr) process.stderr.write(plan.stderr);
    process.exit(plan.code ?? 0);
  });
}
