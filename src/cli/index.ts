#!/usr/bin/env node
import { pipeName, resolveHome } from "../shared/home.js";
import { EXIT, type AppStatus, type CallResult } from "../shared/protocol.js";
import { callPipe, NotRunning, readToken } from "./client.js";

/**
 * `ns`: talks to the running app over the pipe. Milestone 1 has the skeleton (status, ping, pause,
 * resume, stop, commands); the rest of the command set lands with the features it drives.
 */

const HELP = `Night Shift

Usage: ns <command> [--json]

  status          Health, storage and the global pause
  ping            Checks the app answers
  pause | resume  Global pause: no new work starts anywhere
  stop            Quits Night Shift
  commands        Lists the app's commands
  help            This help

Exit codes: 0 ok, 1 error, 2 not allowed, 3 Night Shift isn't running.`;

// Running from source (tsx) means a development build, which keeps its own home and pipe.
const dev = import.meta.url.endsWith(".ts");

function print(json: boolean, value: unknown, text: () => string) {
  console.log(json ? JSON.stringify(value, null, 2) : text());
}

function statusText(s: AppStatus): string {
  const storage = s.storage.driver === "none" ? `unavailable (${s.storage.error})` : `${s.storage.driver}, SQLite ${s.storage.sqlite}`;
  return [
    `Night Shift ${s.version} is running${s.paused ? " (paused: no new work starts)" : ""}`,
    `  home     ${s.home}`,
    `  engine   pid ${s.pid}, up ${s.uptimeSec}s, Node ${s.node}${s.electron ? `, Electron ${s.electron}` : ""}`,
    `  storage  ${storage}`,
  ].join("\n");
}

const MAP: Record<string, string> = {
  status: "app.status",
  ping: "app.ping",
  pause: "app.pause",
  resume: "app.resume",
  stop: "app.stop",
  commands: "app.commands",
};

async function main(argv: string[]): Promise<number> {
  const json = argv.includes("--json");
  const [cmd = "help"] = argv.filter((a) => !a.startsWith("--"));
  if (cmd === "help" || argv.includes("--help")) {
    console.log(HELP);
    return EXIT.ok;
  }
  const target = MAP[cmd];
  if (!target) {
    console.error(`Unknown command: ${cmd}. Run \`ns help\`.`);
    return EXIT.error;
  }
  const home = resolveHome(dev);
  const token = readToken(home);
  if (!token) {
    console.error("Night Shift isn't running (no install token yet: start the app once).");
    return EXIT.notRunning;
  }
  let r: CallResult;
  try {
    r = await callPipe(pipeName(home, dev), token, target);
  } catch (e) {
    if (e instanceof NotRunning) {
      console.error(`${e.message} Start it with \`ns start\` or from the Start menu.`);
      return EXIT.notRunning;
    }
    console.error((e as Error).message);
    return EXIT.error;
  }
  if (!r.ok) {
    console.error(r.error.message);
    return r.error.code === "unauthorized" || r.error.code === "not_allowed" ? EXIT.notAllowed : EXIT.error;
  }
  switch (cmd) {
    case "status":
      print(json, r.result, () => statusText(r.result as AppStatus));
      break;
    case "commands":
      print(json, r.result, () =>
        (r.result as { name: string; access: string; summary: string }[]).map((c) => `${c.name.padEnd(14)} ${c.access.padEnd(5)}  ${c.summary}`).join("\n"),
      );
      break;
    case "stop":
      print(json, r.result, () => "Night Shift is stopping.");
      break;
    case "pause":
      print(json, r.result, () => "Paused: no new work will start. Running turns finish.");
      break;
    case "resume":
      print(json, r.result, () => "Resumed.");
      break;
    default:
      print(json, r.result, () => "Night Shift answered.");
  }
  return EXIT.ok;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error((e as Error).message);
    process.exit(EXIT.error);
  },
);
