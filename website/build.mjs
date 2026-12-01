// Builds the website (no dependencies, Node 20+):
//
//   node website/build.mjs                  build/website, release data from release.json
//   node website/build.mjs --fetch-release  same, with the newest release on GitHub (CI)
//   node website/build.mjs --serve [port]   preview on http://localhost:5800/somike/
//
// Pages live in src/pages/<language>/. A page starts with a JSON comment (title,
// description) and may use {{placeholders}}, see `values` below. The build fails
// on unknown placeholders, dead internal links and headings that exist in only
// one language.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, posix, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "src");
const out = join(here, "..", "build", "website");
const socialOut = join(here, "..", "build", "website-social");

const REPO = "Eric-MR/somike";
const SITE = process.env.SITE_URL || "https://eric-mr.github.io/somike/";
const BASE = new URL(SITE).pathname;
// Google Search Console: paste the content of the "HTML tag" it gives you.
const GOOGLE_VERIFICATION = "uNGBR3XMFbu3YuSh85Px-G7HbtkQAoWBFqVYfhqThLE";

const LANGUAGES = {
  en: {
    dir: "", locale: "en_US", name: "English",
    words: ["MUSIC", "VIDEO", "GAMES", "AIRHORN", "QUACK", "YOU"],
    labels: ["Music", "Video", "Game", "Airhorn", "Quack", "Your voice"],
    text: {
      skip: "Skip to the content", home: "Somike home page", nav: "Main", soundboard: "Soundboard", docs: "Docs",
      report: "Report a problem", changelog: "Changelog", license: "MIT license", source: "Source code",
      security: "Security", names: "Discord, Spotify and other names belong to their owners. Somike isn't connected to them.",
      idle: "The mic is quiet.", playing: "Now in the mic:",
      micAlt: "A microphone whose capsule is built from the words music, video, games, airhorn, quack and you.",
      headline: "Play anything through your real mic",
      sub: "Free for Windows 11. No virtual cable.",
      minimize: "Minimize", maximize: "Maximize", restore: "Restore", close: "Close",
      appTitle: "Somike, the website version of the app",
    },
  },
  de: {
    dir: "de/", locale: "de_DE", name: "Deutsch",
    words: ["MUSIK", "VIDEO", "GAMES", "TRÖÖT", "QUAK", "DU"],
    labels: ["Musik", "Video", "Spiel", "Tröte", "Quak", "Deine Stimme"],
    text: {
      skip: "Zum Inhalt springen", home: "Somike-Startseite", nav: "Hauptmenü", soundboard: "Soundboard", docs: "Anleitung",
      report: "Problem melden", changelog: "Änderungen", license: "MIT-Lizenz", source: "Quellcode",
      security: "Sicherheit", names: "Discord, Spotify und andere Namen gehören ihren Inhabern. Somike hat nichts mit ihnen zu tun.",
      idle: "Das Mikro ist still.", playing: "Gerade im Mikro:",
      micAlt: "Ein Mikrofon, dessen Kapsel aus den Wörtern Musik, Video, Games, Trööt, Quak und Du besteht.",
      headline: "Spiel alles über dein echtes Mikro ab",
      sub: "Kostenlos für Windows 11. Ohne virtuelles Kabel.",
      minimize: "Minimieren", maximize: "Maximieren", restore: "Wiederherstellen", close: "Schließen",
      appTitle: "Somike, die Website-Version der App",
    },
  },
};
const PAGES = [
  { file: "index.html", path: "" },
  { file: "docs.html", path: "docs/" },
];

const ui = join(here, "..", "src", "app", "ui");
const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const read = (...path) => readFileSync(join(src, ...path), "utf8").replace(/\r\n/g, "\n");

async function loadRelease(fetchIt) {
  if (!fetchIt) return JSON.parse(readFileSync(join(here, "release.json"), "utf8"));
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "website-build" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const response = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, { headers });
  if (!response.ok) throw new Error(`GitHub releases: HTTP ${response.status}`);
  // Newest first. The download button offers the newest final release; a
  // pre-release (beta) only while there is no final one yet.
  const setupOf = (release) => !release.draft && release.assets.find((asset) => /^Somike-Setup-.+\.exe$/.test(asset.name));
  const releases = (await response.json()).filter(setupOf);
  const release = releases.find((r) => !r.prerelease) || releases[0];
  if (!release) throw new Error("no GitHub release with a setup program found");
  const setup = setupOf(release);
  return {
    version: release.tag_name.replace(/^v/, ""), tag: release.tag_name, date: release.published_at.slice(0, 10),
    file: setup.name, url: setup.browser_download_url, size: setup.size,
    sha256: (setup.digest || "").replace(/^sha256:/, ""),
  };
}

function micSvg({ drawMic, MIC }, words, alt) {
  const rows = drawMic(words);
  return `<svg class="mic" id="mic" viewBox="${MIC.viewBox}" role="img" aria-label="${escapeHtml(alt)}" data-words="${words.join(",")}">` +
    `<path class="mic-arms" d="${MIC.arms}" stroke-width="${MIC.cable}"/>` +
    rows.map((row, i) => `<path class="mic-body" data-row="${i}" d="${row.body}"/>`).join("") +
    rows.map((row) => `<path class="mic-gaps" d="${row.gaps}"/><path class="mic-slits" stroke-width="${MIC.slit}" d="${row.slits}"/>`).join("") +
    `</svg>`;
}

function fill(template, values, where) {
  return template.replace(/\{\{([^{}]+)\}\}/g, (_, key) => {
    const value = key.startsWith("word:") ? values.word(key.slice(5)) : values[key];
    if (typeof value !== "string") throw new Error(`${where}: unknown placeholder {{${key}}}`);
    return value;
  });
}

async function build(release) {
  // A fresh URL makes Node load the current mic.js again while --serve runs.
  const mic = await import(`./src/mic.js?${statSync(join(src, "mic.js")).mtimeMs}`);
  const word = (text) => mic.wordSvg(text, { width: [...text].reduce((w, c) => w + 70 * (mic.GLYPHS[c].w || 1), 0), height: 84, slit: 5, radius: 22 });
  const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 8);
  const version = (file) => hash(read(file));

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(join(src, "assets"), join(out, "assets"), { recursive: true });
  for (const file of ["style.css", "mic.js", "sounds.js"]) cpSync(join(src, file), join(out, file));
  // Module imports get a version too, or browsers could mix old and new files.
  for (const file of ["demo.js", "window.js"]) {
    writeFileSync(join(out, file), read(file).replace(/"\.\/(mic|sounds)\.js"/g,(_, name) => `"./${name}.js?v=${version(`${name}.js`)}"`));
  }
  buildApp(version, hash);

  const head = (lang, page, meta, root) => {
    const { locale, dir } = LANGUAGES[lang];
    const url = SITE + dir + (page ? page.path : "");
    const suffix = lang === "en" ? "" : `-${lang}`;
    const image = `${SITE}assets/social${suffix}.png`;
    // Google crops its thumbnail to a square, which cuts off the wide og:image.
    const square = `${SITE}assets/search${suffix}.png`;
    const software = {
      "@type": "SoftwareApplication", name: "Somike", url, image: square,
      description: meta.description, operatingSystem: "Windows 11", applicationCategory: "MultimediaApplication",
      softwareVersion: release.version, downloadUrl: release.url, datePublished: release.date,
      license: `https://github.com/${REPO}/blob/main/LICENSE`, isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
    };
    const webPage = {
      "@context": "https://schema.org", "@type": "WebPage", url, name: meta.title, inLanguage: lang,
      primaryImageOfPage: square, ...(page && page.path === "" ? { mainEntity: software } : {}),
    };
    return `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(meta.title)}</title>
${page ? `<meta name="description" content="${escapeHtml(meta.description)}">
<link rel="canonical" href="${url}">
${Object.entries(LANGUAGES).map(([code, l]) => `<link rel="alternate" hreflang="${code}" href="${SITE}${l.dir}${page.path}">`).join("\n")}
<link rel="alternate" hreflang="x-default" href="${SITE}${page.path}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Somike">
<meta property="og:title" content="${escapeHtml(meta.title)}">
<meta property="og:description" content="${escapeHtml(meta.description)}">
<meta property="og:url" content="${url}">
<meta property="og:locale" content="${locale}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${escapeHtml(LANGUAGES[lang].text.micAlt)}">
<meta name="twitter:card" content="summary_large_image">` : `<meta name="robots" content="noindex">`}
${GOOGLE_VERIFICATION ? `<meta name="google-site-verification" content="${escapeHtml(GOOGLE_VERIFICATION)}">\n` : ""}<meta name="theme-color" content="#ffcb1f">
<link rel="icon" href="${root}assets/favicon.svg" type="image/svg+xml">
<link rel="icon" href="${root}assets/icon-192.png" type="image/png" sizes="192x192">
<link rel="apple-touch-icon" href="${root}assets/icon-192.png">
<link rel="preload" href="${root}assets/fonts/dela-gothic-one.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${root}assets/fonts/radio-canada.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${root}style.css?v=${version("style.css")}">${page && page.path === "" ? `
<script type="module" src="${root}demo.js?v=${version("demo.js")}"></script>
<script type="module" src="${root}window.js?v=${version("window.js")}"></script>` : ""}${page ? `
<script type="application/ld+json">${JSON.stringify(webPage).replace(/</g, "\\u003c")}</script>` : ""}`;
  };

  const render = (lang, page, source, root, where) => {
    const { dir, text, words, labels } = LANGUAGES[lang];
    const match = /^<!--(\{[\s\S]*?\})-->\n/.exec(source);
    if (!match) throw new Error(`${where}: the JSON comment with title and description is missing`);
    const meta = JSON.parse(match[1]);
    const home = `${root}${dir}` || "./";
    const other = Object.keys(LANGUAGES).find((code) => code !== lang);
    const github = `https://github.com/${REPO}`;
    const decimal = (number) => number.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const values = {
      root, home, docs: `${root}${dir}docs/`, github, issue: `${github}/issues/new?template=`, word,
      version: escapeHtml(release.version), download: escapeHtml(release.url), file: escapeHtml(release.file),
      size: `${decimal(release.size / 1048576)} MB`, sha256: escapeHtml(release.sha256),
      date: new Date(`${release.date}T12:00:00Z`).toLocaleDateString(lang === "en" ? "en-US" : lang, { dateStyle: "long" }),
      release: `${github}/releases/tag/${escapeHtml(release.tag)}`,
      mic: micSvg(mic, words, text.micAlt),
      keys: labels.map((label, i) => `<button type="button" class="key" data-play="${i}"><b>${i + 1}</b><span>${escapeHtml(label)}</span></button>`).join(""),
      status: `<p class="status" id="status" role="status" data-playing="${escapeHtml(text.playing)}">${escapeHtml(text.idle)}</p>`,
      appWindow: appWindow(lang, root),
    };
    const body = fill(source.slice(match[0].length), values, where);
    return `<!doctype html>
<html lang="${lang}">
<head>
${head(lang, page, meta, root)}
</head>
<body class="${meta.body || "home"}">
<a class="skip" href="#content">${text.skip}</a>
<header class="top">
  <a class="logo" href="${home}" aria-label="${text.home}">${word("SOMIKE")}</a>
  <nav aria-label="${text.nav}">
    <a class="wide-only" href="${home}#soundboard">${text.soundboard}</a>
    <a href="${values.docs}">${text.docs}</a>
    <a href="${home}#report">${text.report}</a>
    <a href="${github}">GitHub</a>
    <a href="${root}${LANGUAGES[other].dir}${page ? page.path : ""}" lang="${other}" hreflang="${other}">${LANGUAGES[other].name}</a>
  </nav>
</header>
<main id="content">
${body.trim()}
</main>
<footer class="foot">
  <a class="logo" href="${home}" aria-label="${text.home}">${word("SOMIKE")}</a>
  <ul>
    <li><a href="${values.docs}">${text.docs}</a></li>
    <li><a href="${github}/blob/main/CHANGELOG.md">${text.changelog}</a></li>
    <li><a href="${github}">${text.source}</a></li>
    <li><a href="${github}/blob/main/LICENSE">${text.license}</a></li>
    <li><a href="${github}/blob/main/SECURITY.md">${text.security}</a></li>
  </ul>
  <p>${text.names}</p>
</footer>
</body>
</html>
`.replace(/href="(#|")/g, (m, end) => (end === '"' ? 'href="./"' : m));
  };

  const written = new Map();
  const write = (path, html) => {
    const file = join(out, path, "index.html".slice(path.endsWith(".html") ? 10 : 0));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, html);
    written.set(path, html);
  };
  for (const [lang, { dir }] of Object.entries(LANGUAGES)) {
    for (const page of PAGES) {
      const path = dir + page.path;
      const root = "../".repeat(path.split("/").length - 1);
      write(path, render(lang, page, read("pages", lang, page.file), root, `${lang}/${page.file}`));
    }
  }
  // Served for any missing URL, so its links have to be absolute.
  write("404.html", render("en", null, read("pages", "404.html"), BASE, "404.html"));

  writeFileSync(join(out, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${Object.values(LANGUAGES).flatMap(({ dir }) => PAGES.map((page) => `  <url><loc>${SITE}${dir}${page.path}</loc>${
    Object.entries(LANGUAGES).map(([code, l]) => `<xhtml:link rel="alternate" hreflang="${code}" href="${SITE}${l.dir}${page.path}"/>`).join("")}</url>`)).join("\n")}
</urlset>
`);

  writeSocial(mic, word);
  check(written);
  console.log(`Somike ${release.version}: ${written.size} pages in ${out}`);
}

/**
 * The real interface of the app (src/app/ui) as a page of the website, run by
 * app-host.js instead of the C++ app. The files stay as they are; only the
 * host script is put in front of app.js.
 */
function buildApp(version, hash) {
  const dir = join(out, "app");
  mkdirSync(dir, { recursive: true });
  const files = ["app.css", "soundboard.css", "voice.css", "app.js", "soundboard.js", "voice.js"];
  for (const file of files) cpSync(join(ui, file), join(dir, file));
  cpSync(join(src, "app-host.js"), join(dir, "host.js"));
  let index = readFileSync(join(ui, "index.html"), "utf8");
  for (const file of files) {
    const attr = file.endsWith(".css") ? "href" : "src";
    const tag = `${attr}="${file}"`;
    if (!index.includes(tag)) throw new Error(`src/app/ui/index.html no longer loads ${file}`);
    index = index.replace(tag, `${attr}="${file}?v=${hash(readFileSync(join(ui, file)))}"`);
  }
  const host = `<script src="host.js?v=${version("app-host.js")}" data-sounds="../sounds.js?v=${version("sounds.js")}"></script>
  <script src="app.js`;
  index = index.replace('<script src="app.js', host)
    .replace("<title>Somike</title>", '<title>Somike (website version)</title>\n  <meta name="robots" content="noindex">');
  writeFileSync(join(dir, "index.html"), index);
}

/** The window around the app on the home page; window.js makes its buttons work. */
function appWindow(lang, root) {
  const t = LANGUAGES[lang].text;
  const button = (name, label, icon, cls = "") =>
    `<button type="button" class="win-btn${cls}" data-win="${name}" aria-label="${label}" title="${label}">${icon}</button>`;
  return `<div class="app-window" id="app-window" data-maximize="${t.maximize}" data-restore="${t.restore}"
    data-shot-mic="${root}assets/demo-mic.webp" data-shot-sounds="${root}assets/demo-sounds.webp">
  <div class="win-body">
    <div class="titlebar">
      <svg class="win-icon" viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="win-icon-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b5cf6"/><stop offset="1" stop-color="#ec4899"/></linearGradient></defs><rect width="32" height="32" rx="9" fill="url(#win-icon-grad)"/><rect x="12.5" y="7" width="7" height="12" rx="3.5" fill="#fff"/><path d="M9.5 15.5a6.5 6.5 0 0 0 13 0M16 22v3.5" stroke="#fff" stroke-width="2" stroke-linecap="round" fill="none"/></svg>
      <span>Somike</span>
      ${button("min", t.minimize, '<svg viewBox="0 0 10 10"><path d="M0 5.5h10"/></svg>')}
      ${button("max", t.maximize, '<svg class="max-icon" viewBox="0 0 10 10"><rect x=".5" y=".5" width="9" height="9" rx="1"/></svg><svg class="restore-icon" viewBox="0 0 10 10"><path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1M1.5 2.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z"/></svg>')}
      ${button("close", t.close, '<svg viewBox="0 0 10 10"><path d="M.5.5l9 9M9.5.5l-9 9"/></svg>', " close")}
    </div>
    <iframe id="app-frame" src="${root}app/?lang=${lang}&amp;tab=mic" title="${escapeHtml(t.appTitle)}" loading="lazy"></iframe>
  </div>
  <div class="grip grip-e" data-grip="e"></div><div class="grip grip-s" data-grip="s"></div><div class="grip grip-se" data-grip="es"></div>
</div>`;
}

// Pages that shots.mjs turns into the link preview images and the PNG icon.
function writeSocial(mic, word) {
  mkdirSync(socialOut, { recursive: true });
  const css = read("style.css").replaceAll("assets/", "../website/assets/");
  for (const [lang, { words, text }] of Object.entries(LANGUAGES)) {
    writeFileSync(join(socialOut, `${lang}.html`), `<!doctype html><html lang="${lang}"><meta charset="utf-8"><style>${css}</style>
<body class="social">${micSvg(mic, words, text.micAlt)}<div>${word("SOMIKE")}<h1>${text.headline}</h1><p>${text.sub}</p></div></body></html>`);
    writeFileSync(join(socialOut, `search-${lang}.html`), `<!doctype html><html lang="${lang}"><meta charset="utf-8"><style>${css}</style>
<body class="search-image">${micSvg(mic, words, text.micAlt)}</body></html>`);
  }
  writeFileSync(join(socialOut, "icon.html"), `<!doctype html><meta charset="utf-8"><style>body{margin:0}svg{display:block;width:100vw}</style>${read("assets", "favicon.svg")}`);
}

/** Fails on dead internal links and anchors, and on ids missing in one language. */
function check(pages) {
  const problems = [];
  // Masks of the block words are numbered per page, they don't count.
  const ids = new Map([...pages].map(([path, html]) => [path,
    new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]).filter((id) => !id.startsWith("wordmask-")))]));
  for (const [path, html] of pages) {
    for (const [, link] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      if (/^(https?:|data:|mailto:)/.test(link)) continue;
      const target = new URL(link, `http://site${BASE}${path}`);
      const local = decodeURIComponent(target.pathname.slice(BASE.length));
      if (!target.pathname.startsWith(BASE)) problems.push(`${path || "/"}: ${link} leaves the site`);
      else if (!existsSync(join(out, local.endsWith("/") || !local ? posix.join(local, "index.html") : local))) problems.push(`${path || "/"}: ${link} does not exist`);
      else if (target.hash && !ids.get(local)?.has(target.hash.slice(1))) problems.push(`${path || "/"}: ${link} has no such heading`);
    }
  }
  for (const page of PAGES) {
    const [first, ...rest] = Object.values(LANGUAGES).map(({ dir }) => dir + page.path);
    for (const path of rest) {
      const missing = [...ids.get(first)].filter((id) => !ids.get(path).has(id)).concat([...ids.get(path)].filter((id) => !ids.get(first).has(id)));
      if (missing.length) problems.push(`${first || "/"} and ${path} differ: ${missing.join(", ")}`);
    }
  }
  if (problems.length) throw new Error(`Broken pages:\n  ${problems.join("\n  ")}`);
}

function serve(port, release) {
  const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png",
    ".webp": "image/webp", ".woff2": "font/woff2", ".xml": "application/xml", ".txt": "text/plain" };
  // The website and the app interface it runs (src/app/ui).
  const newest = () => Math.max(...[src, ui].flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => statSync(join(entry.parentPath, entry.name)).mtimeMs)));
  let built = newest();
  createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (path.endsWith("/") && newest() !== built) {
      built = newest();
      await build(release).catch((error) => console.error(error.message));
    }
    const file = normalize(join(out, path.slice(BASE.length), path.endsWith("/") ? "index.html" : ""));
    const found = path.startsWith(BASE) && file.startsWith(out + sep) && existsSync(file) && statSync(file).isFile();
    const body = found ? file : join(out, "404.html");
    res.writeHead(found ? 200 : 404, { "Content-Type": `${types[extname(body)] || "application/octet-stream"}; charset=utf-8`, "Cache-Control": "no-store" });
    res.end(readFileSync(body));
  }).listen(port, "127.0.0.1", () => console.log(`Preview: http://localhost:${port}${BASE}`));
}

const args = process.argv.slice(2);
const release = await loadRelease(args.includes("--fetch-release"));
await build(release);
if (args.includes("--serve")) serve(Number(args[args.indexOf("--serve") + 1]) || 5800, release);
