// Record a Folder organizer walkthrough with invented files only. Review every frame before commit.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";
import YAML from "yaml";

if (process.platform !== "win32") throw new Error("Record the website demo on Windows.");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const media = path.join(root, "site", "media");
// A public path keeps the account name and real document locations out of the recording.
const publicDir = process.env.PUBLIC;
if (!publicDir || !fs.existsSync(publicDir)) throw new Error("Windows PUBLIC folder is required.");
const scratch = fs.mkdtempSync(path.join(publicDir, "Night Shift Demo "));
const home = path.join(scratch, "app");
const docs = path.join(scratch, "Acme Bikes Inbox");
const voiceParts = path.join(scratch, "voice");
fs.mkdirSync(home);
fs.mkdirSync(docs);
fs.mkdirSync(path.join(media, "shots"), { recursive: true });
execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "scripts", "site", "make-demo-voice.ps1"), voiceParts]);
const segments = [0.5, 5.2, 10, 18, 28, 33, 41, 49, 61, 70];
const wavPart = (file) => {
  const wav = fs.readFileSync(file);
  let fmt, data;
  for (let p = 12; p + 8 <= wav.length;) {
    const len = wav.readUInt32LE(p + 4);
    const key = wav.toString("ascii", p, p + 4);
    if (key === "fmt ") fmt = wav.subarray(p + 8, p + 8 + len);
    if (key === "data") data = wav.subarray(p + 8, p + 8 + len);
    p += 8 + len + (len % 2);
  }
  assert.ok(fmt && data, `${file} is a WAV file`);
  return { fmt, data };
};
const parts = segments.map((_, i) => wavPart(path.join(voiceParts, `${String(i).padStart(2, "0")}.wav`)));
const fmt = parts[0].fmt;
const rate = fmt.readUInt32LE(4);
const align = fmt.readUInt16LE(12);
assert.equal(fmt.readUInt16LE(0), 1, "voice is PCM");
assert.ok(parts.every((p) => p.fmt.readUInt32LE(4) === rate && p.fmt.readUInt16LE(12) === align), "voice formats match");
const audioData = Buffer.alloc(76 * rate * align);
for (let i = 0; i < parts.length; i++) {
  const offset = Math.round(segments[i] * rate) * align;
  assert.ok(offset + parts[i].data.length <= (i + 1 < parts.length ? Math.round(segments[i + 1] * rate) * align : audioData.length), `voice segment ${i} fits`);
  parts[i].data.copy(audioData, offset);
}
const voice = Buffer.alloc(44 + audioData.length);
voice.write("RIFF", 0); voice.writeUInt32LE(36 + audioData.length, 4); voice.write("WAVEfmt ", 8);
voice.writeUInt32LE(16, 16); fmt.subarray(0, 16).copy(voice, 20); voice.write("data", 36); voice.writeUInt32LE(audioData.length, 40); audioData.copy(voice, 44);
fs.writeFileSync(path.join(media, "demo-voice.wav"), voice);
const env = { ...process.env, NIGHT_SHIFT_HOME: home, NIGHT_SHIFT_NO_PRICE_PAGES: "1", NIGHT_SHIFT_DEMO_FOLDER: docs, NIGHT_SHIFT_DEMO_SESSIONS: path.join(scratch, "sessions") };
delete env.ELECTRON_RUN_AS_NODE;
console.error("Launching Electron demo");
const app = await electron.launch({
  executablePath: (await import("electron")).default,
  args: [path.join(root, "out", "main", "index.js")],
  env, cwd: root,
});
console.error("Electron launched");
let success = false;
let stopCapture = async () => {};
try {
  const page = await app.firstWindow();
  console.error("First window found");
  await page.setViewportSize({ width: 1280, height: 720 });
  const call = (cmd, args = {}) => page.evaluate(async ([c, a]) => {
    const r = await window.nightShift.call(c, a);
    if (!r.ok) throw new Error(`${c}: ${r.error.message}`);
    return r.result;
  }, [cmd, args]);
  for (let n = 0; ; n++) {
    try { await call("app.status"); break; }
    catch (e) { if (n === 50) throw e; await page.waitForTimeout(200); }
  }
  await call("provider.put", { config: { id: "demo-ai", name: "Demo AI (local)", type: "claude-code", config: { command: [process.execPath, path.join(root, "scripts", "site", "demo-provider.mjs")], passEnv: ["NIGHT_SHIFT_DEMO_*"] }, isDefault: true } });
  await call("project.put", { config: { id: "acme-bikes", name: "Acme Bikes demo" } });
  // Give the opening the populated Pipelines overview shown in the user's reference.
  // These are invented, stopped pipelines; the new organizer is still made by the Assistant.
  await call("connector.put", { config: { id: "demo-existing-folder", name: "Demo archive", type: "folder", enabled: true, config: { dir: docs, settleMs: 0 } } });
  const seed = YAML.parse(fs.readFileSync(path.join(root, "samples", "folder-organizer.yaml"), "utf8")).pipelines[0];
  for (const [id, name] of [
    ["service-intake", "Service intake"],
    ["inventory-reports", "Inventory reports"],
    ["customer-updates", "Customer updates"],
  ]) {
    const config = structuredClone(seed);
    Object.assign(config, { id, name, project: "acme-bikes", running: false });
    config.triggers[0].connector = "demo-existing-folder";
    for (const step of config.steps) if (step.kind === "action") step.connector = "demo-existing-folder";
    await call("pipeline.put", { config });
  }
  const nav = (name) => page.locator("nav.side").getByRole("button", { name: new RegExp(`^${name}( |$)`) }).click();
  await nav("Pipelines");
  await page.getByTestId("overview-rows").waitFor();
  // Playwright recordVideo stalls page evaluation with this Electron/Windows combination.
  // Capture the app page and narration in Chromium's MediaRecorder.
  await page.evaluate(async (voiceBase64) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const chunks = [];
    const type = MediaRecorder.isTypeSupported("video/webm;codecs=vp8") ? "video/webm;codecs=vp8" : "video/webm";
    const context = new AudioContext();
    const bytes = Uint8Array.from(atob(voiceBase64), (c) => c.charCodeAt(0));
    const audioBuffer = await context.decodeAudioData(bytes.buffer);
    const source = context.createBufferSource();
    source.buffer = audioBuffer;
    const destination = context.createMediaStreamDestination();
    source.connect(destination);
    const stream = new MediaStream([...canvas.captureStream(8).getVideoTracks(), ...destination.stream.getAudioTracks()]);
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 900_000, audioBitsPerSecond: 96_000 });
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.start(1000);
    await context.resume();
    source.start();
    window.__demoCapture = { canvas, chunks, recorder, context, source };
  }, voice.toString("base64"));
  const frame = async () => {
    const jpeg = await page.screenshot({ type: "jpeg", quality: 68 });
    await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/jpeg;base64,${base64}`;
      await image.decode();
      const ctx = window.__demoCapture.canvas.getContext("2d");
      ctx.drawImage(image, 0, 0, 1280, 720);
      const pointer = window.__demoCapture.pointer;
      if (pointer) {
        ctx.save();
        ctx.translate(pointer.x, pointer.y);
        ctx.fillStyle = "rgba(112, 105, 255, .3)";
        ctx.beginPath(); ctx.arc(5, 6, 17, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "white";
        ctx.strokeStyle = "#141426";
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 21); ctx.lineTo(5, 17); ctx.lineTo(9, 26); ctx.lineTo(14, 24); ctx.lineTo(10, 15); ctx.lineTo(17, 15); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    }, jpeg.toString("base64"));
  };
  const shot = (name) => page.screenshot({ path: path.join(media, "shots", `${name}.png`) });
  const started = Date.now();
  let capturing = true;
  const captureLoop = (async () => {
    while (capturing) {
      await frame();
      await page.waitForTimeout(300);
    }
  })();
  stopCapture = async () => { capturing = false; await captureLoop; };
  const until = async (seconds) => {
    while (Date.now() - started < seconds * 1000) {
      await page.waitForTimeout(Math.min(400, Math.max(0, seconds * 1000 - (Date.now() - started))));
    }
  };
  const pointTo = async (locator) => {
    const box = await locator.boundingBox();
    assert.ok(box, "the video pointer target is visible");
    await page.evaluate(({ x, y }) => { window.__demoCapture.pointer = { x, y }; }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  };
  const waitForItem = async (name, stage) => {
    for (let n = 0; n < 120; n++) {
      const row = (await call("work.list")).find((w) => w.title.includes(name));
      if (row?.stage === stage) return row;
      await page.waitForTimeout(250);
    }
    throw new Error(`${name} did not reach ${stage}`);
  };
  await shot("pipelines-overview");
  fs.copyFileSync(path.join(media, "shots", "pipelines-overview.png"), path.join(media, "demo-poster.png"));
  await until(2.5);
  await pointTo(page.getByTestId("pipeline-new-open"));
  await until(4);
  await page.getByTestId("pipeline-new-open").click();
  await until(5);
  await pointTo(page.getByTestId("start-assistant"));
  await until(6);
  await page.getByTestId("start-assistant").click();
  await shot("start-assistant");
  await until(8);
  await page.getByTestId("wizard-next").click();
  await page.getByRole("button", { name: "Open the Assistant" }).click();
  await page.getByTestId("assistant-input").waitFor();
  await until(10);
  await page.getByTestId("assistant-input").fill("Watch my Acme Bikes inbox. Organize new files into Documents, Spreadsheets, or Notes. Move clear matches automatically, ask me when unsure, and never overwrite a file.");
  await shot("assistant-prompt");
  await page.getByTestId("assistant-send").click();
  await page.getByTestId("assistant-draft").waitFor({ timeout: 30_000 });
  await until(18);
  await shot("assistant-draft");
  await page.getByTestId("assistant-input").fill("Add an AI Decide step that uses the file name and details. Route clear matches automatically, and send uncertain files to Ask me.");
  await page.getByTestId("assistant-send").click();
  await page.getByText("I added AI Decide.", { exact: false }).waitFor({ timeout: 30_000 });
  await until(27);
  await shot("assistant-ai-draft");
  await page.getByTestId("assistant-draft-import").click();
  await page.getByTestId("assistant-draft-imported").waitFor({ timeout: 30_000 });
  await page.getByTestId("assistant-close").click();
  await nav("Pipelines");
  await page.getByTestId("ov-folder-organizer").getByRole("button", { name: "Folder organizer" }).click();
  await page.getByTestId("pipeline-canvas").waitFor();
  await page.getByTestId("mode-edit").click();
  await page.getByTestId("node-sort").click();
  await page.getByTestId("step-inspector").waitFor();
  assert.equal(await page.getByTestId("decision-method").inputValue(), "ai");
  await until(30);
  await shot("ai-decide-config");
  await page.getByTestId("step-prompt").scrollIntoViewIfNeeded();
  await until(35);
  await page.getByTestId("step-outputs").scrollIntoViewIfNeeded();
  await until(40);
  await shot("ai-decide-outputs");
  await page.getByTestId("mode-live").click();
  await shot("pipeline");
  await page.getByTestId("start").click();
  await until(44);
  const ordinary = [
    ["Trail 3 service notes.md", "Trail 3: brake check complete. Chain tuned. Tires inspected.\n", "Notes"],
    ["December orders.csv", "order,product,quantity\n101,Trail 3,1\n102,Helmet,2\n", "Spreadsheets"],
    ["Returns policy.txt", "Acme Bikes: unused items may be returned within 30 days with a receipt.\n", "Documents"],
  ];
  await nav("Work");
  await page.getByTestId("work-filter-all").click();
  for (const [name, body] of ordinary) fs.writeFileSync(path.join(docs, name), body);
  await until(49);
  await Promise.all(ordinary.map(([name]) => waitForItem(name, "done")));
  for (const [name, , target] of ordinary) {
    assert.ok(fs.existsSync(path.join(docs, target, name)), `${name} moved automatically`);
  }
  await shot("automatic-files");
  await until(58);
  const unusual = "Vintage catalog.archive";
  fs.writeFileSync(path.join(docs, unusual), "Acme Bikes vintage archive: mixed files, destination unclear.\n");
  const waiting = await waitForItem(unusual, "needs_you");
  await page.getByTestId("work-filter-needs").click();
  await page.getByTestId(`work-row-${waiting.id}`).click();
  await page.getByTestId(`ask-card-${waiting.id}`).waitFor();
  await until(64);
  await shot("needs-you");
  await until(70);
  await page.getByTestId("ask-choice-documents").click();
  await waitForItem(unusual, "done");
  assert.ok(fs.existsSync(path.join(docs, "Documents", unusual)), "the unusual file moved after the choice");
  await page.getByTestId("work-filter-all").click();
  await until(76);
  await shot("result");
  await stopCapture();
  const seconds = (Date.now() - started) / 1000;
  assert.ok(seconds >= 60 && seconds <= 90, `demo length was ${seconds.toFixed(1)}s`);
  const dataUrl = await page.evaluate(() => new Promise((resolve) => {
    const { recorder, chunks } = window.__demoCapture;
    recorder.onstop = () => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(new Blob(chunks, { type: "video/webm" }));
    };
    recorder.stop();
  }));
  fs.writeFileSync(path.join(media, "demo.webm"), Buffer.from(dataUrl.split(",")[1], "base64"));
  assert.ok(fs.statSync(path.join(media, "demo.webm")).size <= 10 * 1024 * 1024, "demo exceeds 10 MB");
  fs.copyFileSync(path.join(media, "demo.webm"), path.join(root, "build", "demo-assistant-overview-review.webm"));
  fs.rmSync(path.join(media, "demo-voice.wav"));
  success = true;
} catch (error) {
  await stopCapture().catch(() => {});
  await app.firstWindow().then((page) => page.screenshot({ path: path.join(media, "shots", "failed.png") })).catch(() => {});
  throw error;
} finally {
  await app.close().catch(() => {});
}
if (success) {
  console.log(`Saved ${path.join(media, "demo.webm")}. Review every frame before committing.`);
  const resolved = path.resolve(scratch);
  assert.ok(resolved.startsWith(path.resolve(publicDir) + path.sep) && path.basename(resolved).startsWith("Night Shift Demo "));
  fs.rmSync(resolved, { recursive: true, force: true });
}
