// Renders the GitHub social preview with Electron's own Chromium, like render-icon.cjs:
//   build/social-preview.svg -> build/social-preview.png (1280x640)
//                            -> site/assets/og.png (1200x630)
// Run: npx electron scripts/render-social-preview.cjs, then upload the PNG under
// Settings > General > Social preview.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = path.join(__dirname, "..", "build");
const W = 1280;
const H = 640;

async function render(file, width, height) {
  const svg = fs.readFileSync(path.join(dir, file), "utf8");
  const tmp = path.join(os.tmpdir(), `ns-social-${process.pid}.html`);
  fs.writeFileSync(tmp, `<html><body style="margin:0;background:#0B1026;overflow:hidden"><style>svg{display:block;width:${width}px;height:${height}px}</style>${svg}</body></html>`);
  const win = new BrowserWindow({ width, height, show: false, frame: false, useContentSize: true, webPreferences: { offscreen: true } });
  await win.loadFile(tmp);
  await new Promise((r) => setTimeout(r, 300));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width, height });
  win.destroy();
  fs.rmSync(tmp, { force: true });
  return img;
}

app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  try {
    const img = await render("social-preview.svg", W, H);
    fs.writeFileSync(path.join(dir, "social-preview.png"), img.resize({ width: W, height: H }).toPNG());
    const og = await render("social-preview.svg", 1200, 630);
    fs.writeFileSync(path.join(__dirname, "..", "site", "assets", "og.png"), og.toPNG());
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  }
  app.quit();
});
