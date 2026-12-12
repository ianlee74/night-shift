import { SAMPLES } from "../../src/core/samples.js";
import { CONNECTOR_GLYPHS, HOME, type Chat } from "../../site/content/home.js";
import { esc, REPO_URL, SITE_URL, type Page } from "./html.js";
import type { Release } from "./release.js";
import { grouped, sampleCard } from "./samples.js";

/** The Home page, from site/content/home.ts. */

export interface Media {
  /** Which demo files exist in site/media/. */
  video: boolean;
  webm: boolean;
  mp4: boolean;
  videoVersion: string;
  captions: string;
  poster: boolean;
  controlShot: boolean;
}

function dial(): string {
  const ticks = Array.from({ length: 48 }, (_, i) => {
    const a = (i / 48) * Math.PI * 2;
    const r2 = i % 4 ? 143 : 136;
    return `<line x1="${(170 + Math.sin(a) * 150).toFixed(1)}" y1="${(170 - Math.cos(a) * 150).toFixed(1)}" x2="${(170 + Math.sin(a) * r2).toFixed(1)}" y2="${(170 - Math.cos(a) * r2).toFixed(1)}"/>`;
  }).join("");
  const runs = [15, 40, 62, 95, 130, 170, 200, 232, 260, 300, 330, 350]
    .map((d, i) => {
      const a = (d / 180) * Math.PI;
      return `<circle class="${i % 3 === 1 ? "run-ai" : "run"}" cx="${(170 + Math.sin(a) * 122).toFixed(1)}" cy="${(170 - Math.cos(a) * 122).toFixed(1)}" r="${i % 3 === 1 ? 6 : 4}"/>`;
    })
    .join("");
  return `<svg class="dial" viewBox="0 0 340 340" role="img" aria-label="A 24-hour dial with pipeline runs spread around the whole day and night"><defs><mask id="dm"><rect width="1024" height="1024" fill="#fff"/><circle cx="610" cy="400" r="270" fill="#000"/></mask></defs><circle class="dial-face" cx="170" cy="170" r="160"/><g class="dial-ticks">${ticks}</g><g class="spin">${runs}</g><text class="dial-t" x="170" y="38" text-anchor="middle">00:00</text><text class="dial-t" x="170" y="312" text-anchor="middle">12:00</text><g transform="translate(118 118) scale(.1)"><circle cx="460" cy="540" r="320" fill="#F59E0B" mask="url(#dm)"/></g><text class="dial-big" x="170" y="214" text-anchor="middle">24 hours</text><text class="dial-t" x="170" y="232" text-anchor="middle">every check, every schedule</text></svg>`;
}

const tag = (ai: boolean) => `<span class="k ${ai ? "ai" : "free"}">${ai ? "AI" : "No AI"}</span>`;

function chat(c: Chat): string {
  const msgs = c.messages.map((m) => `<div class="${m.role === "you" ? "u" : "a"}"><span class="sr">${m.role === "you" ? "You: " : "Assistant: "}</span>${m.code ? `<code>${esc(m.text)}</code>` : esc(m.text)}</div>`).join("");
  const draft = c.draft
    ? `<div class="draft"><b>${esc(c.draft.name)}</b><ol>${c.draft.steps.map((s) => `<li>${esc(s.name)} ${tag(s.ai)}</li>`).join("")}</ol><span class="ok">✓ Passes its check</span> <span class="act">${esc(c.draft.button)}</span><small>${esc(c.draft.note)}</small></div>`
    : "";
  const find = c.findings ? `<ol>${c.findings.items.map((i) => `<li>${esc(i)}</li>`).join("")}</ol><span class="act">${esc(c.findings.button)}</span><small>${esc(c.findings.note)}</small>` : "";
  return `<div class="chat" role="group" aria-label="Example conversation with the Night Shift Assistant (made up)"><div class="hd">✦ Assistant <small>Ctrl+K</small></div>${c.mode ? `<div class="mode">${esc(c.mode)}</div>` : ""}<div class="msgs">${msgs}${draft}${find}</div></div>`;
}

function assistant(): string {
  const a = HOME.assistant;
  return `<section class="band" aria-labelledby="assistant"><div class="wrap"><div class="eyebrow">${esc(a.eyebrow)}</div><h2 id="assistant">${esc(a.title)}</h2><p class="lead">${esc(a.lead)}</p>
<div class="tabs" role="tablist" data-tabs="ask" aria-label="What to ask the Assistant" hidden>${a.chats.map((c, i) => `<button type="button" role="tab" id="ask-t${i}" aria-controls="ask-p${i}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${esc(c.tab)}</button>`).join("")}</div>
${a.chats.map((c, i) => `<div class="asst" id="ask-p${i}" role="tabpanel" aria-labelledby="ask-t${i}" data-panel="ask"><div><h3>${esc(c.title)}</h3><p class="lead">${esc(c.text)}</p><p class="cmd">${esc(c.start)}</p><ul>${c.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul></div>${chat(c)}</div>`).join("")}
<p class="note">${esc(a.note)}</p></div></section>`;
}

function video(m: Media): string {
  if (!m.video) return "";
  return `<section aria-labelledby="demo"><div class="wrap"><h2 id="demo">${esc(HOME.demo.title)}</h2><figure class="card demo"><video controls preload="metadata" ${m.poster ? 'poster="media/demo-poster.png"' : ""}>${m.webm ? `<source src="media/demo.webm?v=${m.videoVersion}" type="video/webm">` : ""}${m.mp4 ? `<source src="media/demo.mp4?v=${m.videoVersion}" type="video/mp4">` : ""}${m.captions ? '<track kind="captions" src="media/demo.vtt" srclang="en" label="English">' : ""}</video><figcaption>${esc(HOME.demo.caption)}</figcaption>${m.captions ? `<details class="transcript"><summary>Read the transcript</summary><p>${esc(m.captions)}</p></details>` : ""}</figure></div></section>`;
}

export function homePage(release: Release, media: Media): Page {
  const dl = HOME.download;
  const winget = dl.winget ? `<p>Or with winget: <code>${esc(dl.winget)}</code></p>` : "";
  const groups = grouped();
  const labelOf = (key: string, label: string) => (key === "advanced" ? "Advanced" : label);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Night Shift",
    operatingSystem: "Windows",
    applicationCategory: "BusinessApplication",
    description: HOME.description,
    url: SITE_URL,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    ...(release.version ? { softwareVersion: release.version, downloadUrl: release.url } : {}),
  };
  const main = `<div class="wrap hero"><div class="dialbox">${dial()}</div><div><div class="status"><i class="pulse"></i>Runs while Night Shift is open</div><h1>${esc(HOME.pitch)}</h1><p class="sub">${esc(HOME.sub)}</p>
<div class="btns"><a class="btn primary" href="${esc(release.url)}">⤓ ${esc(dl.button)}</a><a class="btn ghost" href="#how">See how it works</a></div><p class="facts">${esc(HOME.facts)}</p></div></div>
${assistant()}
<section aria-labelledby="how"><div class="wrap"><div class="eyebrow">${esc(HOME.how.eyebrow)}</div><h2 id="how">${esc(HOME.how.title)}</h2><ol class="steps">${HOME.how.steps.map((s) => `<li><span class="pill" aria-hidden="true">${esc(s.n)}</span><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p></li>`).join("")}</ol></div></section>
<section aria-labelledby="control"><div class="wrap feed"><div><div class="eyebrow">${esc(HOME.control.eyebrow)}</div><h2 id="control">${esc(HOME.control.title)}</h2><ul class="ticks">${HOME.control.items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul></div>
<div>${media.controlShot ? '<figure class="control-shot"><img src="media/shots/needs-you.png" alt="Night Shift asks where to move an uncertain file" loading="lazy"><figcaption>A sample run with made-up files.</figcaption></figure>' : `<h3>${esc(HOME.log.title)}</h3><p class="note">${esc(HOME.log.lead)}</p><div class="log" role="table" aria-label="Example activity log (made up)">${HOME.log.rows.map((r) => `<div role="row"><time role="cell">${esc(r.time)}</time><span role="cell">${esc(r.what)} <span class="muted">· ${esc(r.kind)}</span></span><span role="cell">${tag(r.ai)}</span></div>`).join("")}</div>`}</div></div></section>
${video(media)}
<section aria-labelledby="cost"><div class="wrap"><div class="eyebrow">${esc(HOME.cost.eyebrow)}</div><h2 id="cost">${esc(HOME.cost.title)}</h2><p class="lead">${esc(HOME.cost.lead)}</p><div class="meter">${HOME.cost.tiles.map((t) => `<div>${tag(t.ai)}<b>${esc(t.name)}</b>${esc(t.text)}</div>`).join("")}</div></div></section>
<section aria-labelledby="teams"><div class="wrap"><h2 id="teams">${esc(HOME.teams.title)}</h2><p class="lead">${esc(HOME.teams.lead)}</p>
<div class="tabs" role="tablist" data-tabs="team" aria-label="Team" hidden>${[{ key: "all", label: "All" }, ...groups.map((g) => ({ key: g.key, label: labelOf(g.key, g.label) }))].map((g, i) => `<button type="button" role="tab" data-team="${g.key}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${esc(g.label)}</button>`).join("")}</div>
<div class="cards" id="team-cards" role="tabpanel" data-panel="team">${SAMPLES.map((s) => sampleCard(s, "")).join("")}</div>
<p><a href="samples/index.html">All samples</a></p>
<h2 id="connectors" class="sub2">${esc(HOME.connectors.title)}</h2><ul class="connrow">${HOME.connectors.items.map((c) => `<li><svg class="glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${CONNECTOR_GLYPHS[c] ?? ""}</svg>${esc(c)}</li>`).join("")}</ul></div></section>
<section aria-labelledby="download"><div class="wrap dl"><div class="card" id="download-card"><div class="eyebrow">Download</div><h2 id="download">${esc(dl.title)}${release.version ? ` ${esc(release.version)}` : ""}</h2>${release.file ? `<p class="file">${esc(release.file)}</p>` : ""}<p><a class="btn primary" href="${esc(release.url)}">⤓ ${esc(dl.button)}</a></p><p class="note">${esc(dl.note)} <a href="${esc(release.notes)}">Release notes</a> · <a href="${REPO_URL}/blob/main/docs/QUICKSTART.md">Quick start</a></p>${winget}</div>
<div class="card honest"><div class="eyebrow">${esc(HOME.honesty.title)}</div><p>${esc(HOME.honesty.what)}</p><p>${esc(HOME.honesty.cost)}</p></div></div></section>`;
  return {
    file: "index.html",
    nav: "home",
    title: HOME.title,
    description: HOME.description,
    head: `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>`,
    main,
  };
}
