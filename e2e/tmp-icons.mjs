import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-icons-"));
const env = { ...process.env, NIGHT_SHIFT_HOME: home, NIGHT_SHIFT_NO_PRICE_PAGES: "1" };
delete env.ELECTRON_RUN_AS_NODE;
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([len, body, crc]);
};
const w = 600, h = 400;
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(w, 0);
ihdr.writeUInt32BE(h, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), crypto.randomBytes(w * 3)])));
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);

const app = await electron.launch({ executablePath: (await import("electron")).default, args: [path.join(root, "out", "main", "index.js")], env, cwd: root });
const requests = [];
try {
  const page = await app.firstWindow();
  const con = [];
  page.on("console", (m) => con.push(m.text()));
  page.on("request", (r) => !r.url().startsWith("data:") && requests.push(r.url()));
  await page.waitForLoadState("domcontentloaded");
  const call = (c, a = {}) => page.evaluate(async ([c, a]) => window.nightShift.call(c, a), [c, a]);
  for (let i = 0; i < 50 && !(await call("app.status").catch(() => ({}))).ok; i++) await page.waitForTimeout(200);
  await call("project.put", { config: { id: "demo", name: "Demo" } });
  await call("pipeline.put", { config: { project: "demo", id: "p1", name: "Pipe one", triggers: [], steps: [], edges: [] } });
  const nav = (name) => page.locator("nav.side").getByRole("button", { name: new RegExp(`^${name}( |$)`) }).click();
  await page.waitForTimeout(500);
  await nav("Projects");
  await page.getByTestId("project-demo").click();
  await page.getByText("Settings", { exact: true }).last().click();
  const input = page.getByTestId("project-icon-input");
  await input.waitFor({ state: "attached" });
  const stored = async () => (await call("project.icons")).result?.demo;
  const head = (u) => (u ? `${u.slice(0, 26)}… ${u.length} chars` : "none");
  const choose = async (name, buffer) => {
    await call("project.icon-clear", { id: "demo" });
    con.length = 0;
    await input.setInputFiles({ name, mimeType: name.endsWith(".svg") ? "image/svg+xml" : `image/${name.split(".").pop()}`, buffer: Buffer.from(buffer) });
    await page.waitForTimeout(900);
    const err = await page.evaluate(() => [...document.querySelectorAll(".pj-editor [role=alert], .pj-editor .err, .pj-editor .error")].map((e) => e.textContent).join(" | "));
    console.log(`${name}: ${head(await stored())}${err ? ` ERROR: ${err}` : ""}${con.length ? `\n   console: ${con.join("\n   ")}` : ""}`);
  };
  await choose("big.png", png);
  if (process.argv.includes("--after")) {
    const enc = (type) => page.evaluate((t) => { const c = document.createElement("canvas"); c.width = 900; c.height = 300; const x = c.getContext("2d"); x.fillStyle = "red"; x.fillRect(0, 0, 900, 300); return c.toDataURL(t).split(",")[1]; }, type);
    await choose("a.jpeg", Buffer.from(await enc("image/jpeg"), "base64"));
    await choose("a.webp", Buffer.from(await enc("image/webp"), "base64"));
    const NS = 'xmlns="http://www.w3.org/2000/svg"';
    const art = (W, H) => `<rect width="${W}" height="${H}" fill="#2a6"/><circle cx="${W / 2}" cy="${H / 2}" r="${Math.min(W, H) / 2}" fill="#fd0"/>`;
    const svgs = {
      "square.svg": `<svg ${NS} width="200" height="200" viewBox="0 0 200 200">${art(200, 200)}</svg>`,
      "wide.svg": `<svg ${NS} width="300" height="100" viewBox="0 0 300 100">${art(300, 100)}</svg>`,
      "viewbox.svg": `<svg ${NS} viewBox="0 0 200 200">${art(200, 200)}</svg>`,
      "small-vb.svg": `<svg ${NS} width="24" height="24" viewBox="0 0 24 24">${art(24, 24)}</svg>`,
      "small.svg": `<svg ${NS} width="24" height="24">${art(24, 24)}</svg>`,
      "external.svg": `<svg ${NS} viewBox="0 0 200 200">${art(200, 200)}<image href="https://example.invalid/x.png" width="50" height="50"/></svg>`,
      "broken.svg": `<svg ${NS}><g></svg>`,
      "script.svg": `<svg ${NS}><script>1</script></svg>`,
    };
    const shots = path.join(home, "shots");
    fs.mkdirSync(shots);
    for (const [name, text] of Object.entries(svgs)) {
      await choose(name, text);
      if (await stored()) await page.getByTestId("project-icon-tile").screenshot({ path: path.join(shots, `tile-${name}.png`) });
    }
    for (const which of ["wide.svg", "big.png"]) {
      await nav("Projects");
      await page.getByTestId("project-demo").click();
      await page.getByText("Settings", { exact: true }).last().click();
      await choose(which, which === "big.png" ? png : svgs[which]);
      const fits = {};
      const note = async (where) => {
        fits[where] = await page.evaluate(() => [...document.querySelectorAll("img[src^='data:image']")].map((i) => `${i.className || i.parentElement.className}: ${getComputedStyle(i).objectFit} ${i.clientWidth}x${i.clientHeight}`));
        await page.screenshot({ path: path.join(shots, `${which}-${where}.png`) });
      };
      await note("projects");
      await page.getByTestId("project-switch").click();
      await page.waitForTimeout(200);
      await note("switcher");
      await page.keyboard.press("Escape");
      await nav("Pipelines");
      await page.waitForTimeout(500);
      await note("pipelines");
      await page.getByRole("button", { name: "New pipeline" }).first().click();
      await page.waitForTimeout(400);
      await note("new-pipeline");
      await page.keyboard.press("Escape");
      await nav("Home");
      await page.getByTestId("ov-p1").click();
      await page.waitForTimeout(500);
      await note("canvas");
      if (which === "wide.svg") {
        const zip = (await call("project.export", { id: "demo" })).result.zip;
        await nav("Projects");
        await page.getByTestId("project-import-open").click();
        await page.locator("[data-testid=project-import] input[type=file], [data-testid=import-zip]").first().waitFor({ state: "attached" });
        await page.locator("[data-testid=project-import] input[type=file]").first().setInputFiles({ name: "demo.zip", mimeType: "application/zip", buffer: Buffer.from(zip, "base64") });
        await page.waitForTimeout(400);
        await page.getByTestId("import-check-file").click();
        await page.waitForTimeout(600);
        if (!(await page.getByTestId("import-icon").count())) await page.getByRole("button", { name: "Next", exact: true }).click().catch(() => {});
        await page.waitForTimeout(400);
        await note("import");
        await page.keyboard.press("Escape");
      }
      console.log(which, JSON.stringify(fits, null, 1));
    }
    console.log("external requests:", requests.filter((u) => /^https?:/.test(u)));
    console.log("shots:", shots);
  }
} finally {
  await app.close();
}
