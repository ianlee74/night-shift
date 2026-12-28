// Electron smoke test for graph pipelines: the built app, a temp home (NIGHT_SHIFT_HOME), a fake
// `claude`, and a local folder connection, so nothing reaches the network and no AI is paid for
// (NIGHT_SHIFT_NO_PRICE_PAGES: model lists use the providers' own price copies).
// A pipeline is made on the canvas's terms (pipeline.put), started, and a dropped file runs through
// AI triage into a folder write. Then every page renders without a console error. Screenshots go to
// <home>/shots. Run with `npm run e2e` (builds first); --keep keeps the temp folders.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";
import { checkProjectIcons } from "./project-icons.mjs";
import { checkUsedBy } from "./used-by.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FAKE = path.join(root, "test", "fixtures", "fake-claude.mjs");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-e2e-home-"));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-e2e-docs-"));
const keep = process.argv.includes("--keep");
const only = process.argv.includes("--engine-only");
const shots = path.join(home, "shots");
fs.mkdirSync(shots);

const env = { ...process.env, NIGHT_SHIFT_HOME: home, NIGHT_SHIFT_NO_PRICE_PAGES: "1", FAKE_CLAUDE_LOG: path.join(home, "fake.log"), FAKE_CLAUDE_SESSIONS: path.join(home, "sessions") };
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
  page.setDefaultTimeout(15_000);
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
  for (let i = 0; ; i++) {
    try {
      await call("app.status");
      break;
    } catch (e) {
      if (i > 50) throw e;
      await page.waitForTimeout(200);
    }
  }
  const status = await call("app.status");
  assert.equal(path.resolve(status.home), path.resolve(home), "the app runs in the scratch home");
  assert.deepEqual(await call("provider.list"), [], "a fresh home has no AI provider until you add one");

  // The fake AI has no step descriptions to give.
  await call("describe.set", { auto: false });

  // Set up: the fake claude, a folder connection, and a pipeline: folder → AI triage → write.
  await call("provider.put", { config: { id: "cc", name: "Claude Code (fake)", type: "claude-code", config: { command: [process.execPath, FAKE] }, isDefault: true } });
  await call("connector.put", { config: { id: "docs", name: "Docs folder", type: "folder", config: { dir, settleMs: 0 }, enabled: true } });
  await call("project.put", { config: { id: "demo", name: "Demo" } });
  const pipeline = {
    project: "demo",
    id: "notes",
    name: "Notes to documents",
    triggers: [{ id: "inbox", name: "New notes", kind: "connector", connector: "docs", query: {}, intervalSec: 5, x: 0, y: 80 }],
    steps: [
      { id: "kind", name: "Notes?", kind: "decision", method: "ai", model: "cc", prompt: "A file arrived:\n{{body}}\n\nIs it meeting notes?", outputs: ["notes", "other"], writes: { doc: "text" }, x: 240, y: 80 },
      { id: "write", name: "Write the document", kind: "action", connector: "docs", tool: "write", input: { path: "out/notes.md", content: "{{doc}}" }, customizationNote: "We keep these in out/.", x: 480, y: 0 },
      { id: "ask", name: "What is this?", kind: "ask", question: "{{title}} isn't notes. Keep it?", outputs: ["keep", "drop"], x: 480, y: 160 },
    ],
    edges: [
      { from: "inbox", to: "kind" },
      { from: "kind", output: "notes", to: "write" },
      { from: "kind", output: "other", to: "ask" },
    ],
  };
  const put = await call("pipeline.put", { config: pipeline });
  assert.deepEqual(put.problems.filter((p) => p.level === "error"), [], "the pipeline checks clean");
  if (!only) {
    await checkProjectIcons({ page, call, shots, consoleErrors, project: "demo", pipeline: "notes" });
    console.log("project icons: ok");
    await checkUsedBy({ page, call, shots, dir });
    console.log("used by: ok");
  }
  await call("pipeline.start", { id: "notes" });

  const answer = { output: "notes", reason: "standup notes", doc: "# Notes\n- the release moves to Friday" };
  fs.writeFileSync(path.join(dir, "standup.txt"), `Standup notes: the release moves to Friday.\nASK:${JSON.stringify(answer)}`);
  let w;
  for (const until = Date.now() + 60_000; Date.now() < until; await page.waitForTimeout(250)) {
    [w] = await call("work.list", {});
    if (w && ["done", "failed", "needs_you"].includes(w.stage)) break;
  }
  assert.equal(w?.stage, "done", `the item finishes: ${JSON.stringify(w)}`);
  assert.match(fs.readFileSync(path.join(dir, "out", "notes.md"), "utf8"), /the release moves to Friday/);
  const shown = await call("work.show", { id: w.id });
  assert.deepEqual(
    shown.steps.filter((r) => r.output).map((r) => `${r.step}:${r.output}`),
    ["kind:notes", "write:done"],
    "the item's path is kept",
  );
  const triage = await call("work.step", { id: shown.steps[0].id });
  assert.ok(JSON.stringify(triage).includes("Standup notes"), "the triage step's full log has the prompt sent");
  // The file the action wrote into the watched folder never comes back in as a new item.
  await page.waitForTimeout(7000);
  assert.equal((await call("work.list", {})).length, 1, "the pipeline doesn't take in its own out/notes.md");
  const [row] = await call("pipeline.overview");
  assert.equal(row.id, "notes");
  console.log("engine: ok");
  if (only) {
    ok = true;
  } else {
    // Every page renders without an error.
    // A badge comes before the name ("1 Work").
    const nav = (name) => page.locator("nav.side").getByRole("button", { name: new RegExp(`(^| )${name}( |$)`) }).click();
    for (const section of ["Home", "Work", "Pipelines", "Spend", "Settings"]) {
      await nav(section);
      await page.locator("main h1", { hasText: section }).waitFor();
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(shots, `page-${section}.png`) });
    }

    // New pipeline → Start from a sample, with two connections that fit no connection input (#182
    // blanked the app here). The gallery shows, and Esc closes the wizard.
    const extra = fs.mkdtempSync(path.join(os.tmpdir(), "ns-e2e-extra-"));
    await call("connector.put", { config: { id: "more-docs", name: "More docs", type: "folder", config: { dir: extra, settleMs: 0 }, enabled: true } });
    const errorsBefore = consoleErrors.length;
    await nav("Pipelines");
    await page.locator("main h1", { hasText: "Pipelines" }).waitFor();
    await page.getByRole("button", { name: "New pipeline" }).first().click();
    await page.getByTestId("new-pipeline-wizard").waitFor();
    // Project first (#274): a new one by name when there are none, else the first.
    const pickProject = async () => {
      const projectName = page.getByTestId("new-project-name");
      if (await projectName.count()) await projectName.fill("Sample test");
      else await page.locator("[data-testid=new-project] label").first().click();
      await page.getByRole("button", { name: "Next", exact: true }).click();
    };
    await pickProject();
    await page.getByTestId("start-example").click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByTestId("example-folder-summarizer").waitFor();
    // A group's documentation opens over its page, with the process drawing.
    await page.getByTestId("group-sdlc").click();
    await page.getByTestId("docs-sdlc").click();
    await page.locator(".modal svg.sd").waitFor();
    await page.screenshot({ path: path.join(shots, "sample-docs.png") });
    await page.keyboard.press("Escape");
    await page.locator(".modal svg.sd").waitFor({ state: "detached" });
    await page.getByTestId("new-pipeline-wizard").waitFor();
    await page.getByTestId("example-folder-summarizer").click();
    await page.getByTestId("add-folder-summarizer").click();
    await page.getByTestId("in-cart-folder-summarizer").waitFor();
    await page.getByTestId("group-sdlc").click();
    await page.getByTestId("group-page-sdlc").waitFor();
    await page.screenshot({ path: path.join(shots, "new-pipeline-choose.png") });
    await page.getByTestId("wizard-next").click();
    await page.getByTestId("sample-questions").waitFor();
    // The answer is checked against the project with a dry run (nothing is made).
    await page.getByTestId("sample-q-folder").fill(extra);
    await page.getByTestId("setup-checked").waitFor();
    await page.screenshot({ path: path.join(shots, "new-pipeline-setup.png") });
    assert.equal(await page.getByTestId("page-error").count(), 0, "no error panel in the sample gallery");
    assert.deepEqual(consoleErrors.slice(errorsBefore), [], "no console errors in the sample gallery");
    await page.keyboard.press("Escape");
    await page.getByTestId("new-pipeline-wizard").waitFor({ state: "detached" });
    await call("connector.remove", { id: "more-docs" }).catch(() => {});
    fs.rmSync(extra, { recursive: true, force: true });

    // New pipeline → Describe it to the Assistant → Open the Assistant (no brief, so no AI call): full screen.
    await page.getByRole("button", { name: "New pipeline" }).first().click();
    await page.getByTestId("new-pipeline-wizard").waitFor();
    await pickProject();
    await page.getByTestId("start-assistant").click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("button", { name: "Open the Assistant" }).click();
    await page.getByTestId("new-pipeline-wizard").waitFor({ state: "detached" });
    assert.equal(await page.getByTestId("assistant-expand").getAttribute("aria-pressed"), "true", "the design opens full screen");
    assert.ok(((await page.getByTestId("assistant").getAttribute("class")) ?? "").includes("full"));
    await page.getByTestId("assistant-expand").click();
    assert.equal(await page.getByTestId("assistant-expand").getAttribute("aria-pressed"), "false", "Side panel docks it");

    // The title bar's bug icon, left of the Assistant button: opens the panel with one report started (no AI call).
    assert.equal(await page.getByTestId("report-issue").evaluate((b) => b.nextElementSibling?.getAttribute("data-testid")), "assistant-toggle");
    await page.getByTestId("assistant-close").click();
    await page.getByTestId("assistant").waitFor({ state: "detached" });
    await page.getByTestId("report-issue").click();
    await page.getByTestId("assistant-reporting").waitFor();
    await page.getByTestId("assistant-report").first().waitFor();
    assert.equal(await page.getByTestId("assistant-report").count(), 1, "one report card");
    await page.getByTestId("assistant-close").click();
    await page.getByTestId("assistant").waitFor({ state: "detached" });

    await page.locator("main h1").first().waitFor();
    await page.keyboard.press("Escape");

    // Pipelines: one row per pipeline (Home lists only what's under way).
    await nav("Pipelines");
    await page.getByTestId("ov-notes").waitFor();
    // The canvas: Live shows the graph from x/y with its lines; Edit adds a step and saves it.
    await page.getByTestId("ov-notes").click();
    await page.getByTestId("pipeline-canvas").waitFor();
    for (const id of ["inbox", "kind", "write", "ask"]) await page.getByTestId(`node-${id}`).waitFor();
    // Each box shows its kind's icon from the Add panel, named on hover.
    for (const [id, glyph, kind] of [["inbox", "↯", "Trigger"], ["kind", "◆", "Decide"], ["write", "➤", "Action"], ["ask", "?", "Ask me"]]) {
      const icon = page.getByTestId(`icon-${id}`);
      assert.equal(await icon.innerText(), glyph);
      assert.equal(await icon.getAttribute("title"), kind);
    }
    // A customization note opens from its icon and stays while the pointer is on it; leaving closes it.
    assert.equal(await page.locator(".gc-note").count(), 1, "only the step with a note has the icon");
    const note = page.getByTestId("note-box-write");
    for (const open of ["hover", "click"]) {
      await page.getByTestId("note-write")[open]();
      await note.getByText("We keep these in out/.").hover();
      await page.waitForTimeout(400);
      assert.ok(await note.isVisible(), `${open}: the note stays open under the pointer`);
      await page.mouse.move(5, 5);
      await note.waitFor({ state: "detached" });
    }
    console.log("customization note: ok");
    assert.equal(await page.getByTestId("canvas-state").innerText(), "● Running");
    await page.getByTestId("edge-kind:notes->write").waitFor({ state: "attached" });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, "canvas-live.png") });
    await page.getByTestId("node-kind").click();
    await page.locator(".pc-insp").getByText("Notes?").first().waitFor();
    // Dragging the empty canvas scrolls it, and keeps the selection.
    const gc = page.getByTestId("graph-canvas");
    await gc.evaluate((el) => ((el.style.maxWidth = "300px"), (el.style.maxHeight = "200px"), (el.style.minHeight = "0"), (el.scrollLeft = 200), (el.scrollTop = 100)));
    const panFrom = await gc.evaluate((el) => [el.scrollLeft, el.scrollTop]);
    const gb = await gc.boundingBox();
    const empty = await gc.evaluate((el) => {
      const r = el.getBoundingClientRect();
      for (let y = r.top + 5; y < r.bottom - 20; y += 10)
        for (let x = r.left + 5; x < r.right - 20; x += 10) {
          const t = document.elementFromPoint(x, y);
          if (t === el || t === el.firstElementChild) return { x, y };
        }
      return null;
    });
    assert.ok(empty && gb, "the canvas has an empty spot to grab");
    await page.mouse.move(empty.x, empty.y);
    await page.mouse.down();
    await page.mouse.move(empty.x - 60, empty.y - 40, { steps: 6 });
    await page.mouse.up();
    const panTo = await gc.evaluate((el) => [el.scrollLeft, el.scrollTop]);
    assert.deepEqual(panTo, [panFrom[0] + 60, panFrom[1] + 40], "dragging the canvas pans it");
    await page.locator(".pc-insp").getByText("Notes?").first().waitFor();
    await gc.evaluate((el) => el.removeAttribute("style"));
    console.log("pan: ok");
    await page.getByTestId("mode-edit").click();
    await page.getByTestId("palette").waitFor();
    await page.getByTestId("auto-arrange").waitFor();
    // An AI step's Model class: named for its kind, without Decisions, saved with a model to try first.
    {
      const cls = page.getByTestId("step-model-class");
      await cls.scrollIntoViewIfNeeded();
      await page.getByTestId("step-model-chain").waitFor();
      const names = await cls.locator("option").allInnerTexts();
      assert.equal(names[0], "Automatic (Reading new items)");
      assert.ok(names.includes("Quick answers") && names.includes("Images") && !names.some((n) => n.startsWith("Decisions")), `classes offered: ${names.join(", ")}`);
      assert.ok(names.includes("Advisor (not set up)"));
      await cls.selectOption("quick");
      await page.getByText("Only this model").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shots, "model-class.png") });
      await page.getByTestId("step-model").selectOption("auto");
      await page.getByTestId("save").click();
      for (const until = Date.now() + 5000; Date.now() < until; await page.waitForTimeout(100)) if ((await call("pipeline.show", { id: "notes" })).steps.find((x) => x.id === "kind").modelClass) break;
      assert.equal((await call("pipeline.show", { id: "notes" })).steps.find((x) => x.id === "kind").modelClass, "quick");
      console.log("model class: ok");
    }
    await page.getByTestId("add-wait").click();
    await page.getByTestId("node-wait").waitFor();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(shots, "canvas-edit.png") });
    // A step with no line in is a warning, not an error: Save stores it and it keeps running.
    await page.getByTestId("save").click();
    for (const until = Date.now() + 5000; Date.now() < until; await page.waitForTimeout(100)) if ((await call("pipeline.show", { id: "notes" })).steps.some((x) => x.id === "wait")) break;
    const saved = await call("pipeline.show", { id: "notes" });
    assert.ok(saved.steps.some((x) => x.id === "wait" && x.kind === "wait"), "the added step is saved");
    // "Saved." pushes the canvas down: wait for it before measuring where to drag.
    await page.getByText("Saved.", { exact: true }).waitFor();
    // Drawing a line: drag from kind's "other" port onto the new step.
    const port = await page.getByTestId("port-kind-other").boundingBox();
    const target = await page.getByTestId("node-wait").boundingBox();
    await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + 40, target.y + 15, { steps: 8 });
    await page.mouse.up();
    await page.getByTestId("edge-kind:other->wait").waitFor({ state: "attached" });
    await page.getByTestId("save").click();
    for (const until = Date.now() + 5000; Date.now() < until; await page.waitForTimeout(100)) if ((await call("pipeline.show", { id: "notes" })).edges.some((e) => e.to === "wait")) break;
    assert.ok((await call("pipeline.show", { id: "notes" })).edges.some((e) => e.from === "kind" && e.output === "other" && e.to === "wait"), "the drawn line is saved");
    // Renaming a step moves its lines with it.
    await page.getByTestId("node-wait").click();
    await page.getByTestId("id-input").fill("pause");
    await page.getByTestId("id-input").press("Enter");
    await page.getByTestId("node-pause").waitFor();
    await page.getByTestId("save").click();
    for (const until = Date.now() + 5000; Date.now() < until; await page.waitForTimeout(100)) if ((await call("pipeline.show", { id: "notes" })).steps.some((x) => x.id === "pause")) break;
    const renamed = await call("pipeline.show", { id: "notes" });
    assert.ok(renamed.edges.some((e) => e.from === "kind" && e.output === "other" && e.to === "pause"), "the renamed step keeps its line");
    assert.ok(!renamed.edges.some((e) => e.to === "wait" || e.from === "wait"), "no line points at the old id");

    // A box drags from its body, not just the header; a plain click never moves it.
    {
      const readPause = async () => (await call("pipeline.show", { id: "notes" })).steps.find((x) => x.id === "pause");
      const was = await readPause();
      const edgesBefore = JSON.stringify(renamed.edges);
      const before = await page.getByTestId("node-pause").boundingBox();
      await page.mouse.move(before.x + 30, before.y + 40);
      await page.mouse.down();
      await page.mouse.move(before.x + 110, before.y + 100, { steps: 6 });
      await page.mouse.up();
      const after = await page.getByTestId("node-pause").boundingBox();
      assert.ok(Math.abs(after.x - before.x - 80) <= 10 && Math.abs(after.y - before.y - 60) <= 10, "dragging the box body moves it");
      await page.getByTestId("save").click();
      let now = was;
      for (const until = Date.now() + 5000; Date.now() < until; await page.waitForTimeout(100)) {
        now = await readPause();
        if (now.x !== was.x || now.y !== was.y) break;
      }
      assert.ok(now.x % 10 === 0 && now.y % 10 === 0 && (now.x !== was.x || now.y !== was.y), "the body drag is saved on the grid");
      assert.equal(JSON.stringify((await call("pipeline.show", { id: "notes" })).edges), edgesBefore, "the body drag draws no line");
      const box = await page.getByTestId("node-pause").boundingBox();
      await page.mouse.click(box.x + 30, box.y + 40);
      assert.ok(await page.getByTestId("save").isDisabled(), "a click without dragging doesn't change the draft");
    }

    // A trigger shows Name and Id first, without opening anything.
    await page.getByTestId("node-inbox").click();
    await page.getByTestId("trigger-name").waitFor();
    await page.getByTestId("id-input").waitFor();
    assert.equal(await page.getByTestId("trigger-name").inputValue(), "New notes");

    // A test item from the canvas stops before the action; its Work page lets it go on.
    await page.getByTestId("mode-live").click();
    await page.getByTestId("open-test").click();
    await page.getByTestId("test-title").fill("Test: retro notes");
    await page.getByTestId("test-body").fill(`Retro notes.\nASK:${JSON.stringify({ output: "notes", reason: "notes", doc: "# Retro\n- ship it" })}`);
    await page.getByTestId("run-test").click();
    await page.locator("main h1", { hasText: "Work" }).waitFor();
    let tested;
    for (const until = Date.now() + 30_000; Date.now() < until; await page.waitForTimeout(250)) {
      tested = (await call("work.list", {})).find((x) => x.title.endsWith("Test: retro notes"));
      if (tested && (await call("work.show", { id: tested.id })).branches.some((b) => b.status === "paused")) break;
    }
    assert.ok(tested, "the test item was made");
    const paused = (await call("work.show", { id: tested.id })).branches.find((b) => b.status === "paused");
    assert.equal(paused?.step, "write", "the test item waits before the write");
    await page.getByTestId(`release-${paused.id}`).click();
    for (const until = Date.now() + 15_000; Date.now() < until; await page.waitForTimeout(200)) if ((await call("work.show", { id: tested.id })).stage === "done") break;
    assert.equal((await call("work.show", { id: tested.id })).stage, "done", "released, the test item finishes");
    assert.match(fs.readFileSync(path.join(dir, "out", "notes.md"), "utf8"), /ship it/);
    await page.screenshot({ path: path.join(shots, "work-test-item.png") });

    // A failed step comes to you with Retry / Stop branch.
    await call("pipeline.put", {
      config: {
        project: "demo",
        id: "broken",
        name: "Broken",
        retries: [],
        triggers: [{ id: "in", name: "Docs", kind: "connector", connector: "docs", query: { exclude: ["**"] }, x: 0, y: 0 }],
        steps: [{ id: "bad", name: "Write somewhere it can't", kind: "action", connector: "docs", tool: "write", input: { path: ".night-shift/x.md", content: "x" }, x: 260, y: 0 }],
        edges: [{ from: "in", to: "bad" }],
      },
    });
    const bt = await call("pipeline.test-item", { id: "broken", trigger: "in", title: "Test: broken", body: "" });
    for (const until = Date.now() + 15_000; Date.now() < until; await page.waitForTimeout(200)) if ((await call("work.show", { id: bt.id })).branches.some((b) => b.status === "paused")) break;
    await call("work.release", { pipeline: "broken", step: "bad" });
    let need;
    for (const until = Date.now() + 15_000; Date.now() < until; await page.waitForTimeout(200)) {
      need = (await call("work.show", { id: bt.id })).needs.find((n) => n.status === "open");
      if (need) break;
    }
    assert.equal(need?.worker, "error:bad", "the failed step asks you");
    await nav("Work");
    await page.getByTestId(`work-row-${bt.id}`).click();
    await page.getByTestId(`need-${need.id}`).waitFor();
    await page.screenshot({ path: path.join(shots, "work-error.png") });
    await page.getByTestId(`need-choice-${need.id}-Stop branch`).click();
    for (const until = Date.now() + 10_000; Date.now() < until; await page.waitForTimeout(200)) if ((await call("work.show", { id: bt.id })).stage === "failed") break;
    assert.equal((await call("work.show", { id: bt.id })).stage, "failed", "Stop branch ends it");

    // The item page: the path it took and a step run opened in full.
    await call("pipeline.stop", { id: "notes" });
    await nav("Work");
    // Opened plainly, Work starts on Needs you when something waits on you, and on All otherwise.
    const waiting = (await call("needs.list", {})).length > 0;
    await page.locator(`[data-testid="${waiting ? "work-filter-needs" : "work-filter-all"}"][aria-pressed="true"]`).waitFor();
    await page.getByTestId("work-filter-all").click();
    // All has no count; there is no More button; the count reads "N shown"; the checkbox sits by its label.
    assert.equal((await page.getByTestId("work-filter-all").innerText()).trim(), "All", "the All chip shows no number");
    assert.equal(await page.getByTestId("work-more").count(), 0, "no More button");
    assert.match((await page.getByTestId("work-count").innerText()).trim(), /^\d+ shown$/);
    {
      const box = await page.getByTestId("work-group-ref").boundingBox();
      const label = await page.getByText("Group by ref", { exact: true }).boundingBox();
      assert.ok(box && label && label.x - (box.x + box.width) < 16, "Group by ref checkbox is next to its label");
    }
    await page.getByTestId(`work-row-${w.id}`).click();
    await page.getByTestId("work-path").waitFor();
    await page.getByTestId("work-tab-steps").click();
    // Back-to-back repeats fold into one row; open it when the run we want is inside one.
    const firstRun = page.getByTestId(`step-run-${shown.steps[0].id}`);
    if (!(await firstRun.count())) await page.locator('[data-testid^="step-group-"]').first().click();
    await firstRun.click();
    await page.getByTestId(`step-detail-${shown.steps[0].id}`).waitFor();
    await page.screenshot({ path: path.join(shots, "work-item.png") });

    // Ask me: a file that isn't notes asks; the card answers it.
    await call("pipeline.start", { id: "notes" });
    fs.writeFileSync(path.join(dir, "recipe.txt"), `A pancake recipe.
ASK:${JSON.stringify({ output: "other", reason: "a recipe", doc: "" })}`);
    let asked;
    for (const until = Date.now() + 60_000; Date.now() < until; await page.waitForTimeout(250)) {
      asked = (await call("work.list", {})).find((x) => x.title.includes("recipe"));
      if (asked && ["done", "failed", "needs_you"].includes(asked.stage)) break;
    }
    assert.equal(asked?.stage, "needs_you", `the recipe asks: ${JSON.stringify(asked)}`);
    await nav("Work");
    await page.locator('[data-testid="work-filter-needs"][aria-pressed="true"]').waitFor();
    await page.getByTestId(`work-row-${asked.id}`).click();
    await page.getByTestId(`ask-card-${asked.id}`).waitFor();
    await page.screenshot({ path: path.join(shots, "work-ask.png") });
    await page.getByTestId("ask-choice-drop").click();
    for (const until = Date.now() + 10_000; Date.now() < until; await page.waitForTimeout(200)) if ((await call("work.show", { id: asked.id })).stage !== "needs_you") break;
    const after = await call("work.show", { id: asked.id });
    assert.ok(after.steps.some((r) => r.step === "ask" && r.output === "drop"), "the answer is the output it took");
    // "other" also goes to the Wait drawn above (side by side), so the item waits there for its hour.
    assert.equal(after.stage, "running");
    assert.deepEqual(after.branches.filter((b) => !["done", "cancelled", "failed", "joined"].includes(b.status)).map((b) => b.step), ["pause"], "one branch waits at the drawn step");

    // Settings: you, and log retention.
    await nav("Settings");
    await page.getByRole("tab", { name: "App" }).click();
    await page.getByTestId("owner").waitFor();
    await page.getByTestId("retention").waitFor();
    await page.getByTestId("limits").waitFor();
    await page.getByTestId("machine-cap").fill("2");
    await page.getByTestId("machine-cap-save").click();
    for (const until = Date.now() + 5000; Date.now() < until; await page.waitForTimeout(100)) if ((await call("limits.get", {})).machineCap === 2) break;
    assert.equal((await call("limits.get", {})).machineCap, 2, "steps at once is saved");
    await page.screenshot({ path: path.join(shots, "settings-app.png") });

    assert.deepEqual(consoleErrors, [], "no console errors");
    ok = true;
  }
} catch (err) {
  // What the window showed when it failed, and what the page logged.
  await (await app.firstWindow()).screenshot({ path: path.join(shots, "failed.png") }).catch(() => {});
  if (consoleErrors.length) console.error(`console errors:\n${consoleErrors.join("\n")}`);
  throw err;
} finally {
  await app.close().catch(() => {});
  if (!ok) console.error(logs.join("").slice(-4000));
  console.log(ok ? `graph smoke: ok (screenshots in ${shots})` : `graph smoke: FAILED (home kept at ${home})`);
  if (ok && !keep) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (!ok) process.exitCode = 1;
}
