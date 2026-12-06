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
  // The side menu has five sections; a section with several views shows them as tabs.
  const nav = (name) => page.locator("nav.side").getByRole("button", { name, exact: true }).click();
  const view = async (section, id) => {
    await nav(section);
    if (id) await page.getByTestId(`view-${id}`).click();
  };
  await view("Pipelines", "flow");
  for (const id of ["flow-triage-docs-triage", "flow-builder-docs-builder", "flow-outlet-docs-outlet"]) await page.getByTestId(id).waitFor();
  assert.ok((await page.locator("path.wire").count()) >= 2, "wires: triage to builder, builder to outlet");
  assert.equal(await page.locator('[data-testid^="flow-connector-"]').count(), 0, "no connector boxes");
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
  const pages = [
    ["Home"],
    ["Work"],
    ["Pipelines", "pipelines"],
    ["Pipelines", "flow"],
    ["Pipelines", "lanes"],
    ["Spend"],
    ["Settings"],
  ];
  const tabs = ["Connectors", "Workers", "Providers", "Models", "Budgets", "Modules", "App"];
  for (const theme of ["Light", "Dark"]) {
    await nav("Settings");
    await page.getByRole("tab", { name: "App" }).click();
    await page.getByLabel(theme, { exact: true }).check();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), theme.toLowerCase());
    for (const [section, id] of pages) {
      await view(section, id);
      await page.locator("main h1", { hasText: section }).waitFor();
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(shots, `m8-${theme}-${section}${id ? `-${id}` : ""}.png`) });
    }
    await nav("Settings");
    for (const t of tabs) {
      await page.getByRole("tab", { name: t }).click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(shots, `m8-${theme}-settings-${t}.png`) });
    }
  }
  await page.getByLabel("Follow Windows").check();
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), "system");
  await page.getByLabel("Dark", { exact: true }).check();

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
  await page.getByRole("tab", { name: "Steps", exact: true }).click();
  await page.getByRole("tab", { name: /Follow up/ }).click();
  await page.getByText(/Expected time/i).first().waitFor();
  await page.screenshot({ path: path.join(shots, "later-stage-times.png"), fullPage: true });
  // The overview shows the pipeline and its done item's absence of trouble.
  await nav("Home");
  await page.getByTestId("stage-grid").waitFor();
  // A work item opens from the list.
  await nav("Work");
  await page.getByTestId("work-list").getByRole("button", { name: /notes|Meeting/i }).first().click();
  await page.getByText("Timeline").waitFor();
  // Ctrl+K opens the palette; Escape closes it.
  await page.keyboard.press("Control+k");
  await page.getByTestId("assistant").waitFor();
  await page.getByTestId("assistant-input").fill("/help");
  await page.keyboard.press("Enter");
  await page.getByTestId("assistant-log").getByText("/pipelines").first().waitFor();
  await page.getByTestId("assistant-input").fill("/pipelines");
  await page.keyboard.press("Enter");
  await page.locator("main h1", { hasText: "Pipelines" }).waitFor();
  await page.screenshot({ path: path.join(shots, "assistant.png") });
  await page.keyboard.press("Control+k");
  await page.getByTestId("assistant").waitFor({ state: "hidden" });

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

  // The redesign: one Start/Stop per pipeline, with the reason work would wait and its fix.
  await nav("Pipelines");
  await page.getByTestId("pipeline-toggle-d2-docs").click();
  await page.getByTestId("held-d2-docs").waitFor();
  assert.equal((await call("pipeline.show", { id: "d2-docs" })).automation, true, "Start turns the pipeline on");
  await page.screenshot({ path: path.join(shots, "r-held.png"), fullPage: true });
  await page.getByTestId("let-all-run-d2-docs").click();
  await page.getByTestId("held-d2-docs").waitFor({ state: "detached" });
  for (const w of exported.workers) assert.equal((await call("worker.show", { id: w.id })).automation, true, `${w.id} now runs on its own`);
  await page.getByTestId("pipeline-toggle-d2-docs").click();
  await page.getByTestId("pipeline-state-d2-docs").getByText("Stopped").waitFor();
  assert.equal((await call("pipeline.show", { id: "d2-docs" })).automation, false, "Stop turns it off");

  // The Flow editor: add a route as a draft, then Apply.
  await page.getByTestId("pipeline-list").locator("button.link", { hasText: "Designed docs" }).click();
  await page.getByTestId("flow-editor").waitFor();
  await page.screenshot({ path: path.join(shots, "r-flow-editor.png"), fullPage: true });
  await page.getByTestId("flow-add-route").click();
  await page.getByTestId("route-kind").fill("memo");
  await page.getByTestId("route-description").fill("A short memo.");
  await page.screenshot({ path: path.join(shots, "r-route-form.png"), fullPage: true });
  await page.getByTestId("route-add").click();
  await page.getByTestId("flow-port-memo").waitFor();
  assert.equal((await call("pipeline.show", { id: "d2-docs" })).routes.some((r) => r.type === "memo"), false, "a draft changes nothing until Apply");
  await page.getByTestId("pipeline-apply").click();
  for (let i = 0; i < 50 && !(await call("pipeline.show", { id: "d2-docs" })).routes.some((r) => r.type === "memo"); i++) await page.waitForTimeout(100);
  assert.ok((await call("pipeline.show", { id: "d2-docs" })).routes.some((r) => r.type === "memo"), "Apply saves the new route");

  // A notice on a step: the builder tells a webhook when it fails.
  await call("connector.put", { config: { id: "hook", name: "Hook", type: "webhook", config: { url: "http://127.0.0.1:9/notice" } } });
  await page.getByTestId("flow-builder-d2-docs-builder").click();
  await page.getByTestId("step-notices").waitFor();
  await page.screenshot({ path: path.join(shots, "r-step-panel.png"), fullPage: true });
  await page.locator('[data-testid^="notice-add-"]').first().click();
  await page.getByTestId("step-notice").waitFor();
  await page.screenshot({ path: path.join(shots, "r-step-notice.png"), fullPage: true });
  await page.getByTestId("pipeline-apply").click();
  let rule;
  for (let i = 0; i < 50 && !rule; i++) {
    rule = (await call("pipeline.show", { id: "d2-docs" })).notify?.find((n) => n.worker === "d2-docs-builder");
    if (!rule) await page.waitForTimeout(100);
  }
  assert.ok(rule && rule.connector === "hook", `the step's notice is saved on the pipeline: ${JSON.stringify(rule)}`);

  // A connector wizard, from the gallery through its test.
  await nav("Settings");
  await page.getByRole("tab", { name: "Connectors" }).click();
  await page.getByTestId("connector-add").click();
  await page.getByTestId("connector-gallery").waitFor();
  await page.screenshot({ path: path.join(shots, "r-gallery.png"), fullPage: true });
  await page.getByTestId("gallery-folder").click();
  await page.getByTestId("wizard").waitFor();
  await page.screenshot({ path: path.join(shots, "r-wizard-1.png"), fullPage: true });
  await page.getByTestId("wizard-field-dir").locator("input").first().fill(dir);
  for (let i = 0; i < 6 && !(await page.getByTestId("wizard-test-result").count()); i++) {
    await page.getByTestId("wizard-next").click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `r-wizard-${i + 2}.png`), fullPage: true });
    if (await page.getByTestId("wizard-test-run").count()) await page.getByTestId("wizard-test-run").click();
  }
  await page.getByTestId("wizard-test-result").waitFor();
  await page.screenshot({ path: path.join(shots, "r-wizard-test.png"), fullPage: true });
  assert.match((await page.getByTestId("wizard-test-result").textContent()) ?? "", /ok|works|passed|can read|found/i);

  // The script wizard's "Write one for me" screen renders (no AI call is made here).
  await page.getByTestId("wizard-close").click();
  await page.getByTestId("connector-add").click();
  await page.getByTestId("gallery-script").click();
  await page.getByTestId("script-write").click();
  await page.getByTestId("script-prompt").waitFor();
  await page.screenshot({ path: path.join(shots, "r-script-writer.png"), fullPage: true });
  await page.getByTestId("wizard-close").click();

  // Work: the ledger with its inspector.
  await nav("Work");
  await page.getByTestId("work-list").getByRole("button", { name: /notes|Meeting/i }).first().click();
  await page.getByTestId("work-inspector").waitFor();
  await page.getByTestId("work-tab-ai").click();
  await page.screenshot({ path: path.join(shots, "r-work-inspector.png") });
  await page.getByTestId("work-tab-raw").click();
  await page.getByTestId("work-raw").waitFor();
  await page.screenshot({ path: path.join(shots, "r-work-raw.png") });
  await nav("Spend");
  await page.getByTestId("spend-tab-calls").click();
  await page.screenshot({ path: path.join(shots, "r-spend-calls.png") });

  // Backends behind the Assistant and the script writer, with the fake provider (it answers with
  // the JSON after ASK: in the prompt).
  const fails = async (fn) => {
    try {
      await fn();
      return null;
    } catch (e) {
      return String(e);
    }
  };
  const ans = await call("assistant.ask", { text: `How is it going? ASK:${JSON.stringify({ answer: "All quiet." })}`, attach: [{ cmd: "engine.summary", args: {} }] });
  console.log("assistant.ask:", JSON.stringify(ans).slice(0, 600));
  assert.match(JSON.stringify(ans), /All quiet\./, "the AI's answer comes back");
  assert.match(JSON.stringify(ans), /fake-model/, "with the model that was really used");
  assert.match((await fails(() => call("assistant.ask", { text: "x", attach: [{ cmd: "app.pause", args: {} }] }))) ?? "", /can't be attached/, "a write command can't be attached");
  const code = 'console.log(JSON.stringify([{ ref: "a1", title: "First" }]));';
  const gen = await call("script.generate", { prompt: `List things. ASK:${JSON.stringify({ script: code, explanation: "Prints one item.", env: [] })}`, language: "node" });
  console.log("script.generate:", JSON.stringify(gen).slice(0, 600));
  assert.match(JSON.stringify(gen), /a1/, "the generated script comes back");
  assert.match(JSON.stringify(gen), /fake-model/, "with the model that was really used");
  assert.ok(await fails(() => call("script.save", { id: "../evil", language: "node", text: "x" })), "a path trick is refused");
  const saved = await call("script.save", { id: "probe", language: "node", text: code });
  await call("connector.put", { config: { id: "probe", name: "Probe", type: "script", config: { command: saved.command, args: saved.args, env: saved.env ?? {} } } });
  const tried = await call("script.try", { id: "probe" });
  assert.equal(tried.ok && tried.items[0].ref, "a1", "the saved script runs and its item is read");

  // The Assistant asks the AI only after a confirming click, and shows what the call cost.
  await page.keyboard.press("Control+k");
  await page.getByTestId("assistant-input").fill(`Anything stuck? ASK:${JSON.stringify({ answer: "Nothing is stuck." })}`);
  await page.keyboard.press("Enter");
  await page.getByTestId("assistant-confirm").waitFor();
  await page.screenshot({ path: path.join(shots, "r-assistant-confirm.png") });
  await page.getByTestId("assistant-confirm").getByRole("button").first().click();
  await page.getByTestId("assistant-log").getByText("Nothing is stuck.").waitFor();
  await page.getByTestId("assistant-expand").click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, "r-assistant-full.png") });
  await page.keyboard.press("Control+k");

  // The owner's complaint: a running pipeline whose worker is Manual holds work. The pipeline says
  // so, names the worker, and "Start these once" moves the item.
  const bw = await call("worker.show", { id: "docs-builder" });
  await call("worker.put", { config: { ...bw, automation: false } });
  fs.writeFileSync(path.join(dir, "memo.txt"), "Memo: lunch is at noon.");
  let heldItem = null;
  for (const until = Date.now() + 60_000; Date.now() < until && !heldItem; await page.waitForTimeout(200)) {
    heldItem = (await call("work.list", {})).find((x) => x.stage === "ready" || x.stage === "waiting") ?? null;
  }
  assert.ok(heldItem, "the new file waits before the Manual builder");
  await nav("Pipelines");
  await page.getByTestId("held-docs").getByText(/1 item is waiting on it/).waitFor();
  await page.screenshot({ path: path.join(shots, "r-held-item.png"), fullPage: true });
  await nav("Work");
  await page.getByTestId(`work-row-${heldItem.id}`).getByRole("button").first().click();
  await page.getByTestId("work-hold").getByText(/Manual/).waitFor();
  await page.screenshot({ path: path.join(shots, "r-work-hold.png") });
  await nav("Pipelines");
  await page.getByTestId("start-once-docs-builder").click();
  for (const until = Date.now() + 60_000; Date.now() < until; await page.waitForTimeout(200)) {
    if ((await call("work.show", { id: heldItem.id })).stage === "done") break;
  }
  assert.equal((await call("work.show", { id: heldItem.id })).stage, "done", "Start these once runs the held item");
  assert.equal((await call("worker.show", { id: "docs-builder" })).automation, false, "the worker stays Manual");
  await page.getByTestId("let-run-docs-builder").click();
  await page.getByTestId("held-docs").waitFor({ state: "detached" });

  // A template arrives stopped, with its workers set to Manual.
  await call("template.apply", { template: "folder-to-documents", id: "t2", values: { dir } });
  assert.equal((await call("pipeline.show", { id: "t2" })).automation, false, "a template's pipeline arrives stopped");
  for (const w of await call("worker.list")) if (w.id.startsWith("t2-")) assert.equal(w.automation, false, `${w.id} arrives Manual`);

  // Every connector type's wizard opens; an existing connector offers setup again and all settings.
  await nav("Settings");
  await page.getByRole("tab", { name: "Connectors" }).click();
  await page.getByTestId("connector-add").click();
  const types = await page.locator('[data-testid^="gallery-"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  console.log("wizard types:", types.join(", "));
  assert.ok(types.length >= 10, "ten connector types in the gallery");
  for (const t of types) {
    if (!(await page.getByTestId("connector-gallery").count())) await page.getByTestId("connector-add").click();
    await page.getByTestId(t).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, `wiz-${t}.png`), fullPage: true });
    const close = page.getByTestId("wizard-close");
    if (await close.count()) await close.click();
    else await page.getByRole("button", { name: /Cancel|Close|Back/ }).first().click();
    await page.waitForTimeout(150);
  }
  await page.getByRole("tab", { name: "Workers" }).click();
  await page.getByRole("tab", { name: "Connectors" }).click();
  await page.getByTestId("connector-docs-folder").click();
  await page.getByTestId("connector-detail").waitFor();
  await page.getByTestId("connector-all-settings").click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(shots, "r-connector-detail.png"), fullPage: true });
  await page.getByTestId("connector-rerun").click();
  await page.getByTestId("wizard").waitFor();
  await page.getByTestId("wizard-close").click();
  for (const theme of ["Light"]) {
    await page.getByRole("tab", { name: "App" }).click();
    await page.getByLabel(theme, { exact: true }).check();
    await nav("Work");
    await page.getByTestId(`work-row-${heldItem.id}`).getByRole("button").first().click();
    await page.screenshot({ path: path.join(shots, "light-work.png") });
    await nav("Pipelines");
    await page.getByTestId("pipeline-list").locator("button.link", { hasText: "Designed docs" }).click();
    await page.getByTestId("flow-builder-d2-docs-builder").click();
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, "light-flow-assistant.png") });
    await page.keyboard.press("Control+k");
    await nav("Settings");
    await page.getByRole("tab", { name: "App" }).click();
    await page.getByLabel("Dark", { exact: true }).check();
  }

  // Projects: make two, put a pipeline in one, and the whole app follows the switcher.
  await nav("Settings");
  await page.getByRole("tab", { name: "Projects" }).click();
  await page.getByTestId("project-name").fill("Website");
  await page.getByTestId("project-add").click();
  await page.getByTestId("project-website").waitFor();
  await call("project.put", { config: { id: "ops", name: "Operations" } });
  await page.getByTestId("project-ops").waitFor();
  await page.screenshot({ path: path.join(shots, "p-projects.png") });
  await nav("Pipelines");
  await page.getByTestId("pipeline-list").locator("button.link", { hasText: "Folder to documents" }).first().click();
  await page.getByTestId("pipeline-project").selectOption({ label: "Website" });
  await page.getByTestId("pipeline-apply").click();
  for (let i = 0; i < 50 && (await call("pipeline.show", { id: "docs" })).project !== "website"; i++) await page.waitForTimeout(100);
  assert.equal((await call("pipeline.show", { id: "docs" })).project, "website", "Apply saves the pipeline's project");
  await page.screenshot({ path: path.join(shots, "p-pipeline-project.png") });
  const switcher = page.getByTestId("project-switch");
  await switcher.selectOption({ label: "Website" });
  await nav("Pipelines");
  await page.getByTestId("pipeline-row-docs").waitFor();
  assert.equal(await page.getByTestId("pipeline-row-d2-docs").count(), 0, "another project's pipeline is not listed");
  await page.screenshot({ path: path.join(shots, "p-pipelines-scoped.png"), fullPage: true });
  await nav("Home");
  await page.getByTestId("project-scope").first().waitFor();
  await page.getByTestId("pl-docs").waitFor();
  assert.equal(await page.getByTestId("pl-d2-docs").count(), 0, "Home shows the project's pipelines only");
  await page.screenshot({ path: path.join(shots, "p-home-scoped.png") });
  await nav("Work");
  await page.getByTestId(`work-row-${heldItem.id}`).waitFor();
  await page.screenshot({ path: path.join(shots, "p-work-scoped.png") });
  await nav("Spend");
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, "p-spend-scoped.png") });
  await view("Pipelines", "flow");
  await page.getByTestId("flow-triage-docs-triage").waitFor();
  assert.equal(await page.getByTestId("flow-triage-d2-docs-triage").count(), 0, "Live flow shows the project's pipelines only");
  await switcher.selectOption({ label: "Operations" });
  await nav("Home");
  await page.getByTestId("home-empty-project").waitFor();
  await nav("Work");
  assert.equal(await page.locator('[data-testid^="work-row-"]').count(), 0, "an empty project has no work");
  await page.screenshot({ path: path.join(shots, "p-empty-project.png") });
  // Figures added up on the engine follow the project too, and a project budget counts its pipelines.
  const range = { from: Date.now() - 86_400_000, to: Date.now() + 60_000 };
  assert.ok((await call("usage.summary", { ...range, project: "website" })).totals.runs >= 2, "the project's calls are counted");
  assert.equal((await call("usage.summary", { ...range, project: "ops" })).totals.runs, 0, "an empty project has no calls");
  assert.equal((await call("runs.list", { project: "ops" })).calls.length, 0);
  await call("budgets.set", { budgets: [{ id: "web", scope: "project", target: "website", period: "day", limitUsd: 100, includeEquivalent: true }] });
  const bl = await call("budgets.list");
  const webBudget = (bl.budgets ?? bl.states ?? bl).find((x) => (x.budget ?? x).id === "web");
  assert.ok(webBudget && webBudget.spent > 0, `the project budget counts its pipelines' spend: ${JSON.stringify(webBudget)}`);
  await nav("Settings");
  await page.getByRole("tab", { name: "Budgets" }).click();
  await page.getByTestId("budget-web").waitFor();
  await page.screenshot({ path: path.join(shots, "p-budgets.png"), fullPage: true });
  await page.getByRole("tab", { name: "Workers" }).click();
  await page.waitForTimeout(200);
  await page.getByRole("tab", { name: "App" }).click();
  await page.getByTestId("reach-me").waitFor();
  await page.screenshot({ path: path.join(shots, "p-reach-me.png"), fullPage: true });
  // Pause all asks which when a project is chosen: that project only, or everything.
  await switcher.selectOption({ label: "Website" });
  await page.getByTestId("pause").click();
  await page.getByTestId("pause-ask").waitFor();
  await page.screenshot({ path: path.join(shots, "p-pause-ask.png") });
  await page.getByTestId("pause-project").click();
  for (let i = 0; i < 50 && !(await call("app.status")).pausedProjects.includes("website"); i++) await page.waitForTimeout(100);
  let stat = await call("app.status");
  assert.deepEqual([stat.paused, stat.pausedProjects], [false, ["website"]], "only the project is paused");
  await page.getByTestId("pause").getByText("Website paused").waitFor();
  await switcher.selectOption("");
  await page.getByTestId("resume-website").waitFor();
  await page.screenshot({ path: path.join(shots, "p-paused-project.png") });
  await page.getByTestId("resume-website").click();
  for (let i = 0; i < 50 && (await call("app.status")).pausedProjects.length; i++) await page.waitForTimeout(100);
  assert.deepEqual((await call("app.status")).pausedProjects, [], "the project is resumed from the top bar");
  // With all projects shown, Pause all pauses everything at once, as before.
  await page.getByTestId("pause").click();
  for (let i = 0; i < 50 && !(await call("app.status")).paused; i++) await page.waitForTimeout(100);
  assert.equal((await call("app.status")).paused, true);
  assert.equal(await page.getByTestId("pause-ask").count(), 0, "no question when no project is chosen");
  await page.getByTestId("pause").click();
  for (let i = 0; i < 50 && (await call("app.status")).paused; i++) await page.waitForTimeout(100);
  assert.equal((await call("app.status")).paused, false);
  // An Assistant question asked while showing a project is recorded for that project.
  const before = (await call("runs.list", { project: "website" })).calls.length;
  await call("assistant.ask", { text: `How is Website? ASK:${JSON.stringify({ answer: "Fine." })}`, project: "website" });
  await call("assistant.ask", { text: `How is everything? ASK:${JSON.stringify({ answer: "Fine." })}` });
  const mine = (await call("runs.list", { project: "website" })).calls;
  assert.equal(mine.length, before + 1, "one more call for the project, and the generic one is not counted");
  assert.equal(mine[0].stage, "assistant");
  const byProject = (await call("usage.summary", { ...range, to: Date.now() + 60_000, by: "project" })).breakdown.map((b) => b.key);
  assert.ok(byProject.includes("Website") && byProject.includes("No project"), `spend by project: ${byProject}`);
  // A GitHub connector is only the sign-in: the pipeline says which repos it works in.
  await call("connector.put", { config: { id: "gh", name: "GitHub", type: "github", config: {}, enabled: false } });
  const docsNow = await call("pipeline.show", { id: "docs" });
  assert.match((await fails(() => call("pipeline.put", { config: { ...docsNow, uses: { gh: { repos: [{ repo: "nope" }] } } } }))) ?? "", /owner\/name/, "a pipeline's repos are checked");
  await call("pipeline.put", { config: { ...docsNow, uses: { gh: { repos: [{ repo: "octo/site" }] } } } });
  await switcher.selectOption("");
  await nav("Pipelines");
  await page.getByTestId("pipeline-row-docs").locator("button.link").first().click();
  await page.getByTestId("pipeline-uses-gh").waitFor();
  for (let i = 0; i < 50 && !(await page.getByTestId("pipeline-uses-gh").locator("input").evaluateAll((els) => els.some((e) => e.value === "octo/site"))); i++) await page.waitForTimeout(100);
  assert.ok(await page.getByTestId("pipeline-uses-gh").locator("input").evaluateAll((els) => els.some((e) => e.value === "octo/site")), "the pipeline's repo is shown on its page");
  await page.getByTestId("pipeline-uses-gh").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "p-pipeline-repos.png"), fullPage: true });
  // Under "All projects" every pipeline row says which project it is in.
  await nav("Work");
  await page.getByTestId("project-tag").first().waitFor();
  await page.screenshot({ path: path.join(shots, "p-project-tags.png") });
  await call("pipeline.put", { config: docsNow });
  await call("connector.remove", { id: "gh" });
  // Removing a project keeps its pipelines, with no project, and the switcher falls back to all.
  await switcher.selectOption({ label: "Website" });
  await call("project.remove", { id: "website" });
  assert.equal((await call("pipeline.show", { id: "docs" })).project, undefined, "the pipeline stays, with no project");
  assert.equal(((await call("budgets.list")).budgets ?? []).some((x) => (x.budget ?? x).id === "web"), false, "its budget is removed");
  await nav("Pipelines");
  await page.getByTestId("pipeline-row-d2-docs").waitFor();
  assert.equal(await switcher.inputValue(), "", "the switcher shows all projects again");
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
