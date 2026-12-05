// Renders the logo with Electron's own Chromium, so no image library is needed:
//   build/icon.svg       -> build/icon.png (1024) and build/icon-<n>.png for 48px and up
//   build/icon-small.svg -> build/icon-<n>.png for 32px and under (fewer, bolder shapes)
// Run: npx electron scripts/render-icon.cjs, then `python scripts/make-ico.py` for build/icon.ico.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = path.join(__dirname, "..", "build");

async function render(file) {
  const svg = fs.readFileSync(path.join(dir, file), "utf8").replace("<svg ", '<svg width="1024" height="1024" ');
  const tmp = path.join(os.tmpdir(), `ns-icon-${process.pid}-${file}.html`);
  fs.writeFileSync(tmp, `<html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`);
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  await win.loadFile(tmp);
  await new Promise((r) => setTimeout(r, 300));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  win.destroy();
  fs.rmSync(tmp, { force: true });
  return img;
}

app.disableHardwareAcceleration();
// Rendering closes each window; keep going until both are done.
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  try {
    const big = await render("icon.svg");
    const small = await render("icon-small.svg");
    fs.writeFileSync(path.join(dir, "icon.png"), big.resize({ width: 1024, height: 1024 }).toPNG());
    for (const n of [256, 128, 64, 48, 32, 24, 16]) {
      const src = n <= 32 ? small : big;
      fs.writeFileSync(path.join(dir, `icon-${n}.png`), src.resize({ width: n, height: n, quality: "best" }).toPNG());
    }
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  }
  app.quit();
});
