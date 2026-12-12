import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { SAMPLES } from "../../src/core/samples.js";
import { guidePages, readGuide } from "./guide.js";
import { homePage, type Media } from "./home.js";
import { esc, layout, SITE_URL, type Page } from "./html.js";
import { latestRelease, type Release } from "./release.js";
import { samplePages } from "./samples.js";

/** Builds the website into `out` (default site/dist). Run with `npm run site`. */

const root = path.join(import.meta.dirname, "..", "..");

/** The caption text of a WebVTT file, without timings, for the transcript under the video. */
export function transcript(vtt: string): string {
  return vtt
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => l.trim() && !/^WEBVTT/.test(l) && !/-->/.test(l) && !/^\d+$/.test(l.trim()))
    .join(" ");
}

function mediaOf(dir: string): Media {
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  const vtt = has("demo.vtt") ? transcript(fs.readFileSync(path.join(dir, "demo.vtt"), "utf8")) : "";
  const videoFile = has("demo.webm") ? "demo.webm" : has("demo.mp4") ? "demo.mp4" : null;
  const videoVersion = videoFile ? crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, videoFile))).digest("hex").slice(0, 12) : "";
  return { video: !!videoFile, mp4: has("demo.mp4"), webm: has("demo.webm"), videoVersion, captions: vtt, poster: has("demo-poster.png"), controlShot: has("shots/needs-you.png") };
}

const write = (out: string, file: string, text: string | Buffer) => {
  const p = path.join(out, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
};

export async function buildSite(opts: { out?: string; release?: Release } = {}): Promise<{ pages: Page[]; out: string }> {
  const out = opts.out ?? path.join(root, "site", "dist");
  const release = opts.release ?? (await latestRelease());
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const mediaDir = path.join(root, "site", "media");
  const media = mediaOf(mediaDir);
  const guide = guidePages(readGuide(root));
  const samples = samplePages(SAMPLES);
  const notFound: Page = {
    file: "404.html",
    hidden: true,
    title: "Page not found | Night Shift",
    description: "This page doesn't exist. Go back to the Night Shift home page.",
    main: `<div class="wrap"><h1>Page not found</h1><p class="lead">There is nothing at this address.</p><p><a href="index.html">Home</a> · <a href="samples/index.html">Samples</a> · <a href="guide/index.html">Guide</a></p></div>`,
  };
  const pages: Page[] = [homePage(release, media), ...samples.pages, ...guide.pages, notFound];
  for (const p of pages) write(out, p.file, layout(p));

  for (const f of samples.files) write(out, f.file, f.text);
  write(out, "guide/search.json", JSON.stringify(guide.search));

  // Assets: the site's own, the favicon from the app's icon, and the media that exists.
  fs.cpSync(path.join(root, "site", "assets"), path.join(out, "assets"), { recursive: true });
  fs.copyFileSync(path.join(root, "build", "icon-small.svg"), path.join(out, "assets", "favicon.svg"));
  if (fs.existsSync(mediaDir)) fs.cpSync(mediaDir, path.join(out, "media"), { recursive: true });

  const listed = pages.filter((p) => !p.hidden);
  write(out, "sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${listed.map((p) => `<url><loc>${esc(SITE_URL + (p.file === "index.html" ? "" : p.file))}</loc></url>`).join("\n")}\n</urlset>\n`);
  write(out, "robots.txt", `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}sitemap.xml\n`);
  write(out, ".nojekyll", "");
  return { pages, out };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  buildSite().then(
    ({ pages, out }) => console.log(`Built ${pages.length} pages into ${out}`),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
