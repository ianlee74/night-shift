/** Escaping and the page layout shared by every page of the website. */

export const SITE_URL = "https://ianlee74.github.io/night-shift/";
export const REPO_URL = "https://github.com/ianlee74/night-shift";

export const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export interface Page {
  /** Path in the built site, like `guide/install.html`. */
  file: string;
  title: string;
  description: string;
  /** The page body: everything inside <main>. */
  main: string;
  /** Extra markup for <head>, e.g. JSON-LD. */
  head?: string;
  /** Which main-menu entry is current. */
  nav?: "home" | "samples" | "guide";
  /** Not listed in the sitemap. */
  hidden?: boolean;
}

/** The relative path from a page to a root-relative target (`assets/site.css`). */
export const rel = (from: string, to: string): string => {
  const depth = from.split("/").length - 1;
  return "../".repeat(depth) + to;
};

const LOGO = `<svg viewBox="0 0 1024 1024" aria-hidden="true" focusable="false"><defs><linearGradient id="lg-s" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#312E81"/><stop offset="1" stop-color="#0B1026"/></linearGradient><linearGradient id="lg-m" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FDE68A"/><stop offset="1" stop-color="#F59E0B"/></linearGradient><mask id="lg-c"><rect width="1024" height="1024" fill="#fff"/><circle cx="610" cy="400" r="270" fill="#000"/></mask></defs><rect x="32" y="32" width="960" height="960" rx="216" fill="url(#lg-s)"/><circle cx="460" cy="540" r="320" fill="url(#lg-m)" mask="url(#lg-c)"/><path d="M560 300 L720 250 L800 400 L700 520" stroke="#C7D2FE" stroke-width="20" stroke-linecap="round" fill="none" opacity=".9"/><g fill="#fff"><circle cx="560" cy="300" r="34"/><circle cx="720" cy="250" r="30"/><circle cx="800" cy="400" r="34"/><circle cx="700" cy="520" r="44"/></g></svg>`;

export const FOOTER_LINKS: [string, string][] = [
  ["GitHub repo", REPO_URL],
  ["Issues", `${REPO_URL}/issues`],
  ["Discussions", `${REPO_URL}/discussions`],
  ["SECURITY.md", `${REPO_URL}/blob/main/SECURITY.md`],
  ["Code of conduct", `${REPO_URL}/blob/main/CODE_OF_CONDUCT.md`],
  ["THIRD-PARTY-NOTICES", `${REPO_URL}/blob/main/THIRD-PARTY-NOTICES.md`],
];

/** A whole page: head with its meta, skip link, header, main, footer. */
export function layout(p: Page): string {
  const r = (to: string) => rel(p.file, to);
  const url = SITE_URL + (p.file === "index.html" ? "" : p.file);
  const image = SITE_URL + "assets/og.png";
  const cur = (n: string) => (p.nav === n ? ' aria-current="page"' : "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.description)}">
<link rel="canonical" href="${esc(url)}">
<meta name="theme-color" content="#F7F7FB" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0B1026" media="(prefers-color-scheme: dark)">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.description)}">
<meta property="og:image" content="${image}">
<meta property="og:type" content="website">
<meta property="og:url" content="${esc(url)}">
<meta property="og:site_name" content="Night Shift">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(p.title)}">
<meta name="twitter:description" content="${esc(p.description)}">
<meta name="twitter:image" content="${image}">
<link rel="icon" href="${r("assets/favicon.svg")}" type="image/svg+xml">
<script>try{var t=localStorage.getItem("ns-theme");if(t)document.documentElement.dataset.theme=t}catch(e){}</script>
<link rel="stylesheet" href="${r("assets/site.css")}">
${p.head ?? ""}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
<a class="brand" href="${r("index.html")}">${LOGO}<span>Night Shift</span></a>
<nav class="main" id="menu" aria-label="Main">
<a href="${r("index.html")}"${cur("home")}>Home</a>
<a href="${r("samples/index.html")}"${cur("samples")}>Samples</a>
<a href="${r("guide/index.html")}"${cur("guide")}>Guide</a>
<a href="${REPO_URL}">GitHub</a>
</nav>
<button class="menu-btn" type="button" aria-expanded="false" aria-controls="menu">Menu</button>
<button class="theme-btn" type="button" aria-pressed="false" aria-label="Dark theme" title="Light or dark"><span aria-hidden="true">◐</span></button>
</header>
<main id="main">
${p.main}
</main>
<footer class="foot"><div class="wrap">
<span>Night Shift · <a href="${REPO_URL}/blob/main/LICENSE">MIT license</a></span>
${FOOTER_LINKS.map(([t, h]) => `<a href="${esc(h)}">${esc(t)}</a>`).join("\n")}
</div></footer>
<script src="${r("assets/site.js")}" defer></script>
</body>
</html>
`;
}
