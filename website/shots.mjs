// Takes the images the website uses, with headless Microsoft Edge:
//
//   node website/build.mjs --serve         (keep running)
//   node website/shots.mjs app             pictures of the app window -> website/src/assets
//   node website/shots.mjs social          link preview images and PNG icon (needs build.mjs first)
//   node website/shots.mjs page <url> <width>x<height>[@scale] <file.png> [script]
//
// The app pictures show the website version of the app (website/src/app-host.js
// running src/app/ui). The page shows them while the app loads, and they are
// what the window looks like when it shatters.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const assets = join(here, "src", "assets");
const site = process.env.SITE_PREVIEW || "http://localhost:5800/somike/";
const port = 9334;

function findEdge() {
  const found = [
    process.env.SOMIKE_EDGE,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].find((path) => path && existsSync(path));
  if (!found) throw new Error("Microsoft Edge not found; set SOMIKE_EDGE");
  return found;
}

async function openBrowser() {
  const profile = mkdtempSync(join(tmpdir(), "somike-shots-"));
  const edge = spawn(findEdge(), [
    "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "about:blank",
  ], { stdio: "ignore" });

  let url;
  for (let attempt = 0; attempt < 100 && !url; attempt++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      url = targets.find((target) => target.type === "page")?.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    if (!url) await new Promise((r) => setTimeout(r, 100));
  }
  if (!url) throw new Error("headless Edge did not start");

  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  const problems = [];
  let onLoad = () => {};
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    } else if (message.method === "Page.loadEventFired") {
      onLoad();
    } else if (message.method === "Runtime.exceptionThrown") {
      problems.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    } else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
      problems.push(`${message.params.entry.text} ${message.params.entry.url || ""}`);
    }
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  await call("Page.enable");
  await call("Runtime.enable");
  await call("Log.enable");

  return {
    problems,
    async evaluate(expression) {
      const r = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async open(target, { width, height, scale = 1, mobile = false, scheme = "light" }) {
      await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile });
      await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      const loaded = new Promise((resolve) => { onLoad = resolve; });
      await call("Page.navigate", { url: target });
      await loaded;
      await this.evaluate("document.fonts.ready.then(() => true)");
      await new Promise((r) => setTimeout(r, 400));
    },
    async save(file, { full = false, format = "png", quality } = {}) {
      const shot = await call("Page.captureScreenshot", { format, quality, captureBeyondViewport: full,
        ...(full ? { clip: { x: 0, y: 0, scale: 1, ...(await this.evaluate("({width: innerWidth, height: document.documentElement.scrollHeight})")) } } : {}) });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, Buffer.from(shot.data, "base64"));
      console.log(file);
    },
    async close() {
      ws.close();
      edge.kill();
      await new Promise((r) => setTimeout(r, 500));
      try { rmSync(profile, { recursive: true, force: true }); } catch { /* Edge may still hold files */ }
    },
  };
}

async function shootApp(browser) {
  // The size of the app inside the window on the page (420x660 minus the title bar).
  for (const tab of ["mic", "sounds"]) {
    await browser.open(`${site}app/?lang=en&tab=${tab}`, { width: 420, height: 628, scale: 2, scheme: "dark" });
    await new Promise((r) => setTimeout(r, 800));
    await browser.save(join(assets, `demo-${tab}.webp`), { format: "webp", quality: 82 });
  }
}

async function shootSocial(browser) {
  const pages = join(here, "..", "build", "website-social");
  for (const [page, file, width, height] of [["en.html", "social.png", 1200, 630], ["de.html", "social-de.png", 1200, 630],
    ["search-en.html", "search.png", 1200, 1200], ["search-de.html", "search-de.png", 1200, 1200], ["icon.html", "icon-192.png", 192, 192]]) {
    await browser.open(pathToFileURL(join(pages, page)).href, { width, height });
    await browser.save(join(assets, file));
  }
}

const [mode, ...args] = process.argv.slice(2);
const browser = await openBrowser();
try {
  if (mode === "app") {
    await shootApp(browser);
  } else if (mode === "social") {
    await shootSocial(browser);
  } else if (mode === "page") {
    const [url, size, file, script] = args;
    const [, width, height, scale] = /^(\d+)x(\d+)(?:@([\d.]+))?$/.exec(size).map(Number);
    await browser.open(url, { width, height, scale: scale || 1, mobile: width < 600, scheme: process.env.SCHEME || "light" });
    if (script) console.log(await browser.evaluate(script));
    await new Promise((r) => setTimeout(r, Number(process.env.WAIT || 0)));
    await browser.save(file, { full: !process.env.VIEWPORT });
  } else {
    console.error("usage: node website/shots.mjs app | social | page <url> <width>x<height>[@scale] <file.png> [script]");
    process.exitCode = 2;
  }
  for (const problem of browser.problems) console.error(`page error: ${problem}`);
} finally {
  await browser.close();
}
