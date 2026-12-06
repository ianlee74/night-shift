import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import script from "../src/connectors/script.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch, type CommandTable } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { buildScriptPrompt, cleanEditor, cleanEnv, editorLaunch, extractCode, fallbackEditor, findProgram, scriptCommands, scriptPath, scriptsDir, SCRIPT_STAGE, type Sys } from "../src/host/script-gen.js";
import { defineProvider, type AskRequest } from "../src/sdk/index.js";

/** "Write a script for me": the prompt, reading the AI's answer, where files may go, and how an editor is started. */

const GOOD = `// Watches nothing much.\nconsole.log(JSON.stringify([{ ref: "a-1", title: "First" }, { ref: "a-2", title: process.env.WHO ?? "nobody" }]));\n`;

const st = { asks: [] as AskRequest[], answer: {} as unknown };
const provider = defineProvider({
  kind: "provider",
  type: "sg-ai",
  title: "AI",
  create: () => ({
    ask: async (req) => {
      st.asks.push(req);
      return { value: st.answer, model: "sg-model-1", usage: { inputTokens: 1200, outputTokens: 300, costUsd: 0.0123, costSource: "vendor" as const } };
    },
  }),
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

function setup({ withProvider = true, sys }: { withProvider?: boolean; sys?: Sys } = {}) {
  Object.assign(st, { asks: [], answer: { script: GOOD, explanation: " It prints two items. ", env: [{ name: "WHO", secret: false, about: "A name." }] } });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-script-"));
  dirs.push(home);
  const db = new DatabaseSync(path.join(home, "t.db"));
  dbs.push(db);
  const r = new Registry();
  for (const m of [provider, script]) r.register(m);
  const e = new Engine({ db, home, registry: r, secrets: new MemorySecrets(), publish: () => {} });
  if (withProvider) e.store.putConfig("provider", { id: "ai", name: "My AI", type: "sg-ai", config: {}, isDefault: true });
  const spawned: { command: string; args: string[]; options: Record<string, unknown> }[] = [];
  let failing: string[] = [];
  const spawn = ((command: string, args: string[], options: Record<string, unknown>) => {
    spawned.push({ command, args, options });
    const child = new EventEmitter() as EventEmitter & { unref(): void };
    child.unref = () => {};
    setImmediate(() => (failing.some((f) => command.includes(f)) ? child.emit("error", new Error("ENOENT")) : child.emit("spawn")));
    return child;
  }) as never;
  const table: CommandTable = {
    ...engineCommands({ engine: e, home, modulesDir: path.join(home, "modules"), reloadModules: async () => {} }),
    ...scriptCommands({ engine: e, home, execPath: process.execPath, electron: false, spawn, ...(sys ? { sys } : {}) }),
  };
  const cmd = async (name: string, args: object = {}) => {
    const res = (await dispatch(table, name, args, { origin: "ui" })) as any;
    if (!res.ok) throw new Error(res.error.message);
    return res.result;
  };
  return { e, home, cmd, spawned, fail: (names: string[]) => (failing = names) };
}

describe("script paths", () => {
  const home = path.resolve("some-home");
  it("puts a script in the scripts folder, named by id and language", () => {
    expect(scriptPath(home, "new-orders", "node")).toBe(path.join(scriptsDir(home), "new-orders.mjs"));
    expect(scriptPath(home, "a", "powershell")).toBe(path.join(scriptsDir(home), "a.ps1"));
    expect(scriptPath(home, "a", "python")).toBe(path.join(scriptsDir(home), "a.py"));
  });
  it("refuses ids that could leave the folder, and unknown languages", () => {
    for (const id of ["../x", "..", "a/b", "a\\b", "C:\\x", "/etc/passwd", "a.b", "A", "", " a", "a ", "con:", "x".repeat(65), null, 7, undefined])
      expect(() => scriptPath(home, id, "node"), String(id)).toThrow(/lower-case/);
    for (const lang of ["bash", "", "../node", "__proto__", "constructor", undefined]) expect(() => scriptPath(home, "ok", lang), String(lang)).toThrow(/language/);
  });
});

describe("the prompt", () => {
  it("states the output contract and the limits, and carries the owner's words apart from them", () => {
    const { system, prompt } = buildScriptPrompt({ prompt: "  New rows in orders.csv  ", language: "node" });
    for (const needle of ["JSON array", "JSON lines", "ref (a stable id", "standard error", "non-zero", "nothing to install", "No network access unless", "Never put a password", "At most two secret", "ES module", "No Markdown fences", "never run anything"])
      expect(system, needle).toContain(needle);
    expect(prompt).toContain("<request>\nNew rows in orders.csv\n</request>");
    expect(prompt).not.toContain("<script>");
    expect(system).not.toContain("orders.csv");
  });
  it("names the language's own rules", () => {
    expect(buildScriptPrompt({ prompt: "x", language: "powershell" }).system).toContain("ConvertTo-Json");
    expect(buildScriptPrompt({ prompt: "x", language: "python" }).system).toContain("standard library");
  });
  it("sends the script and the change when a change is asked for", () => {
    const { prompt } = buildScriptPrompt({ prompt: "watch x", language: "node", previous: "console.log('[]')", feedback: "only today's" });
    expect(prompt).toContain("<script>\nconsole.log('[]')\n</script>");
    expect(prompt).toContain("<change>\nonly today's\n</change>");
    expect(prompt).toContain("whole changed file");
  });
});

describe("reading the AI's answer", () => {
  it("keeps plain source as it is", () => {
    expect(extractCode("const a = 1;\nconsole.log(a);")).toBe("const a = 1;\nconsole.log(a);\n");
    expect(extractCode("\uFEFF\r\n  indented();\r\nmore();\r\n\r\n")).toBe("  indented();\nmore();\n");
  });
  it("takes the code out of a Markdown fence, with or without words around it", () => {
    expect(extractCode("```js\nconsole.log(1);\n```")).toBe("console.log(1);\n");
    expect(extractCode("Here is the script:\n\n```javascript\nconst s = `a`;\nconsole.log(s);\n```\n\nIt prints a.")).toBe("const s = `a`;\nconsole.log(s);\n");
    expect(extractCode("~~~python\nprint('[]')\n~~~")).toBe("print('[]')\n");
    expect(extractCode("````\nx = '```'\n````")).toBe("x = '```'\n");
  });
  it("copes with a fence that never closes, and with nothing", () => {
    expect(extractCode("```js\nconsole.log(1);")).toBe("console.log(1);\n");
    expect(extractCode("  \n ")).toBe("");
  });
  it("keeps valid setting names and gives secrets the connector's two slots", () => {
    expect(
      cleanEnv([
        { name: "API_KEY", secret: true, about: "the key" },
        { name: "BASE_URL", secret: false, about: "where" },
        { name: "bad name", secret: false, about: "" },
        { name: "API_KEY", secret: false, about: "again" },
        { name: "PASS", secret: true, about: "pw" },
        { name: "THIRD", secret: true, about: "too many" },
        null,
      ]),
    ).toEqual([
      { name: "API_KEY", secret: "token", about: "the key" },
      { name: "BASE_URL", about: "where" },
      { name: "PASS", secret: "password", about: "pw" },
      { name: "THIRD", about: "too many (A script can have two secrets; this one doesn't fit.)" },
    ]);
    expect(cleanEnv("nope")).toEqual([]);
  });
});

describe("starting an editor", () => {
  const files = new Set<string>();
  const win: Sys = { platform: "win32", env: { Path: "C:\\Windows;C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps;C:\\VS Code\\bin;C:\\tools", PATHEXT: ".COM;.EXE;.BAT;.CMD", SystemRoot: "C:\\Windows", ComSpec: "C:\\Windows\\System32\\cmd.exe" }, exists: (f) => files.has(f.toLowerCase()) };
  const add = (...fs: string[]) => fs.forEach((f) => files.add(f.toLowerCase()));
  afterEach(() => files.clear());

  it("finds a program on PATH with Windows' extensions, skipping Store aliases", () => {
    add("C:\\VS Code\\bin\\code.cmd", "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe", "C:\\tools\\ed.exe");
    expect(findProgram("code", win)).toBe("C:\\VS Code\\bin\\code.cmd");
    expect(findProgram("python", win)).toBeNull();
    expect(findProgram("ed", win)).toBe("C:\\tools\\ed.exe");
    expect(findProgram("C:\\tools\\ed.exe", win)).toBe("C:\\tools\\ed.exe");
    expect(findProgram("..\\ed.exe", win)).toBeNull();
    expect(findProgram("nope", win)).toBeNull();
  });
  it("starts VS Code's own program instead of its command file", () => {
    add("C:\\VS Code\\bin\\code.cmd", "C:\\VS Code\\Code.exe");
    expect(editorLaunch("C:\\VS Code\\bin\\code.cmd", "C:\\home\\scripts\\a.mjs", win)).toEqual({ command: "C:\\VS Code\\Code.exe", args: ["C:\\home\\scripts\\a.mjs"] });
  });
  it("runs another command file through cmd.exe with both paths quoted, or not at all", () => {
    expect(editorLaunch("C:\\tools\\ed.cmd", "C:\\home dir\\scripts\\a.mjs", win)).toEqual({ command: "C:\\Windows\\System32\\cmd.exe", args: ["/d", "/s", "/c", '""C:\\tools\\ed.cmd" "C:\\home dir\\scripts\\a.mjs""'], verbatim: true });
    expect(editorLaunch("C:\\tools\\ed.cmd", "C:\\%TEMP%\\a.mjs", win)).toBeNull();
    expect(editorLaunch("C:\\to^ols\\ed.cmd", "C:\\a.mjs", win)).toBeNull();
  });
  it("starts a real program directly with the file as its one argument", () => {
    expect(editorLaunch("C:\\tools\\ed.exe", "C:\\a & b.mjs", win)).toEqual({ command: "C:\\tools\\ed.exe", args: ["C:\\a & b.mjs"] });
    expect(editorLaunch("/usr/bin/code", "/h/a.mjs", { platform: "linux", env: {}, exists: () => true })).toEqual({ command: "/usr/bin/code", args: ["/h/a.mjs"] });
  });
  it("falls back to a plain text editor, never to 'open with the default program'", () => {
    expect(fallbackEditor("C:\\a.mjs", win)).toMatchObject({ command: "C:\\Windows\\System32\\notepad.exe", args: ["C:\\a.mjs"] });
    expect(fallbackEditor("/a.py", { platform: "darwin", env: {}, exists: () => true })).toMatchObject({ command: "/usr/bin/open", args: ["-t", "/a.py"] });
  });
  it("takes one program as the editor setting", () => {
    expect(cleanEditor(' "C:\\Program Files\\Ed\\ed.exe" ')).toBe("C:\\Program Files\\Ed\\ed.exe");
    expect(cleanEditor("")).toBe("");
    expect(cleanEditor(undefined)).toBe("");
    expect(() => cleanEditor('code" & calc "')).toThrow();
    expect(() => cleanEditor("code\ncalc")).toThrow();
    expect(() => cleanEditor(5)).toThrow();
  });
});

describe("script commands", () => {
  it("asks the AI once and returns the script with the call as it was recorded", async () => {
    const { cmd, e } = setup();
    st.answer = { script: "```js\n" + GOOD + "```", explanation: "It prints two items.", env: [{ name: "WHO", secret: false, about: "A name." }, { name: "KEY", secret: true, about: "The key." }] };
    const r = await cmd("script.generate", { prompt: "Two items please" });
    expect(st.asks).toHaveLength(1);
    expect(st.asks[0]!.system).toContain("output contract");
    expect(st.asks[0]!.prompt).toContain("Two items please");
    expect(r).toMatchObject({ language: "node", script: GOOD, explanation: "It prints two items.", changed: false, env: [{ name: "WHO", about: "A name." }, { name: "KEY", secret: "token", about: "The key." }] });
    expect(r.call).toMatchObject({ provider: "ai", providerName: "My AI", model: "sg-model-1", inputTokens: 1200, outputTokens: 300, costUsd: 0.0123, costSource: "vendor" });
    const rows = e.store.db.prepare("SELECT stage, task, ok FROM ai_calls").all();
    expect(rows).toEqual([{ stage: SCRIPT_STAGE, task: "default", ok: 1 }]);
    // Nothing was saved or run.
    expect(fs.existsSync(path.join(e.home, "scripts"))).toBe(false);
  });

  it("refuses without a provider, a description, or with a secret in the words", async () => {
    await expect(setup({ withProvider: false }).cmd("script.generate", { prompt: "x" })).rejects.toThrow(/No AI provider/);
    const { cmd } = setup();
    await expect(cmd("script.generate", { prompt: "  " })).rejects.toThrow(/watch for/);
    await expect(cmd("script.generate", { prompt: "x", language: "bash" })).rejects.toThrow(/language/);
    await expect(cmd("script.generate", { prompt: "use ghp_abcdefghijklmnopqrstuvwxyz0123" })).rejects.toThrow(/secret/);
    expect(st.asks).toHaveLength(0);
  });

  it("saves, reads, and tries the script only when asked", async () => {
    const { cmd, home } = setup();
    await expect(cmd("script.save", { id: "../evil", language: "node", text: GOOD })).rejects.toThrow(/Which script connector/);
    await expect(cmd("script.save", { id: "orders", language: "node", text: 'const k = "ghp_abcdefghijklmnopqrstuvwxyz0123";' })).rejects.toThrow(/key or token/);
    expect(await cmd("script.read", { id: "orders" })).toMatchObject({ exists: false });
    const saved = await cmd("script.save", { id: "orders", language: "node", text: GOOD.trimEnd() });
    const file = path.join(home, "scripts", "orders.mjs");
    expect(saved).toEqual({ path: file, language: "node", command: process.execPath, args: [file], env: {}, programFound: true });
    expect(fs.readFileSync(file, "utf8")).toBe(GOOD);
    await expect(cmd("script.try", { id: "orders" })).rejects.toThrow(/Save the connector first/);

    await cmd("connector.put", { config: { id: "orders", name: "Orders", type: "script", enabled: true, config: { command: saved.command, args: saved.args, env: { ...saved.env, WHO: "Ada" } } } });
    const tried = await cmd("script.try", { id: "orders" });
    expect(tried).toMatchObject({ ok: true, count: 2, items: [{ ref: "a-1", title: "First" }, { ref: "a-2", title: "Ada" }], ran: { command: process.execPath, args: [file] } });

    // The file on disk is what runs: an edit made in an editor shows up, and so does a mistake.
    fs.writeFileSync(file, "console.log('not json');\n");
    expect(await cmd("script.read", { id: "orders" })).toMatchObject({ exists: true, path: file, language: "node", text: "console.log('not json');\n" });
    const bad = await cmd("script.try", { id: "orders" });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/isn't valid/);
  });

  it("asks for a change against the file on disk", async () => {
    const { cmd } = setup();
    await cmd("script.save", { id: "orders", language: "node", text: "// edited by hand\n" + GOOD });
    const r = await cmd("script.generate", { prompt: "Two items", id: "orders", feedback: "Make it three" });
    expect(r.changed).toBe(true);
    expect(st.asks[0]!.prompt).toContain("// edited by hand");
    expect(st.asks[0]!.prompt).toContain("<change>\nMake it three\n</change>");
  });

  it("won't treat another kind of connector as a script", async () => {
    const { cmd, e } = setup();
    e.store.putConfig("connector", { id: "other", name: "Other", type: "folder", config: {}, enabled: true });
    await expect(cmd("script.save", { id: "other", language: "node", text: GOOD })).rejects.toThrow(/not a Script connector/);
    await expect(cmd("script.try", { id: "other" })).rejects.toThrow(/not a Script connector/);
  });

  it("opens the saved file in the chosen editor with an argument list, or a plain editor when it isn't found", async () => {
    const real = (f: string) => fs.existsSync(f);
    const sys: Sys = { platform: "linux", env: { PATH: "/opt/ed/bin" }, exists: (f) => f === "/opt/ed/bin/code" || real(f) };
    const { cmd, home, spawned, fail } = setup({ sys });
    await expect(cmd("script.open", { id: "orders" })).rejects.toThrow(/no saved script/);
    await cmd("script.save", { id: "orders", language: "node", text: GOOD });
    const file = path.join(home, "scripts", "orders.mjs");

    expect(await cmd("script.editor.get")).toMatchObject({ command: "code", isDefault: true, found: "/opt/ed/bin/code" });
    expect(await cmd("script.open", { id: "orders" })).toEqual({ path: file, with: "code", fellBack: false });
    expect(spawned.at(-1)).toMatchObject({ command: "/opt/ed/bin/code", args: [file], options: { shell: false, detached: true } });

    expect(await cmd("script.editor.set", { command: "my-editor" })).toMatchObject({ command: "my-editor", isDefault: false, found: null });
    expect(await cmd("script.open", { id: "orders" })).toMatchObject({ path: file, fellBack: true, why: "my-editor wasn't found on this computer" });
    expect(spawned.at(-1)).toMatchObject({ command: "xdg-open", args: [file], options: { shell: false } });

    await expect(cmd("script.editor.set", { command: 'a" && b' })).rejects.toThrow(/program/);
    expect(await cmd("script.editor.set", { command: "" })).toMatchObject({ command: "code", isDefault: true });
    fail(["/opt/ed/bin/code", "xdg-open"]);
    await expect(cmd("script.open", { id: "orders" })).rejects.toThrow(/Open the file yourself/);
  });

  it("lists the languages, with Node always available", async () => {
    const { cmd } = setup({ sys: { platform: "linux", env: { PATH: "" }, exists: () => false } });
    const langs = await cmd("script.languages");
    expect(langs.map((l: any) => [l.id, l.available])).toEqual([["node", true], ["powershell", false], ["python", false]]);
  });
});
