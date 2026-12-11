// Records the website's demo video and screenshots from the built app, against a temp home with the
// fake AI and invented files, so no private data can appear. Run by hand on Windows: npm run site:demo
// (it builds first). Output goes to site/media/: demo.webm, demo-poster.png and shots/*.png.
// Then: check every frame shows only made-up data, convert to MP4 if you want one (ffmpeg -i demo.webm demo.mp4),
// write the captions in site/media/demo.vtt, and keep the clip between 60 and 90 seconds.
// NOTE: written without being run (it needs a desktop); adjust the selectors and pauses to the app as it is.
// The story, as in the plan: add the Folder summarizer sample, run a test item, see the Ask me card,
// approve, see the result.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const FAKE = path.join(root, "test", "fixtures", "fake-claude.mjs");
const media = path.join(root, "site", "media");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-demo-home-"));
const docs = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ns-demo-")), "demo-docs");
fs.mkdirSync(path.join(media, "shots"), { recursive: true });
fs.mkdirSync(docs, { recursive: true });
// Invented files only.
fs.writeFileSync(path.join(docs, "acme-bikes-returns-policy.txt"), "Acme Bikes returns policy: unused bikes can be returned within 30 days.\n");
fs.writeFileSync(path.join(docs, "trail-3-service-notes.txt"), "Trail 3 service notes: brakes are checked at every service.\n");

const env = { ...process.env, NIGHT_SHIFT_HOME: home, NIGHT_SHIFT_NO_PRICE_PAGES: "1" };
delete env.ELECTRON_RUN_AS_NODE;
const videoDir = path.join(home, "video");
const app = await electron.launch({
  executablePath: (await import("electron")).default,
  args: [path.join(root, "out", "main", "index.js")],
  env,
  cwd: root,
  recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
});
try {
  const page = await app.firstWindow();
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
  await call("provider.put", { config: { id: "cc", name: "Claude Code", type: "claude-code", config: { command: [process.execPath, FAKE] }, isDefault: true } });
  const shot = (name) => page.screenshot({ path: path.join(media, "shots", `${name}.png`) });
  const pause = (ms) => page.waitForTimeout(ms);

  // Walk the screens the narration covers. Adjust these to the app's labels.
  await pause(3000);
  await shot("home");
  // TODO(owner): add the Folder summarizer sample for `docs` (Pipelines → New pipeline → Start from a sample),
  // start it, drop a test item, open Needs you, press Approve, then show the result. Use page.getByRole(...)
  // clicks with pause() between them so each screen stays up long enough to read (60 to 90 seconds in all).
  console.log(`Folder for the sample: ${docs}`);
  await pause(2000);
  await shot("needs-you");
} finally {
  await app.close();
}
const clip = fs.readdirSync(videoDir).find((f) => f.endsWith(".webm"));
if (clip) fs.copyFileSync(path.join(videoDir, clip), path.join(media, "demo.webm"));
console.log(`Saved to ${media}. Review every frame before committing.`);
