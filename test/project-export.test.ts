import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { ProjectConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { ExportRefused, exportProject, matchKey, planImport, rewriteImport, scanSecrets } from "../src/core/project-export.js";
import { readZip, writeZip } from "../src/core/zip.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector, defineProvider } from "../src/sdk/index.js";

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

const mk = (type: string, secrets: string[] = []) =>
  defineConnector({
    kind: "connector",
    type,
    title: type,
    secrets,
    ...(type === "acct" ? { codeHost: { repoHint: "owner/name", repoPattern: "[^/]+/[^/]+", issueNoun: "issue" } } : {}),
    intakeQuery: (z) => z.object({}),
    create: () => ({ tools: () => [{ name: "send", access: "write", description: "send", input: (z) => z.object({ text: z.string() }) }], call: async () => undefined }),
  });
const provider = defineProvider({ kind: "provider", type: "cap", title: "Capture", create: () => ({ ask: async () => ({ value: {} }), run: async () => ({ text: "ok" }) }) });

function setup() {
  const r = new Registry();
  for (const m of [mk("acct", ["token"]), mk("folder"), mk("mcp", ["token"]), provider]) r.register(m);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-pexp-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  const secrets = new MemorySecrets();
  const e = new Engine({ db, home: dir, registry: r, secrets, clock: () => Date.now() });
  // Stop the engine's backup timers first: config changes schedule one for "web", which has backup on.
  cleanup.push(() => (e.backups.close(), db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const s = e.store;
  s.putConfig("provider", { id: "p", name: "P", type: "cap", config: {}, isDefault: true });
  const table = engineCommands({ engine: e, home: dir, modulesDir: path.join(dir, "modules"), reloadModules: async () => {} } as Parameters<typeof engineCommands>[0]);
  const run = async (cmd: string, args: unknown = {}) => {
    const r: any = await dispatch(table, cmd, args, { origin: "ui" });
    return r.ok ? { ...r, value: r.result } : r;
  };
  return { e, s, r, run, secrets, dir };
}

const pipe = (id: string, over: Record<string, unknown> = {}) =>
  PipelineConfig.parse({
    id,
    name: id,
    running: true,
    retries: [],
    project: "web",
    triggers: [{ id: "in", kind: "connector", connector: "acct", intervalSec: 60 }],
    steps: [{ id: "tell", name: "Tell", kind: "action", connector: "acct", tool: "send", input: { text: "{{title}}" } }],
    edges: [{ from: "in", to: "tell" }],
    ...over,
  });

/** A project "web" with an account, a folder connection, a repo-less workspace and two pipelines. */
function seeded() {
  const t = setup();
  const { s } = t;
  s.putConfig("connector", { id: "acct", name: "Account", type: "acct", config: { org: "x" }, enabled: true });
  s.putConfig("connector", { id: "inbox", name: "Inbox", type: "folder", config: { dir: "C:/in", glob: "*.md" }, enabled: true });
  s.putConfig("connector", { id: "side", name: "Side", type: "acct", config: {}, enabled: true });
  s.putConfig(
    "project",
    ProjectConfig.parse({
      id: "web",
      name: "Website",
      description: "d",
      workspace: { repos: [{ connector: "acct", repo: "o/n", path: "C:/code/n" }], folders: [{ path: "C:/docs", write: true }], connectors: ["side"], worktrees: { where: "folder", folder: "C:/wt" }, env: { MODE: "x" } },
      backup: { connector: "acct", repo: "o/b", path: "C:/b" },
    }),
  );
  s.putConfig("pipeline", pipe("one"));
  s.putConfig("pipeline", pipe("two", { triggers: [{ id: "in", kind: "connector", connector: "inbox", intervalSec: 60 }], steps: [{ id: "tell", name: "Tell", kind: "action", connector: "acct", tool: "send", model: "claude/opus", input: { text: "{{title}}" } }] }));
  return t;
}

const exportAll = (t: ReturnType<typeof seeded>, ids?: string[], saved: string[] = []) => {
  const project = t.s.getConfig("project", "web")!;
  const ps = t.s.listConfig("pipeline").filter((p) => p.project === "web" && (!ids || ids.includes(p.id)));
  return exportProject(t.s, t.r, saved, project, ps, Object.fromEntries(ps.map((p) => [p.id, "1.2.3"])), [{ id: "b1", scope: "project", target: "web", period: "day", limitUsd: 5 }, { id: "b2", scope: "app", period: "day", limitUsd: 9 }]);
};

describe("exporting a project", () => {
  it("writes secret names only", () => {
    const t = seeded();
    const x = exportAll(t, undefined, ["connector:acct:token", "project:web:API_KEY", "connector:acct:sk-ant-aaaaaaaaaaaaaaaaaaaaaaaa"]);
    expect(x.secrets).toContainEqual({ scope: "connector", id: "acct", name: "token" });
    expect(x.secrets).toContainEqual({ scope: "project", id: "web", name: "API_KEY" });
  });

  it("refuses a config or env value that looks like a token, listing the paths", () => {
    const t = seeded();
    t.s.putConfig("connector", { id: "mcp-x", name: "X", type: "mcp", config: { transport: "http", url: "http://x", headers: { Authorization: "ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaa" } }, enabled: true });
    t.s.putConfig("pipeline", pipe("three", { triggers: [{ id: "in", kind: "connector", connector: "mcp-x", intervalSec: 60 }] }));
    let err: unknown;
    try {
      exportAll(t);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ExportRefused);
    expect((err as ExportRefused).hits).toEqual(["connectors[1].config.headers.Authorization"].map(() => expect.stringContaining("config.headers.Authorization")));
    t.s.deleteConfig("pipeline", "three");
    t.s.putConfig("project", { ...t.s.getConfig("project", "web")!, workspace: { ...t.s.getConfig("project", "web")!.workspace!, env: { K: "sk-aaaaaaaaaaaaaaaaaaaaaaaa" } } });
    expect(() => exportAll(t)).toThrow(/project\.workspace\.env\.K/);
  });

  it("leaves out machine values and lists them in needs", () => {
    const t = seeded();
    const x = exportAll(t);
    for (const gone of ["C:/code/n", "C:/docs", "C:/wt", "C:/in", "C:/b", "o/b"]) expect(x.yaml).not.toContain(gone);
    expect(x.doc.project.backup).toBeUndefined();
    expect(x.needs.map((n) => n.at).sort()).toEqual(["connector:inbox.config.dir", "project.workspace.folders[0].path", "project.workspace.repos[0].path", "project.workspace.worktrees.folder"]);
    expect(x.needs.find((n) => n.at.endsWith("repos[0].path"))).toMatchObject({ kind: "checkout", repo: "o/n", connector: "acct" });
    expect(x.doc.budgets).toHaveLength(1);
  });

  it("includes connections only the workspace names, and drops what unticked pipelines alone use", () => {
    const t = seeded();
    expect(exportAll(t, ["one"]).connectors.map((c) => c.id).sort()).toEqual(["acct", "side"]);
    expect(exportAll(t).connectors.map((c) => c.id).sort()).toEqual(["acct", "inbox", "side"]);
  });
});

describe("matching", () => {
  it("keys connections by type", () => {
    expect(matchKey("freshdesk", { domain: "Acme.freshdesk.com" })).toBe("acme.freshdesk.com");
    expect(matchKey("azure-devops", { organization: "org" })).toBe("org");
    expect(matchKey("github", { token: "app", appId: "7" })).toBe("app 7");
    expect(matchKey("github", {})).toBe("gh");
    expect(matchKey("webhook", {})).toBeNull();
    expect(matchKey("custom", { a: 1 })).toBeNull();
  });

  it("ranks same-type candidates and offers none across types", () => {
    const doc = {
      nightShift: 3,
      kind: "project",
      project: { id: "p", name: "P" },
      connectors: [{ id: "fd", name: "Support", type: "freshdesk", config: { domain: "a.freshdesk.com" } }],
      pipelines: [],
    };
    const plan = planImport(doc, {
      projectIds: [],
      pipelineTaken: () => false,
      installed: () => true,
      providers: [],
      connectors: [
        { id: "x", name: "Other", type: "freshdesk", config: { domain: "b.freshdesk.com" } },
        { id: "y", name: "Same", type: "freshdesk", config: { domain: "A.freshdesk.com" } },
        { id: "z", name: "Slack", type: "slack", config: {} },
      ],
    });
    expect(plan.connectors[0]!.candidates).toEqual([
      { id: "y", name: "Same", strong: true },
      { id: "x", name: "Other", strong: false },
    ]);
  });
});

describe("rewriting", () => {
  const taken = (over: Record<string, unknown> = {}) => ({ projectIds: [] as string[], pipelineTaken: () => false, connectorIds: [] as string[], providers: ["p"], ...over });

  it("replaces a mapped connection everywhere and renames taken ids", () => {
    const t = seeded();
    const x = exportAll(t);
    const r = rewriteImport(x.doc, { pipelines: ["one", "two"], map: { acct: "mine", side: "mine2" }, models: {} }, taken({ projectIds: ["web"], pipelineTaken: (id: string) => id === "one", connectorIds: ["mine", "mine2", "inbox"] }));
    expect(r.project.id).toBe("web-2");
    expect(r.pipelines.map((p) => p.id)).toEqual(["one-2", "two"]);
    expect(r.pipelines.every((p) => p.project === "web-2" && p.running === false)).toBe(true);
    expect(r.pipelines[0]!.triggers[0].connector).toBe("mine");
    expect(r.pipelines[0]!.steps[0].connector).toBe("mine");
    expect(r.pipelines[1]!.triggers[0].connector).toBe("inbox-2");
    expect(r.project.workspace.repos[0].connector).toBe("mine");
    expect(r.project.workspace.connectors).toEqual(["mine2"]);
    expect(r.newConnectors.map((c) => c.id)).toEqual(["inbox-2"]);
    expect(r.secrets.filter((x) => x.scope === "connector")).toEqual([{ scope: "connector", id: "inbox-2", name: expect.anything() }].slice(0, 0));
    expect(r.budgets[0]).toMatchObject({ target: "web-2" });
    expect(r.versions).toEqual({ "one-2": "1.2.3", two: "1.2.3" });
  });

  it("turns a provider that isn't here into auto, or the chosen one", () => {
    const t = seeded();
    const x = exportAll(t);
    const a = rewriteImport(x.doc, { pipelines: ["two"] }, taken());
    expect(a.pipelines[0]!.steps[0].model).toBe("auto");
    const b = rewriteImport(x.doc, { pipelines: ["two"], models: { "two/tell": "p/fast" } }, taken());
    expect(b.pipelines[0]!.steps[0].model).toBe("p/fast");
    expect(planImport(x.doc, { projectIds: [], pipelineTaken: () => false, connectors: [], installed: () => true, providers: ["p"] }).models).toEqual([{ pipeline: "two", step: "tell", provider: "claude" }]);
  });

  it("puts the values in, and reports the ones left empty", () => {
    const t = seeded();
    const x = exportAll(t);
    const r = rewriteImport(x.doc, { pipelines: ["one", "two"], values: { "project.workspace.repos[0].path": "/c/n", "connector:inbox.config.dir": "/in" } }, taken());
    expect(r.project.workspace.repos[0].path).toBe("/c/n");
    expect(r.newConnectors.find((c) => c.id === "inbox")!.config.dir).toBe("/in");
    expect(r.project.workspace.folders).toEqual([]);
    expect(r.project.workspace.worktrees.where).toBe("data");
    expect(r.missing.map((m) => m.at).sort()).toEqual(["project.workspace.folders[0].path", "project.workspace.worktrees.folder"]);
  });

  it("round-trips with the same ids into an empty store", () => {
    const t = seeded();
    const x = exportAll(t);
    const r = rewriteImport(parseYaml(x.yaml), { pipelines: ["one", "two"] }, taken());
    expect(r.project.id).toBe("web");
    expect(r.project.name).toBe("Website");
    expect(r.pipelines.map((p) => ({ ...p, steps: p.steps.map((s: any) => ({ ...s, model: undefined })) }))).toEqual(
      t.s
        .listConfig("pipeline")
        .map((p) => ({ ...p, running: false, steps: p.steps.map((s) => ({ ...s, model: undefined })) }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
    expect(r.newConnectors.map((c) => c.id).sort()).toEqual(["acct", "inbox", "side"]);
  });
});

describe("scanSecrets", () => {
  it("returns the paths", () => {
    expect(scanSecrets({ a: [{ b: "ghp_aaaaaaaaaaaaaaaaaaaaaaaa" }], c: "fine" })).toEqual(["a[0].b"]);
  });
});

describe("the engine commands", () => {
  it("export, plan and a dry run write nothing; a real import makes it all, stopped", async () => {
    const src = seeded();
    src.e.runs.saveVersion(src.s.getConfig("pipeline", "one")!, "save", { major: 1, minor: 2 });
    const file = (await src.run("project.export", { id: "web" })).value;
    expect(file.yaml).toContain("kind: project");
    const dst = setup();
    dst.s.putConfig("connector", { id: "mine", name: "Mine", type: "acct", config: { org: "x" }, enabled: true });
    const plan = (await dst.run("project.import-plan", { yaml: file.yaml })).value;
    expect(plan.project.freeId).toBe("web");
    expect(plan.connectors.find((c: any) => c.id === "acct").candidates[0].id).toBe("mine");
    const folder = fs.mkdtempSync(path.join(dst.dir, "f-"));
    const args = { yaml: file.yaml, map: { acct: "mine", side: "new" }, values: { "connector:inbox.config.dir": folder } };
    const before = JSON.stringify([dst.s.listConfig("project"), dst.s.listConfig("pipeline"), dst.s.listConfig("connector")]);
    const dryR = await dst.run("project.import", { ...args, dryRun: true });
    expect(dryR.error?.message).toBeUndefined();
    const dry = dryR.value;
    expect(dry.dryRun).toBe(true);
    expect(dry.pipelines.map((p: any) => p.id)).toEqual(["one", "two"]);
    expect(JSON.stringify([dst.s.listConfig("project"), dst.s.listConfig("pipeline"), dst.s.listConfig("connector")])).toBe(before);
    const done = (await dst.run("project.import", args)).value;
    expect(done.connectors.made.sort()).toEqual(["inbox", "side"]);
    expect(dst.s.getConfig("pipeline", "one")!.running).toBe(false);
    expect(dst.s.getConfig("pipeline", "one")!.triggers[0]!.connector).toBe("mine");
    expect(dst.s.getConfig("connector", "mine")!.config).toEqual({ org: "x" });
    expect(dst.e.runs.listVersions("one")[0]!.label).toMatch(/^1\.2\./);
    expect(done.secrets.every((x: any) => x.scope === "project" || x.id !== "mine")).toBe(true);
    expect((await dst.run("secret.set", { scope: "connector", id: "side", name: "token", value: "abc" })).ok).toBe(true);
    // Again: everything gets a free id.
    const again = (await dst.run("project.import", { yaml: file.yaml, values: { "connector:inbox.config.dir": folder } })).value;
    expect(again.project.id).toBe("web-2");
    expect(again.pipelines.map((p: any) => p.id)).toEqual(["one-2", "two-2"]);
  });

  it("leaves the store unchanged when a pipeline is invalid", async () => {
    const src = seeded();
    const doc: any = parseYaml((await src.run("project.export", { id: "web" })).value.yaml);
    doc.pipelines[1].steps[0].tool = undefined;
    doc.pipelines[1].steps[0].kind = "nonsense";
    const dst = setup();
    const r = await dst.run("project.import", { yaml: JSON.stringify(doc) });
    expect(r.ok).toBe(false);
    expect(dst.s.listConfig("project")).toEqual([]);
    expect(dst.s.listConfig("connector")).toEqual([]);
    expect(dst.s.listConfig("pipeline")).toEqual([]);
  });

  it("names a missing module and lets the other pipelines through when unticked", async () => {
    const src = seeded();
    src.s.putConfig("connector", { id: "odd", name: "Odd", type: "acct", config: {}, enabled: true });
    src.s.putConfig("pipeline", pipe("three", { triggers: [{ id: "in", kind: "connector", connector: "odd", intervalSec: 60 }] }));
    const doc: any = parseYaml((await src.run("project.export", { id: "web" })).value.yaml);
    doc.connectors.find((c: any) => c.id === "odd").type = "gone";
    const yaml = JSON.stringify(doc);
    const dst = setup();
    const folder = fs.mkdtempSync(path.join(dst.dir, "f-"));
    const values = { "connector:inbox.config.dir": folder };
    const blocked = await dst.run("project.import", { yaml, values });
    expect(blocked.ok).toBe(false);
    expect(blocked.error.message).toMatch(/needs the module gone.*three/);
    const ok = await dst.run("project.import", { yaml, values, pipelines: ["one", "two"] });
    expect(ok.error?.message).toBeUndefined();
    expect(dst.s.getConfig("connector", "odd")).toBeUndefined();
  });

  it("points a project file given to pipeline.import at project import", async () => {
    const src = seeded();
    const r = await src.run("pipeline.import", { yaml: (await src.run("project.export", { id: "web" })).value.yaml, project: "web" });
    expect(r.ok).toBe(false);
    expect(r.error.message).toMatch(/Import project/);
  });
});

describe("project icons", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

  it("exports the icon into the zip and names it in the YAML", async () => {
    const src = seeded();
    src.s.setProjectIcon("web", "image/png", PNG);
    const file = (await src.run("project.export", { id: "web" })).value;
    expect(file.icon).toBe(true);
    expect(file.fileName).toBe("web.night-shift-project.zip");
    const files = readZip(new Uint8Array(Buffer.from(file.zip, "base64")));
    expect([...files.keys()].sort()).toEqual(["icon.png", "project.yaml"]);
    expect(Array.from(files.get("icon.png")!)).toEqual(Array.from(PNG));
    expect((parseYaml(Buffer.from(files.get("project.yaml")!).toString("utf8")) as any).project.icon).toBe("icon.png");
  });

  it("imports a zip with its icon under the new id; a dry run stores none", async () => {
    const src = seeded();
    src.s.setProjectIcon("web", "image/png", PNG);
    const file = (await src.run("project.export", { id: "web" })).value;
    const dst = setup();
    const plan = (await dst.run("project.import-plan", { zip: file.zip })).value;
    expect(plan.icon).toBe(`data:image/png;base64,${b64(PNG)}`);
    const folder = fs.mkdtempSync(path.join(dst.dir, "f-"));
    const args = { zip: file.zip, values: { "connector:inbox.config.dir": folder } };
    let changed = 0;
    dst.s.onConfig = () => void changed++;
    expect((await dst.run("project.import", { ...args, dryRun: true })).ok).toBe(true);
    expect(dst.s.listProjectIcons()).toEqual([]);
    expect(changed).toBe(0);
    const done = (await dst.run("project.import", args)).value;
    expect(done.project.id).toBe("web");
    expect(dst.s.getProjectIcon("web")?.mime).toBe("image/png");
    const again = (await dst.run("project.import", args)).value;
    expect(again.project.id).toBe("web-2");
    expect(dst.s.getProjectIcon("web-2")).toBeDefined();
  });

  it("reads legacy YAML, with a note when it names an icon", async () => {
    const src = seeded();
    const doc: any = parseYaml((await src.run("project.export", { id: "web" })).value.yaml);
    doc.project.icon = "icon.png";
    const dst = setup();
    const plan = (await dst.run("project.import-plan", { yaml: JSON.stringify(doc) })).value;
    expect(plan.icon).toBeNull();
    expect(plan.notes[0]).toMatch(/only a zip export carries it/);
  });

  it("refuses a zip without project.yaml, and both inputs at once", async () => {
    const dst = setup();
    const z = Buffer.from(writeZip([{ name: "x.txt", data: new Uint8Array([1]) }])).toString("base64");
    expect((await dst.run("project.import-plan", { zip: z })).ok).toBe(false);
    expect((await dst.run("project.import-plan", { zip: z, yaml: "a: 1" })).ok).toBe(false);
  });

  it("drops an icon that isn't an image, with a note", async () => {
    const src = seeded();
    const doc: any = parseYaml((await src.run("project.export", { id: "web" })).value.yaml);
    doc.project.icon = "icon.png";
    const z = Buffer.from(writeZip([{ name: "project.yaml", data: new Uint8Array(Buffer.from(JSON.stringify(doc))) }, { name: "icon.png", data: new Uint8Array(Buffer.from("GIF89a...")) }])).toString("base64");
    const dst = setup();
    const plan = (await dst.run("project.import-plan", { zip: z })).value;
    expect(plan.icon).toBeNull();
    expect(plan.notes).toEqual(["The icon in the file isn't a PNG, JPEG, WebP or SVG image, so it was left out."]);
  });

  /** A project zip whose icon entry holds `icon`. */
  const zipWithIcon = async (name: string, icon: Uint8Array) => {
    const doc: any = parseYaml((await seeded().run("project.export", { id: "web" })).value.yaml);
    doc.project.icon = name;
    return b64(writeZip([{ name: "project.yaml", data: new Uint8Array(Buffer.from(JSON.stringify(doc))) }, { name, data: icon }]));
  };

  it("carries an SVG icon through an export and import unchanged", async () => {
    const svg = '<?xml version="1.0"?>\n<!-- logo é -->\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24z"/></svg>\n';
    const src = seeded();
    const set = await src.run("project.icon-set", { id: "web", data: Buffer.from(svg).toString("base64") });
    expect(set.value).toEqual({ id: "web", mime: "image/svg+xml", bytes: Buffer.byteLength(svg) });
    const { zip } = (await src.run("project.export", { id: "web" })).value;
    const files = readZip(new Uint8Array(Buffer.from(zip, "base64")));
    expect([...files.keys()].sort()).toEqual(["icon.svg", "project.yaml"]);
    expect((parseYaml(Buffer.from(files.get("project.yaml")!).toString("utf8")) as any).project.icon).toBe("icon.svg");
    const dst = setup();
    const folder = fs.mkdtempSync(path.join(dst.dir, "f-"));
    expect((await dst.run("project.import", { zip, values: { "connector:inbox.config.dir": folder } })).ok).toBe(true);
    const got = dst.s.getProjectIcon("web")!;
    expect(got.mime).toBe("image/svg+xml");
    expect(Buffer.from(got.bytes).toString("utf8")).toBe(svg);
  });

  it("imports the project without a malformed SVG icon, saying why", async () => {
    const zip = await zipWithIcon("icon.svg", new Uint8Array(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">\n<g>\n</svg>')));
    const dst = setup();
    const plan = (await dst.run("project.import-plan", { zip })).value;
    expect(plan.icon).toBeNull();
    expect(plan.notes).toEqual(["The icon in the file was left out. The SVG is damaged: it isn't valid XML (line 3). Export it again and try again."]);
    const folder = fs.mkdtempSync(path.join(dst.dir, "f-"));
    expect((await dst.run("project.import", { zip, values: { "connector:inbox.config.dir": folder } })).ok).toBe(true);
    expect(dst.s.getConfig("project", "web")).toBeDefined();
    expect(dst.s.listProjectIcons()).toEqual([]);
  });

  it("drops an icon over 256 KB, with a note", async () => {
    const big = new Uint8Array(256 * 1024 + 1);
    big.set(PNG);
    const plan = (await setup().run("project.import-plan", { zip: await zipWithIcon("icon.png", big) })).value;
    expect(plan.icon).toBeNull();
    expect(plan.notes).toEqual(["The icon in the file is too big (the most is 256 KB), so it was left out."]);
  });

  it("sets and clears an icon, telling the views", async () => {
    const t = seeded();
    let changed = 0;
    t.s.onConfig = () => void changed++;
    expect((await t.run("project.icon-set", { id: "web", data: `data:image/png;base64,${b64(PNG)}` })).ok).toBe(true);
    expect(changed).toBe(1);
    expect((await t.run("project.icons", {})).value.web).toMatch(/^data:image\/png;base64,/);
    expect((await t.run("project.icon-set", { id: "web", data: b64(new Uint8Array(Buffer.from("GIF89a..."))) })).ok).toBe(false);
    expect((await t.run("project.icon-clear", { id: "web" })).value.removed).toBe(true);
    expect(changed).toBe(2);
  });

  it("an icon's base64 never trips the secret scan", () => {
    const t = seeded();
    const icon = { mime: "image/png", bytes: new Uint8Array(Buffer.from("AKIAIOSFODNN7EXAMPLEAKIAIOSFODNN7EXAMPLE")) };
    const x = exportProject(t.s, t.e.registry, [], t.s.getConfig("project", "web")!, [], {}, [], undefined, icon);
    expect(x.doc.project.icon).toBe("icon.png");
    expect(x.files[0]!.name).toBe("icon.png");
  });
});
