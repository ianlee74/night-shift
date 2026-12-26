/**
 * Connections that start a program on this PC: a Script connection, and an MCP server reached by
 * command. Such a connection arrives with its command when it is imported, so what it would run is
 * shown, and nothing starts until the owner has approved it (see core/program-trust.ts).
 */

export interface Program {
  command: string;
  args: string[];
  cwd?: string;
  /** Environment settings it gets, by name. They can change what a program does, so they are approved too. */
  env: Record<string, string>;
  /** Environment settings filled from the connection's secrets: the name, and which secret. */
  secretEnv: Record<string, string>;
}

const strings = (v: unknown): Record<string, string> => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)])) : {});

/** The program a connection would start, or null when it starts none. */
export function programOf(type: string, config: unknown): Program | null {
  const c = (config && typeof config === "object" ? config : {}) as Record<string, unknown>;
  if (type !== "script" && !(type === "mcp" && c.transport !== "http")) return null;
  return {
    command: typeof c.command === "string" ? c.command : "",
    args: Array.isArray(c.args) ? c.args.map(String) : [],
    ...(typeof c.cwd === "string" && c.cwd ? { cwd: c.cwd } : {}),
    env: strings(c.env),
    secretEnv: strings(c.secretEnv),
  };
}

const quoted = (s: string) => (s === "" || /[\s"]/.test(s) ? JSON.stringify(s) : s);

/** The program as one line to read: the command, its arguments, then the folder and settings it gets. */
export function programLine(p: Program): string {
  const env = Object.entries(p.env).map(([k, v]) => `${k}=${quoted(v)}`);
  return [
    [p.command || "(no program set)", ...p.args].map((x, i) => (i ? quoted(x) : x)).join(" "),
    ...(p.cwd ? [`in ${p.cwd}`] : []),
    ...(env.length ? [`with ${env.join(" ")}`] : []),
  ].join(", ");
}
