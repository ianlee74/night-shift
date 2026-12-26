import fs from "node:fs";
import path from "node:path";
import { cant } from "../core/step-errors.js";

/**
 * How to start a program the owner named, without a shell. On Windows many programs people type,
 * npx among them, are `.cmd` files, which Windows only runs through cmd.exe. The usual ones just start
 * node with a script, so that is started directly; any other goes through cmd.exe, and only with
 * arguments cmd.exe can't read as anything but text.
 */

export interface Start {
  file: string;
  args: string[];
  /** The arguments are one line, already quoted for cmd.exe. */
  windowsVerbatimArguments?: boolean;
}

const isFile = (p: string) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

export function startOf(command: string, args: string[], env: NodeJS.ProcessEnv = process.env, cwd?: string, platform = process.platform): Start {
  if (platform !== "win32") return { file: command, args };
  const ext = path.extname(command).toLowerCase();
  const batch = ext === ".cmd" || ext === ".bat";
  if (ext === ".exe" || ext === ".com") return { file: command, args };
  // Windows takes the first of PATH, Path… when a program is given more than one.
  const key = Object.keys(env).sort().find((k) => k.toUpperCase() === "PATH");
  const named = /[\\/]/.test(command);
  const dirs = named ? [cwd ?? process.cwd()] : (key ? (env[key] ?? "") : "").split(";").map((d) => d.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
  const find = (exts: string[]) => dirs.flatMap((d) => exts.map((e) => path.resolve(d, command + e))).find(isFile);
  if (!batch && find([".com", ".exe"])) return { file: command, args };
  const shim = find(batch ? [""] : [".cmd", ".bat"]);
  if (!shim) return { file: command, args };

  const script = scriptOf(shim);
  if (script) {
    const node = path.join(path.dirname(shim), "node.exe");
    return { file: isFile(node) ? node : "node", args: [script, ...args] };
  }
  const bad = args.find((a) => /["%!^&|<>\r\n]/.test(a));
  if (bad !== undefined) throw cant(`${path.basename(shim)} is a batch file, and the argument ${JSON.stringify(bad)} has a character that means something else to a batch file. Choose the program it starts instead`);
  if (/[%!"]/.test(shim)) throw cant(`${path.basename(shim)} is a batch file in a folder with a % or ! in its name, which Windows can't start safely`);
  const quote = (s: string) => `"${s.replace(/\\+$/, (b) => b + b)}"`;
  return {
    file: path.join(env.SystemRoot ?? process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe"),
    args: ["/d", "/s", "/v:off", "/c", `"${[shim, ...args].map(quote).join(" ")}"`],
    windowsVerbatimArguments: true,
  };
}

/** The script a `.cmd` that npm wrote starts with node: npm's own two, or any package's program. */
function scriptOf(shim: string): string | undefined {
  const dir = path.dirname(shim);
  const own = /^(npm|npx)\.cmd$/i.exec(path.basename(shim));
  const cli = own && path.join(dir, "node_modules", "npm", "bin", `${own[1]!.toLowerCase()}-cli.js`);
  if (cli && isFile(cli)) return cli;
  try {
    const text = fs.readFileSync(shim, "utf8");
    const m = /SET "_prog=node"/i.test(text) ? /"%_prog%"\s+"%dp0%\\([^"%]+)" %\*/i.exec(text) : null;
    const script = m && path.join(dir, m[1]!);
    return script && isFile(script) ? script : undefined;
  } catch {
    return undefined;
  }
}
