import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { programsNsh } from "../scripts/installer-programs.js";

/** Night Shift ships no vendor SDK, and its installer is a per-user wizard. */

const root = path.join(import.meta.dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");

describe("no vendor SDK", () => {
  it("is in neither package.json nor the lockfile", () => {
    for (const f of ["package.json", "package-lock.json"]) {
      const text = read(f);
      expect(text, f).not.toContain("@anthropic-ai/claude-agent-sdk");
      expect(text, f).not.toContain("@anthropic-ai/sdk");
      expect(text, f).not.toContain("node_modules/@anthropic-ai/");
    }
  });

  it("is imported by nothing in src", () => {
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && /from\s+["']@anthropic-ai\/|import\(["']@anthropic-ai\//.test(fs.readFileSync(p, "utf8"))) hits.push(p);
      }
    };
    walk(path.join(root, "src"));
    expect(hits).toEqual([]);
  });
});

describe("installer", () => {
  const cfg = parse(read("electron-builder.yml")) as Record<string, any>;
  const nsh = read("build/installer.nsh");

  it("is a per-user wizard with no admin rights, and unpacks nothing", () => {
    expect(cfg.asarUnpack).toBeUndefined();
    expect(cfg.nsis).toMatchObject({ oneClick: false, perMachine: false, allowElevation: false });
  });

  it("skips the all-users page, asks about AI programs after install, and stays silent for updates", () => {
    expect(nsh).toMatch(/!macro customInstallMode\s+StrCpy \$isForceCurrentInstall "1"/);
    expect(nsh).toContain("!macro customFinishPage");
    expect(nsh).toContain("Page custom ProgramsPage ProgramsLeave");
    expect(nsh).toMatch(/\$\{If\} \$\{Silent\}\s+Abort/);
    expect(nsh).toMatch(/\$\{If\} \$\{isUpdated\}\s+Abort/);
    expect(nsh).toContain('"--updated"');
  });

  it("silent installs never wait for a click: every MessageBox has /SD", () => {
    const boxes = nsh.split("\n").filter((l) => !l.trim().startsWith(";") && /MessageBox/i.test(l));
    for (const l of boxes) expect(l, l).toMatch(/\/SD\b/);
  });

  it("never downloads or runs a vendor installer", () => {
    const code = nsh.split("\n").filter((l) => !l.trim().startsWith(";")).join("\n");
    expect(code).not.toMatch(/inetc|NSISdl|download|install\.ps1|npm install|ExecWait|ExecShellWait/i);
  });

  it("stays unsigned in the config: signing is release-only, from the workflow", () => {
    const text = read("electron-builder.yml");
    expect(text).not.toMatch(/azureSignOptions|signtoolOptions|forceCodeSigning/);
  });

  it("names the installer without spaces, as latest.yml and the docs do", () => {
    expect(read("electron-builder.yml")).toMatch(/^ {2}artifactName: Night-Shift-Setup-\$\{version\}\.\$\{ext\}$/m);
  });

  it("names the uninstall entry Night Shift with no version, as winget and the smoke test expect", () => {
    expect(read("electron-builder.yml")).toMatch(/^ {2}uninstallDisplayName: \$\{productName\}$/m);
    expect(read("scripts/smoke-install.ps1")).toContain("DisplayName -eq 'Night Shift'");
  });

  it("pins the build tools to exact versions", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const n of ["electron-builder", "electron-vite", "electron-updater"]) expect(all[n], n).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("has programs.nsh up to date (run `npm run installer:programs`)", () => {
    expect(read("build/programs.nsh")).toBe(programsNsh().replace(/\r\n/g, "\n"));
  });
});
