// Project icons in the running app, for graph-smoke.mjs: what Choose icon… stores, and how the icon
// is shown everywhere it appears. No unit test covers this path (canvas, CSP, object-fit).
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import zlib from "node:zlib";

/** A PNG of random pixels, which doesn't compress. */
function noisePng(w, h) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2], 8);
  const rows = Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), crypto.randomBytes(w * 3)]));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

const svg = (attrs, w, h, extra = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}><rect width="${w}" height="${h}" fill="#2a6"/><circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) / 2}" fill="#fd0"/>${extra}</svg>`;

/** `project` and `pipeline` are ids that exist, the pipeline in the project. The icon is removed again at the end. */
export async function checkProjectIcons({ page, call, shots, consoleErrors, project, pipeline }) {
  // Everything here is local and quick, so a wrong step fails in seconds.
  page.setDefaultTimeout(10_000);
  const requests = [];
  page.on("request", (r) => requests.push(r.url()));
  const shot = (name) => page.screenshot({ path: path.join(shots, `icon-${name}.png`) });
  const nav = (name) => page.locator("nav.side").getByRole("button", { name: new RegExp(`(^| )${name}( |$)`) }).click();
  const input = page.getByTestId("project-icon-input");
  const openSettings = async () => {
    await nav("Projects");
    await page.getByTestId(`project-${project}`).click();
    await page.getByTestId("projects").getByText("Settings", { exact: true }).first().click();
    await input.waitFor({ state: "attached" });
  };
  const choose = async (name, mimeType, data) => {
    await call("project.icon-clear", { id: project });
    await input.setInputFiles({ name, mimeType, buffer: Buffer.from(data) });
    let error;
    for (const until = Date.now() + 5000; Date.now() < until; await page.waitForTimeout(50)) {
      const url = (await call("project.icons"))[project];
      if (url && (await page.locator(".pj-icon-tile img").getAttribute("src", { timeout: 200 }).catch(() => "")) === url) return { mime: /^data:([^;]+)/.exec(url)[1], bytes: Buffer.from(url.split(",")[1], "base64") };
      error = (await page.locator(".pj-editor [role=alert]").allInnerTexts()).join(" ");
      if (error) break;
    }
    return { error: error || "nothing happened" };
  };
  await openSettings();

  // Anything but an SVG is scaled to a 256×256 PNG, so a file over the 256 KB limit works.
  const encoded = (type) =>
    page.evaluate((t) => {
      const c = Object.assign(document.createElement("canvas"), { width: 900, height: 300 });
      c.getContext("2d").fillRect(0, 0, 900, 300);
      return c.toDataURL(t).split(",")[1];
    }, type);
  const big = noisePng(600, 400);
  assert.ok(big.length > 256 * 1024);
  for (const [name, type, data] of [
    ["big.png", "image/png", big],
    ["a.jpg", "image/jpeg", Buffer.from(await encoded("image/jpeg"), "base64")],
    ["a.webp", "image/webp", Buffer.from(await encoded("image/webp"), "base64")],
  ]) {
    const got = await choose(name, type, data);
    assert.equal(got.mime, "image/png", `${name} is saved as a PNG: ${got.error}; console: ${consoleErrors.join(" | ")}`);
    assert.deepEqual([got.bytes.readUInt32BE(16), got.bytes.readUInt32BE(20)], [256, 256], `${name} is scaled`);
  }

  // An SVG is kept as it is, whatever it says about its size, and nothing it links to is loaded.
  const wide = svg('viewBox="0 0 300 100"', 300, 100);
  const svgs = {
    square: svg('width="200" height="200" viewBox="0 0 200 200"', 200, 200),
    viewbox: svg('viewBox="0 0 200 200"', 200, 200),
    small: svg('width="24" height="24" viewBox="0 0 24 24"', 24, 24),
    "small-no-viewbox": svg('width="24" height="24"', 24, 24),
    external: svg('viewBox="0 0 200 200"', 200, 200, '<image href="https://example.invalid/x.png" width="50" height="50"/>'),
    wide,
  };
  const tile = page.getByTestId("project-icon-tile");
  for (const [name, text] of Object.entries(svgs)) {
    const got = await choose(`${name}.SVG`, "image/svg+xml", text);
    assert.equal(got.mime, "image/svg+xml", `${name}: ${got.error}`);
    assert.equal(got.bytes.toString(), text, `${name} is stored unchanged`);
    await tile.locator("img").waitFor();
    assert.ok(await tile.locator("img").evaluate((i) => i.decode().then(() => i.naturalWidth > 0)), `${name} displays`);
    await tile.screenshot({ path: path.join(shots, `icon-tile-${name}.png`) });
  }
  assert.deepEqual(requests.filter((u) => u.includes("example.invalid")), [], "an SVG's links aren't loaded");
  assert.match((await choose("broken.svg", "image/svg+xml", svg("", 1, 1).replace("</svg>", "<g></svg>"))).error, /The SVG is damaged/);

  // Everywhere the icon shows, an SVG is fitted whole and a PNG is shown as before.
  const fits = async (where, selector, fit) => {
    const img = page.locator(selector).first();
    await img.waitFor();
    assert.equal(await img.evaluate((i) => getComputedStyle(i).objectFit), fit, `${where}: object-fit`);
  };
  for (const [kind, fit, name, type, data] of [
    ["svg", "contain", "wide.svg", "image/svg+xml", wide],
    ["png", "cover", "big.png", "image/png", big],
  ]) {
    await openSettings();
    assert.ok((await choose(name, type, data)).mime);
    await fits("Settings tile", ".pj-icon-tile img", fit);
    await fits("card", ".pj-card img.pj-icon", fit);
    await shot(`${kind}-projects`);
    if (kind === "svg") {
      const { zip } = await call("project.export", { id: project });
      await page.getByTestId("project-import-open").click();
      const wizard = page.getByTestId("project-import");
      await wizard.getByLabel("Project file", { exact: true }).setInputFiles({ name: "p.zip", mimeType: "application/zip", buffer: Buffer.from(zip, "base64") });
      await page.getByTestId("import-zip").waitFor();
      await page.getByTestId("import-check-file").click();
      await page.getByTestId("project-import-found").waitFor();
      await wizard.getByRole("button", { name: "Next", exact: true }).click();
      await fits("Import project", "[data-testid=import-icon] img", fit);
      await shot("svg-import");
      // This wizard doesn't close on Escape.
      await page.getByRole("dialog", { name: "Import a project" }).getByRole("button", { name: "Close", exact: true }).click();
      await wizard.waitFor({ state: "detached" });
    }
    await nav("Pipelines");
    await fits("pipeline list", "main img.proj-avatar-img", fit);
    await shot(`${kind}-pipelines`);
    await page.getByRole("button", { name: "New pipeline" }).first().click();
    await fits("New pipeline", "[data-testid=new-pipeline-wizard] img", fit);
    await shot(`${kind}-new-pipeline`);
    await page.keyboard.press("Escape");
    await page.getByTestId("new-pipeline-wizard").waitFor({ state: "detached" });
    await page.getByTestId(`ov-${pipeline}`).click();
    await fits("canvas", "[data-testid=canvas-project] img", fit);
    await shot(`${kind}-canvas`);
    await page.getByTestId("project-switch").click();
    await fits("project list", "img.proj-opt-icon", fit);
    await page.getByTestId(`project-option-${project}`).click();
    await fits("side menu", ".proj-avatar img", fit);
    await shot(`${kind}-side-menu`);
    await page.getByTestId("project-switch").click();
    await page.getByTestId("project-option-all").click();
  }
  await call("project.icon-clear", { id: project });
  page.setDefaultTimeout(30_000);
}
