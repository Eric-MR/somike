// UI test matrix: renders every mock scenario plus edge cases (long names, many
// apps, no microphone, errors, open menu, toast) in headless Microsoft Edge at
// typical window sizes and display scales, checks the layout and the console,
// and saves a screenshot per case.
//
//   node tools/ui-dev/serve.mjs                 (keep running)
//   node tools/ui-dev/matrix.mjs [outDir]       exit code 1 if any case has issues
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = process.env.SOMIKE_UI_URL || "http://localhost:5799/";
const outDir = process.argv[2] || join(tmpdir(), "somike-ui-matrix");
const port = 9333;

// Window client sizes in DIPs and the display scale they typically come with.
const sizes = [
  { name: "min", width: 400, height: 600, scale: 1 },          // smallest window
  { name: "default", width: 480, height: 800, scale: 1 },      // first start, 100 %
  { name: "laptop125", width: 480, height: 550, scale: 1.25 }, // 1366x768 at 125 %
  { name: "fhd150", width: 480, height: 663, scale: 1.5 },     // 1920x1080 at 150 %
  { name: "uhd200", width: 480, height: 800, scale: 2 },       // 4K at 200 %
  { name: "wide", width: 1280, height: 900, scale: 1 },        // maximized
];

const METER = '.vo-meter[data-peak="true"]';  // the My mic tab shows a level
const longName = "Super Long Application Name That Never Ends Deluxe Edition 2026";
const cases = [
  { name: "ready", scenario: "ready" },
  { name: "live", scenario: "live" },
  { name: "waiting", scenario: "waiting" },
  { name: "setup", scenario: "setup" },
  { name: "enhancements", scenario: "enhancements" },
  { name: "update", scenario: "update" },
  { name: "empty", scenario: "empty" },
  {
    name: "long-names", scenario: "live", apply: `
      mock.s.sources = Array.from({ length: 14 }, (_, i) => ({ id: "app" + i + ".exe",
        name: i % 3 === 0 ? ${JSON.stringify(longName)} + " " + i : "App " + i, running: i % 4 !== 0,
        active: i % 2 === 0, iconKey: "none" }));
      mock.s.sources.push({ id: "system", name: "All system audio", system: true, running: true, active: true });
      mock.s.sourceId = "app0.exe";
      mock.s.mics[0].name = "Mikrofon (" + ${JSON.stringify(longName)} + " USB Audio Device)";`,
  },
  { name: "no-mic", scenario: "setup", apply: `mock.s.mics = []; mock.s.micId = "";` },
  {
    name: "setup-error", scenario: "setup", apply: `
      mock.s.setup = { busy: false, error: true, message: "Could not start the installer: The operation was canceled by the user. (0x800704C7) Please try again." };`,
  },
  {
    name: "setup-busy", scenario: "setup", apply: `
      mock.s.setup = { busy: true, error: false, message: "Allow the Windows prompt. Sound pauses for a moment…" };`,
  },
  {
    name: "live-error", scenario: "live", apply: `
      mock.s.live = { on: true, phase: "error", message: "Capture of Spotify failed: the audio device was removed (0x88890004). Retrying…" };`,
  },
  { name: "mic-muted", scenario: "live", apply: `mock.s.micMutedInWindows = true; mock.s.injector.micInUse = false;` },
  { name: "mic-unplugged", scenario: "ready", apply: `mock.s.micId = "unplugged-mic";` },
  { name: "menu-open", scenario: "ready", after: `document.getElementById("more").click();` },
  {
    name: "menu-setup", scenario: "setup", after: `document.getElementById("more").click();
      if ([...document.querySelectorAll("#menu [data-installed]")].some((el) => !el.hidden))
        console.error("repair/remove are offered before Somike is set up");`,
  },
  {
    name: "toast", scenario: "ready",
    after: `toast("Connected to Corsair HS80 RGB USB Gaming Headset. Pick an app and go live. This is a deliberately long message.", "info");`,
  },
  // Soundboard tab (soundboard.js mock: board=empty, sheet=browse|edit).
  { name: "sb-board", scenario: "ready", tab: "sounds" },
  {
    // One sound at a time, also when spammed; the stop button covers nothing.
    name: "sb-playing", scenario: "ready", tab: "sounds",
    after: `for (let i = 0; i < 2; i++) for (const el of document.querySelectorAll(".sb-pad-main")) el.click();
      document.querySelector(".sb-pad-main").click();
      document.querySelector(".sb-pad-main").click();
      const playing = [...document.querySelectorAll('.sb-pad[data-playing="true"]')];
      if (playing.length !== 1 || playing[0] !== document.querySelector(".sb-pad")) console.error("not exactly the last pressed pad plays");
      for (const pad of document.querySelectorAll(".sb-pad")) {
        const was = pad.dataset.playing;
        pad.dataset.playing = "true";
        const a = pad.querySelector(".sb-pad-stop").getBoundingClientRect();
        if (!a.width) console.error("a playing pad has no stop button");
        for (const el of pad.querySelectorAll(".sb-pad-meta > *, .sb-pad-edit")) {
          const b = el.getBoundingClientRect();
          if (b.width && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
            console.error("the stop button covers: " + (el.textContent || el.className));
        }
        pad.dataset.playing = was;
      }`,
  },
  { name: "sb-empty", scenario: "ready", tab: "sounds", query: "&board=empty" },
  { name: "sb-not-ready", scenario: "setup", tab: "sounds" },
  { name: "sb-browse", scenario: "ready", tab: "sounds", query: "&sheet=browse" },
  {
    name: "sb-results", scenario: "ready", tab: "sounds", query: "&sheet=browse", waitFor: ".sb-result",
    late: `for (const row of document.querySelectorAll(".sb-result")) {
        const label = row.querySelector(".sb-source");
        if (!label || !label.textContent || label.scrollWidth > label.clientWidth + 1) console.error("a result does not show its source");
      }
      if (!document.querySelector('.sb-source[data-source="myinstants"]')) console.error("no Myinstants result");`,
  },
  {
    // Typing alone searches: once, after a pause, without touching the text.
    name: "sb-live-search", scenario: "ready", tab: "sounds", waitFor: '.sb-result b[title^="drum roll"]',
    after: `document.getElementById("sb-browse").click();
      window.seen = new Set();
      new MutationObserver(() => document.querySelectorAll(".sb-result b").forEach((b) => seen.add(b.title.replace(/ (\\(short\\)|loud|classic|01|reverb|far away)$/, ""))))
        .observe(document.getElementById("sb-results"), { childList: true });
      [..."drum  roll "].forEach((c, i) => setTimeout(() => {
        const input = document.getElementById("sb-query");
        input.value += c;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, i * 50))`,
    late: `if (document.getElementById("sb-query").value !== "drum  roll ") console.error("live search changed the typed text");
      if ([...seen].join() !== "drum roll") console.error("searched for unfinished text: " + [...seen].join());
      if (document.getElementById("sb-results").getAttribute("aria-busy") !== "false") console.error("results still look busy");`,
  },
  {
    // Clearing the text drops the results and any answer still on its way.
    name: "sb-live-clear", scenario: "ready", tab: "sounds", query: "&sheet=browse", waitFor: "body[data-cleared]",
    after: `const q = document.getElementById("sb-query"); q.value = "";
      q.dispatchEvent(new Event("input", { bubbles: true }));
      setTimeout(() => { document.body.dataset.cleared = ""; }, 700)`,
    late: `if (document.querySelector(".sb-result, .sb-skeleton") || !document.querySelector(".sb-results-note")) console.error("cleared search still shows results");`,
  },
  { name: "sb-edit", scenario: "ready", tab: "sounds", query: "&sheet=edit" },
  // My mic tab (voice.js mock: mic=on|quiet|loud|gate|noaccess|missing).
  { name: "vo-default", scenario: "ready", tab: "voice", waitFor: METER },
  { name: "vo-recommended", scenario: "ready", tab: "voice", query: "&mic=on", waitFor: METER },
  { name: "vo-quiet", scenario: "ready", tab: "voice", query: "&mic=quiet", waitFor: METER },
  { name: "vo-loud", scenario: "ready", tab: "voice", query: "&mic=loud", waitFor: METER },
  {
    // Everything open; the end of the section can be reached by scrolling.
    name: "vo-gate", scenario: "ready", tab: "voice", query: "&mic=gate", waitFor: METER,
    late: `const voice = document.getElementById("voice");
      voice.scrollTop = voice.scrollHeight;
      const end = document.getElementById("vo-reset").getBoundingClientRect();
      if (end.bottom > voice.getBoundingClientRect().bottom + 1) console.error("the end of the My mic tab cannot be reached");`,
  },
  { name: "vo-noaccess", scenario: "ready", tab: "voice", query: "&mic=noaccess", waitFor: "#vo-banner:not([hidden])" },
  { name: "vo-effect-missing", scenario: "ready", tab: "voice", query: "&mic=missing", waitFor: "#vo-banner:not([hidden])" },
  { name: "vo-enhancements", scenario: "enhancements", tab: "voice", waitFor: "#vo-banner:not([hidden])" },
  {
    name: "vo-setup", scenario: "setup", tab: "voice",
    after: `if (document.getElementById("voice").offsetParent) console.error("My mic shows before Somike is set up");`,
  },
];

// Runs in the page: returns a list of layout problems.
const checkLayout = `(() => {
  const issues = [];
  const vw = innerWidth, vh = innerHeight;
  const describe = (el) => el.id ? "#" + el.id : el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : "");
  const visible = (el) => !el.closest("[hidden]") && el.getClientRects().length > 0;
  // Content of a sideways-scrolling row (e.g. the soundboard's search chips)
  // may extend past the edge; the row itself is still checked.
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p.id !== "app"; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === "auto" || o === "scroll") return true;
    }
    return false;
  };
  if (document.documentElement.scrollWidth > vw + 1) issues.push("page scrolls horizontally (" + document.documentElement.scrollWidth + " > " + vw + ")");
  for (const el of document.querySelectorAll("#app *")) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if ((r.right > vw + 1 || r.left < -1) && !inScroller(el)) issues.push(describe(el) + " sticks out horizontally (" + Math.round(r.left) + ".." + Math.round(r.right) + " of " + vw + ")");
  }
  for (const el of document.querySelectorAll(".tile-name, #footer-text, .row-label small, .row-label span, .select, #live-sub, #banner-text, .tile-sub, #setup-msg, .toast, .brand-name, .sb-result-text b, .sb-result-text small")) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    if (el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== "ellipsis" && cs.overflowX !== "visible") issues.push(describe(el) + " text is cut off without an ellipsis");
  }
  for (const sel of ["#toast", "#menu", "#sb-edit", "#sb-browse-sheet"]) {
    const el = document.querySelector(sel);
    if (el && visible(el)) {
      const r = el.getBoundingClientRect();
      if (r.top < 0 || r.bottom > vh + 1) issues.push(sel + " is outside the window vertically");
    }
  }
  for (const id of ["main", "setup", "soundboard", "voice"]) {
    const el = document.getElementById(id);
    if (el && visible(el) && el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY === "visible") issues.push("#" + id + " content is cut off (no scrolling)");
  }
  const footer = document.querySelector(".footer").getBoundingClientRect();
  if (footer.bottom > vh + 1) issues.push("footer is below the window edge");
  return issues;
})()`;

function findEdge() {
  const candidates = [
    process.env.SOMIKE_EDGE,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Microsoft Edge not found; set SOMIKE_EDGE");
  return found;
}

async function connect() {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("headless Edge did not start");
}

const profile = mkdtempSync(join(tmpdir(), "somike-edge-"));
const edge = spawn(findEdge(), [
  "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "about:blank",
], { stdio: "ignore" });

const ws = new WebSocket(await connect());
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let nextId = 0;
const pending = new Map();
const listeners = [];
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const done = pending.get(message.id);
    pending.delete(message.id);
    done(message);
  } else if (message.method) {
    for (const listener of [...listeners]) listener(message);
  }
};
const call = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

let consoleMessages = [];
listeners.push((m) => {
  if (m.method === "Runtime.consoleAPICalled" && ["error", "warning", "assert"].includes(m.params.type)) {
    consoleMessages.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(" ")}`);
  } else if (m.method === "Runtime.exceptionThrown") {
    consoleMessages.push(`exception: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
  } else if (m.method === "Log.entryAdded" && ["error", "warning"].includes(m.params.entry.level)) {
    consoleMessages.push(`${m.params.entry.level}: ${m.params.entry.text}`);
  }
});

await call("Page.enable");
await call("Runtime.enable");
await call("Log.enable");
mkdirSync(outDir, { recursive: true });

const report = [];
let failures = 0;
try {
  for (const size of sizes) {
    await call("Emulation.setDeviceMetricsOverride", {
      width: size.width, height: size.height, deviceScaleFactor: size.scale, mobile: false,
    });
    for (const c of cases) {
      consoleMessages = [];
      const loaded = new Promise((resolve) => listeners.push(function onLoad(m) {
        if (m.method === "Page.loadEventFired") { listeners.splice(listeners.indexOf(onLoad), 1); resolve(); }
      }));
      // The tab is always explicit: the UI remembers the last one in localStorage.
      await call("Page.navigate", { url: `${base}?scenario=${c.scenario}&tab=${c.tab || "mic"}${c.query || ""}&still` });
      await loaded;
      if (c.apply) await evaluate(`${c.apply}; mock.push(); true`);
      if (c.after) await evaluate(`${c.after}; true`);
      // Content the mock delivers late: wait for it, then run its checks.
      for (let i = 0; c.waitFor && i < 40; i++) {
        if (await evaluate(`!!document.querySelector(${JSON.stringify(c.waitFor)})`)) break;
        if (i === 39) consoleMessages.push(`${c.waitFor} never appeared`);
        await new Promise((r) => setTimeout(r, 50));
      }
      if (c.late) await evaluate(`${c.late}; true`);
      await new Promise((r) => setTimeout(r, 150));
      const issues = await evaluate(checkLayout);
      const shot = await call("Page.captureScreenshot", { format: "png" });
      const file = `${c.name}-${size.name}.png`;
      writeFileSync(join(outDir, file), Buffer.from(shot.data, "base64"));
      const entry = { case: c.name, size: size.name, viewport: `${size.width}x${size.height}@${size.scale}`, issues, console: consoleMessages, screenshot: file };
      report.push(entry);
      if (issues.length || consoleMessages.length) {
        failures++;
        console.log(`FAIL ${c.name} @ ${entry.viewport}`);
        for (const line of [...issues, ...consoleMessages]) console.log(`     ${line}`);
      }
    }
  }
} finally {
  writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
  ws.close();
  edge.kill();
  await new Promise((r) => setTimeout(r, 500));
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* Edge may still hold files */ }
}
console.log(`${report.length} cases, ${failures} with issues. Screenshots and report: ${outDir}`);
process.exitCode = failures ? 1 : 0;
