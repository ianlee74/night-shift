// Electron smoke test (milestone 4): the built app, a temp home, the "Folder to documents" template
// with a fake `claude`. Drops a file and watches it cross the Flow page and land where the outlet's
// steps put it. Run with `npm run e2e` (builds first). Uses its own home, so it runs alongside the
// normal app; nothing outside the temp folders is touched. It asserts the end state; boxes seen busy
// on the way are observed (and screenshotted), not required, since a fast run can skip past them.
// The temp home is kept for its screenshots (path printed at the end).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FAKE = path.join(root, "test", "fixtures", "fake-claude.mjs");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-e2e-home-"));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-e2e-docs-"));
const keep = process.argv.includes("--keep");
const shots = path.join(home, "shots");
fs.mkdirSync(shots);

const env = { ...process.env, NIGHT_SHIFT_HOME: home, FAKE_CLAUDE_LOG: path.join(home, "fake.log"), FAKE_CLAUDE_SESSIONS: path.join(home, "sessions") };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [path.join(root, "out", "main", "index.js")], env, cwd: root });
const logs = [];
app.process().stdout?.on("data", (d) => logs.push(String(d)));
app.process().stderr?.on("data", (d) => logs.push(String(d)));

let ok = false;
const consoleErrors = [];
try {
  const page = await app.firstWindow();
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  await page.waitForLoadState("domcontentloaded");
  const call = (cmd, args = {}) =>
    page.evaluate(
      async ([c, a]) => {
        const r = await window.nightShift.call(c, a);
        if (!r.ok) throw new Error(`${c}: ${r.error.message}`);
        return r.result;
      },
      [cmd, args],
    );
  // Wait for the engine.
  for (let i = 0; ; i++) {
    try {
      await call("app.status");
      break;
    } catch (e) {
      if (i > 50) throw e;
      await page.waitForTimeout(200);
    }
  }

  // Set up: the fake provider, the template, and a scripted triage and builder.
  await call("provider.put", { config: { id: "cc", name: "Claude Code (fake)", type: "claude-code", config: { command: [process.execPath, FAKE] }, isDefault: true } });
  await call("template.apply", { template: "folder-to-documents", id: "docs", values: { dir } });
  const ask = { decision: "ready", kind: "document", title: "Meeting notes", description: "Write a document from the notes.", reason: "notes", question: null };
  const tri = await call("worker.show", { id: "docs-triage" });
  await call("worker.put", { config: { ...tri, automation: true, config: { ...tri.config, instructions: `${tri.config.instructions}\nASK:${JSON.stringify(ask)}` } } });
  const b = await call("worker.show", { id: "docs-builder" });
  const write = { path: "out/notes.md", content: "# Notes\n- the release moves to Friday" };
  await call("worker.put", { config: { ...b, automation: true, config: { ...b.config, instructions: `${b.config.instructions}\nCALL:docs_folder__write:${JSON.stringify(write)}` } } });
  const o = await call("worker.show", { id: "docs-outlet" });
  await call("worker.put", { config: { ...o, automation: true } });
  const c = await call("connector.show", { id: "docs-folder" });
  await call("connector.put", { config: { ...c, config: { ...c.config, settleMs: 0 } } });
  await call("pipeline.automation", { id: "docs", on: true });

  // The Flow page shows the wiring.
  await page.getByRole("button", { name: "Flow", exact: true }).click();
  for (const id of ["flow-connector-docs-folder", "flow-triage-docs-triage", "flow-builder-docs-builder", "flow-outlet-docs-outlet"]) await page.getByTestId(id).waitFor();
  assert.equal(await page.locator("path.wire").count(), 3, "three wires: intake, route, deliver");
  await page.screenshot({ path: path.join(shots, "1-wired.png") });

  // Drop a file and watch the boxes it passes through light up.
  fs.writeFileSync(path.join(dir, "notes.txt"), "Standup notes: the release moves to Friday.");
  const seen = new Set();
  const boxes = { triage: "flow-triage-docs-triage", builder: "flow-builder-docs-builder", outlet: "flow-outlet-docs-outlet" };
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    for (const [k, id] of Object.entries(boxes)) {
      const el = page.getByTestId(id);
      const busy = Number(await el.getAttribute("data-active")) + Number(await el.getAttribute("data-waiting"));
      if (busy > 0 && !seen.has(k)) {
        seen.add(k);
        await page.screenshot({ path: path.join(shots, `2-${k}.png`) });
      }
    }
    if ((await page.getByTestId("flow-outlet-docs-outlet").getAttribute("data-done")) === "1") break;
    await page.waitForTimeout(50);
  }
  assert.equal(await page.getByTestId("flow-outlet-docs-outlet").getAttribute("data-done"), "1", "the outlet box counts one done today");
  assert.equal(await page.getByTestId("total-done").textContent(), "1");
  assert.equal(await page.getByTestId("total-active").textContent(), "0");
  await page.screenshot({ path: path.join(shots, "3-done.png") });

  // The file landed where the template's outlet steps put it.
  assert.match(fs.readFileSync(path.join(dir, "out", "notes.md"), "utf8"), /# Notes/);
  assert.ok(!fs.existsSync(path.join(dir, "notes.txt")), "the original left the inbox");
  assert.match(fs.readFileSync(path.join(dir, "done", "notes.txt"), "utf8"), /Friday/);
  const [w] = await call("work.list", {});
  assert.equal(w.stage, "done");

  // Milestone 8: every page and settings tab renders in both themes without a console error, and
  // Ctrl+K opens the palette.
  const nav = (name) => page.locator("nav.side").getByRole("button", { name, exact: true }).click();
  const pages = ["Overview", "Flow", "Lanes", "Work", "Needs you", "Verify", "Runs", "Usage", "Pipelines", "Settings"];
  const tabs = ["Connectors", "Workers", "Providers", "Models", "Budgets", "Notifications", "Modules", "App"];
  for (const theme of ["Light", "Dark"]) {
    await nav("Settings");
    await page.getByRole("tab", { name: "App" }).click();
    await page.getByLabel(theme, { exact: true }).check();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), theme.toLowerCase());
    for (const p of pages) {
      await nav(p);
      await page.locator("main h1", { hasText: p }).waitFor();
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(shots, `m8-${theme}-${p.replace(/\s+/g, "-")}.png`) });
    }
    await nav("Settings");
    for (const t of tabs) {
      await page.getByRole("tab", { name: t }).click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(shots, `m8-${theme}-settings-${t}.png`) });
    }
  }
  await page.getByLabel("Follow Windows").check();

  // Later additions: a worker's prompt history, a provider's failover list, a pipeline's stage
  // times, and data retention each render and work.
  const shot = async (name, loc) => {
    await loc.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await loc.screenshot({ path: path.join(shots, `later-${name}.png`) });
  };
  await call("provider.put", { config: { id: "cc2", name: "Claude Code (second account)", type: "claude-code", config: { command: [process.execPath, FAKE] }, isDefault: false } });
  await call("provider.put", { config: { ...(await call("provider.show", { id: "cc" })), failover: [{ to: "cc2", tasks: ["understand"], maxDailyUsd: 5 }] } });
  await nav("Settings");
  await page.getByRole("tab", { name: "Workers" }).click();
  await page.locator("button.pick", { hasText: /build/i }).first().click();
  const prompts = page.locator("section.card", { has: page.getByRole("heading", { name: "Prompts" }) });
  await shot("worker-prompts", prompts);
  await prompts.getByRole("button", { name: "History…" }).first().click();
  const dlg = page.getByRole("dialog");
  await dlg.locator("pre.diff").waitFor();
  assert.ok((await dlg.locator(".diff-add, .diff-del").count()) > 0, "the history shows the edited instructions as a diff");
  await dlg.screenshot({ path: path.join(shots, "later-prompt-history.png") });
  await dlg.getByRole("button", { name: "Close" }).click();
  await page.getByRole("tab", { name: "Providers" }).click();
  await page.locator("button.pick", { hasText: "Claude Code (fake)" }).first().click();
  const fo = page.locator("section.card", { has: page.getByRole("heading", { name: "When it hits a limit" }) });
  await fo.waitFor();
  await shot("provider-failover", fo);
  await page.getByRole("tab", { name: "App" }).click();
  const ret = page.locator("section.card", { has: page.getByRole("heading", { name: "Data retention" }) });
  await ret.getByText(/Transcripts use/).waitFor();
  await shot("retention", ret);
  await nav("Pipelines");
  await page.getByTestId("pipeline-list").locator("button.link").first().click();
  await page.getByRole("tab", { name: /Follow up/ }).click();
  await page.getByText(/Expected time/i).first().waitFor();
  await page.screenshot({ path: path.join(shots, "later-stage-times.png"), fullPage: true });
  // The overview shows the pipeline and its done item's absence of trouble.
  await nav("Overview");
  await page.getByTestId("stage-grid").waitFor();
  // A work item opens from the list.
  await nav("Work");
  await page.getByTestId("work-list").getByRole("button", { name: /notes|Meeting/i }).first().click();
  await page.getByText("Timeline").waitFor();
  // Ctrl+K opens the palette; Escape closes it.
  await page.keyboard.press("Control+k");
  await page.getByTestId("palette-list").waitFor();
  await page.getByLabel("Search").fill("pipelines");
  await page.keyboard.press("Enter");
  await page.locator("main h1", { hasText: "Pipelines" }).waitFor();

  // Design a pipeline: the chat's AI (the fake claude, told what to call) writes a draft through
  // its own tool; the dry run passes, and only the Import button makes it, with automation off.
  const exported = parseYaml((await call("pipeline.export", { id: "docs" })).yaml);
  const rename = (id) => `d2-${id}`;
  for (const c of exported.connectors) c.id = rename(c.id);
  for (const w of exported.workers) {
    w.id = rename(w.id);
    for (const g of w.grants ?? []) g.connector = rename(g.connector);
    if (typeof w.config?.instructions === "string") w.config.instructions = w.config.instructions.split(String.fromCharCode(10)).filter((l) => !/^(ASK|CALL):/.test(l)).join(String.fromCharCode(10));
  }
  for (const p of exported.pipelines) {
    p.id = rename(p.id);
    p.name = "Designed docs";
    p.triage = rename(p.triage);
    for (const ik of p.intake) ik.connector = rename(ik.connector);
    for (const r of p.routes) for (const k of ["builder", "outlet", "monitor"]) if (r[k]) r[k] = rename(r[k]);
    for (const n of p.notify ?? []) n.connector = rename(n.connector);
  }
  for (const x of exported.secrets ?? []) x.id = rename(x.id);
  const draftMsg = `CALL:write_draft:${JSON.stringify({ id: "d2-docs", yaml: stringifyYaml(exported) })}`;
  assert.ok(!/HANG|LIMIT/.test(draftMsg), "the scripted message has no other fake-claude triggers");
  await nav("Pipelines");
  await page.getByRole("button", { name: "Design a pipeline…" }).click();
  await page.getByTestId("design-chat").waitFor();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("Message to the designer").fill(draftMsg);
  await page.keyboard.press("Enter");
  let chat = null;
  for (const until = Date.now() + 60_000; Date.now() < until; await page.waitForTimeout(200)) {
    chat = (await call("design.show")).chat;
    if (chat?.messages.some((m) => m.who !== "you") && !chat.replying) break;
  }
  assert.ok(chat?.draft?.ok, `the draft passes its check: ${JSON.stringify({ draft: chat?.draft, messages: chat?.messages.map((m) => ({ ...m, text: m.text.slice(0, 600) })) })}`);
  const draft = page.getByTestId("design-draft");
  await draft.getByText("passes its check").waitFor();
  await page.getByTestId("design-summary").getByText("Designed docs").waitFor();
  assert.equal((await call("pipeline.list")).some((p) => p.id === "d2-docs"), false, "nothing is imported before you click Import");
  await page.screenshot({ path: path.join(shots, "design-draft.png"), fullPage: true });
  await draft.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByTestId("design-imported").waitFor();
  const designed = await call("pipeline.show", { id: "d2-docs" });
  assert.equal(designed.automation, false, "an imported pipeline arrives with automation off");
  for (const w of exported.workers) assert.equal((await call("worker.show", { id: w.id })).automation, false, `${w.id} arrives with automation off`);
  await page.screenshot({ path: path.join(shots, "design-imported.png"), fullPage: true });
  assert.deepEqual(consoleErrors, [], "no console errors on any page");

  console.log(`ok: notes.txt crossed the Flow page (boxes seen busy: ${[...seen].join(", ") || "none, too quick to catch"}) and moved to done/`);
  console.log(`screenshots: ${shots}`);
  ok = true;
} catch (e) {
  console.error(e);
  console.error("--- app output ---\n" + logs.join("").slice(-4000));
  process.exitCode = 1;
} finally {
  await app.close().catch(() => {});
  if (ok && !keep) {
    fs.rmSync(dir, { recursive: true, force: true });
    // Keep the home's screenshots; drop the rest.
  }
}
