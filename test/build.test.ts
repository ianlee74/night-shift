import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Builds the whole app the way `npm run dev` and `npm run app` do. The other tests import only the
 * modules they cover, so a syntax error or a bad import in any other file would pass them all and
 * stop the app from starting.
 */
const root = path.resolve(import.meta.dirname, "..");
const cli = path.join(path.dirname(createRequire(import.meta.url).resolve("electron-vite/package.json")), "bin", "electron-vite.js");

let out: string;
let built: { status: number | null; output: string };

beforeAll(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), "ns-build-"));
  // Its own process (vitest's NODE_ENV would change the build) and folder (so `out/` is left alone).
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
  delete env.NODE_ENV;
  delete env.FORCE_COLOR;
  const r = spawnSync(process.execPath, [cli, "build", "--outDir", out], { cwd: root, encoding: "utf8", env, timeout: 110_000 });
  built = { status: r.status, output: [r.error?.message, r.stdout, r.stderr].filter(Boolean).join("\n") };
}, 120_000);

afterAll(() => fs.rmSync(out, { recursive: true, force: true }));

describe("app build", () => {
  it("builds the main process, engine, preload and window without errors", () => {
    expect(built.status, built.output).toBe(0);
  });

  it.each(["main/index.js", "main/host.js", "main/bridge.js", "main/cli.js", "preload/index.cjs", "renderer/index.html"])("makes %s", (file) => {
    expect(fs.existsSync(path.join(out, file)), built.output).toBe(true);
  });
});
