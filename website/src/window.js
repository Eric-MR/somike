// The window around the app on the home page: the buttons of the title bar
// work, with a little more drama than in Windows.
//   –  the window flies off to the right and comes back
//   □  maximize and restore (also a double-click on the title bar); the edges resize it
//   ×  it cracks and shatters, then Somike starts again
// It also passes the app's hotkeys on, which work on the whole page like in Windows.
import { Voice, crack, pop, shatter, thud, whoosh } from "./sounds.js";

const win = document.getElementById("app-window");
const frame = document.getElementById("app-frame");
const caption = document.getElementById("app-caption");
const section = win.closest(".try");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const restText = caption.textContent;
const MIN_W = 400;
const MIN_H = 560;
const TITLE_H = 32;

let busy = false;    // an animation runs
let closed = false;  // the app isn't running

const host = () => {
  try { return frame.contentWindow && frame.contentWindow.somikeHost; } catch { return null; }
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const sound = (play) => { try { new Voice(play); } catch { /* no audio */ } };
const say = (text) => { caption.textContent = text || restText; };

// Captions come from the app: what plays right now.
addEventListener("message", (e) => {
  if (e.source === frame.contentWindow && e.origin === location.origin && e.data && e.data.somike === "caption") say(e.data.text);
});

// ------------------------------------------------------------ minimize

async function minimize() {
  if (busy) return;
  busy = true;
  unmaximize();
  const rect = win.getBoundingClientRect();
  const away = innerWidth - rect.left + 80;
  sound(whoosh(0, 1, 0.5));
  await win.animate(
    [{ transform: "none" }, { transform: `translateX(${away}px) rotate(9deg) scale(0.86)` }],
    { duration: calm.matches ? 1 : 480, easing: "cubic-bezier(0.55, 0, 0.9, 0.35)", fill: "forwards" },
  ).finished;
  say(caption.dataset.minimized);
  await wait(2600);
  sound(whoosh(1, 0, 0.55));
  await win.animate(
    [{ transform: `translateX(${away}px) rotate(-7deg) scale(0.86)` }, { transform: "none" }],
    { duration: calm.matches ? 1 : 650, easing: "cubic-bezier(0.2, 1.3, 0.35, 1)", fill: "forwards" },
  ).finished;
  sound(thud);
  win.getAnimations().forEach((a) => a.cancel());
  say("");
  busy = false;
}

// ------------------------------------------------------------ maximize and resize

function toggleMaximize() {
  if (busy) return;
  const first = win.getBoundingClientRect();
  const maximize = !win.classList.contains("max");
  // The page keeps the room of the window, so nothing below it jumps.
  win.parentElement.style.minHeight = maximize ? `${win.parentElement.offsetHeight}px` : "";
  win.classList.toggle("max", maximize);
  document.documentElement.classList.toggle("app-max", maximize);
  win.querySelector("[data-win=max]").setAttribute("aria-label", maximize ? win.dataset.restore : win.dataset.maximize);
  const last = win.getBoundingClientRect();
  if (calm.matches) return;
  win.animate([
    { transformOrigin: "0 0", transform: `translate(${first.left - last.left}px, ${first.top - last.top}px) scale(${first.width / last.width}, ${first.height / last.height})` },
    { transformOrigin: "0 0", transform: "none" },
  ], { duration: 200, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
}

/** Back to the normal size at once, before the window flies away or breaks. */
function unmaximize() {
  if (!win.classList.contains("max")) return;
  win.classList.remove("max");
  document.documentElement.classList.remove("app-max");
  win.parentElement.style.minHeight = "";
  win.querySelector("[data-win=max]").setAttribute("aria-label", win.dataset.maximize);
}

function resizeFrom(edge, down) {
  if (busy || win.classList.contains("max")) return;
  down.preventDefault();
  const grip = down.currentTarget;
  grip.setPointerCapture(down.pointerId);
  const start = win.getBoundingClientRect();
  // The window sits in the middle of its column, so it grows to both sides.
  const centered = getComputedStyle(win.parentElement).justifyItems === "center" && innerWidth >= 1080;
  const maxW = centered ? Math.max(MIN_W, section.clientWidth - 2 * 300) : win.parentElement.clientWidth;
  win.classList.add("resizing");
  const move = (e) => {
    const dx = (e.clientX - down.clientX) * (centered ? 2 : 1);
    const dy = e.clientY - down.clientY;
    if (edge.includes("e")) win.style.width = `${Math.round(Math.min(maxW, Math.max(MIN_W, start.width + dx)))}px`;
    if (edge.includes("s")) win.style.height = `${Math.round(Math.min(1000, Math.max(MIN_H, start.height + dy)))}px`;
  };
  const up = () => {
    win.classList.remove("resizing");
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", up);
    grip.removeEventListener("pointercancel", up);
  };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", up);
  grip.addEventListener("pointercancel", up);
}

// ------------------------------------------------------------ close

async function close() {
  if (busy) return;
  busy = true;
  closed = true;
  host()?.quit();
  unmaximize();
  if (calm.matches) await closeNormally();
  else await breakApart();
  await comeBack();
}

async function closeNormally() {
  await win.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.94)" }],
    { duration: 160, easing: "ease-in", fill: "forwards" }).finished;
  say(caption.dataset.closed);
  await wait(2400);
}

/**
 * Cracks spread from the close button, then the window falls apart. The cracks
 * are the edges of the shards: rays from the point of impact, cut by rings.
 */
async function breakApart() {
  const rect = win.getBoundingClientRect();
  const W = rect.width;
  const H = rect.height;
  const button = win.querySelector("[data-win=close]").getBoundingClientRect();
  const ix = button.left + button.width / 2 - rect.left;
  const iy = button.top + button.height / 2 - rect.top;

  const reach = Math.hypot(Math.max(ix, W - ix), Math.max(iy, H - iy)) + 40;
  const radii = [0, 26, 70, 135, 220, 330, 470, 640, 860].filter((r, i, all) => i === 0 || all[i - 1] < reach);
  // Rays cover everything below and to the left of the point of impact.
  const RAYS = 11;
  const from = Math.atan2(H - iy, -ix) > Math.PI / 2 ? 0.25 : 0.45;
  const angles = Array.from({ length: RAYS + 1 }, (_, i) => -from + (i / RAYS) * (Math.PI + 2 * from) + rand(-0.07, 0.07));
  const point = angles.map((a) => radii.map((r, k) => {
    if (!k) return [ix, iy];
    const angle = a + rand(-0.06, 0.06);
    const radius = r * rand(0.86, 1.14);
    return [ix + Math.cos(angle) * radius, iy + Math.sin(angle) * radius];
  }));

  // The cracks, in three steps from the impact outwards.
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("class", "cracks");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const steps = [[], [], []];
  const stepOf = (k) => (k <= 2 ? 0 : k <= 4 ? 1 : 2);
  const line = (a, b, k) => {
    for (const [cls, width] of [["crack-shade", 3.2], ["crack", 1.3]]) {
      const path = document.createElementNS(svgNs, "path");
      path.setAttribute("d", `M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`);
      path.setAttribute("class", cls);
      path.setAttribute("stroke-width", width);
      svg.append(path);
      steps[stepOf(k)].push(path);
    }
  };
  for (let i = 0; i <= RAYS; i++) {
    for (let k = 1; k < radii.length; k++) line(point[i][k - 1], point[i][k], k);
  }
  for (let k = 1; k < radii.length; k++) {
    for (let i = 0; i < RAYS; i++) if (Math.random() < (k < 4 ? 0.8 : 0.5)) line(point[i][k], point[i + 1][k], k + 0.5);
  }
  for (const path of svg.children) path.style.opacity = "0";
  win.append(svg);

  for (const step of steps) {
    sound(crack);
    for (const path of step) {
      const length = path.getTotalLength();
      path.style.opacity = "";
      path.animate([{ strokeDasharray: length, strokeDashoffset: length }, { strokeDasharray: length, strokeDashoffset: 0 }],
        { duration: 110, easing: "ease-out" });
    }
    win.animate([{ transform: "translate(0, 0)" }, { transform: `translate(${rand(-4, 4)}px, ${rand(-3, 3)}px)` }, { transform: "translate(0, 0)" }],
      { duration: 110 });
    await wait(rand(260, 380));
  }
  await wait(250);

  // The shards: one piece per cell between two rays and two rings, painted
  // with a picture of the app (a window can't be copied while it runs).
  const shot = `url("${win.dataset[host()?.tab() === "sounds" ? "shotSounds" : "shotMic"]}")`;
  const shards = document.createElement("div");
  shards.className = "shards";
  Object.assign(shards.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${W}px`, height: `${H}px` });
  const animations = [];
  for (let i = 0; i < RAYS; i++) {
    for (let k = 0; k < radii.length - 1; k++) {
      const corners = [point[i][k], point[i][k + 1], point[i + 1][k + 1], point[i + 1][k]];
      const cx = corners.reduce((s, p) => s + p[0], 0) / 4;
      const cy = corners.reduce((s, p) => s + p[1], 0) / 4;
      if (cx < -60 || cy > H + 60 || cx > W + 60 || cy < -60) continue;
      const shard = document.createElement("div");
      shard.className = "shard";
      shard.style.clipPath = `polygon(${corners.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(",")})`;
      shard.style.backgroundImage = `linear-gradient(#1c1c1c, #1c1c1c), ${shot}`;
      shard.style.backgroundSize = `100% ${TITLE_H}px, 100% calc(100% - ${TITLE_H}px)`;
      shard.style.backgroundPosition = `0 0, 0 ${TITLE_H}px`;
      shard.style.transformOrigin = `${cx}px ${cy}px`;
      if (Math.random() < 0.25) shard.style.filter = "brightness(1.35)";
      shards.append(shard);

      const distance = Math.hypot(cx - ix, cy - iy);
      const speed = rand(120, 420) * (1 - Math.min(0.6, distance / 1400));
      const vx = ((cx - ix) / (distance || 1)) * speed + rand(-50, 50);
      const vy = ((cy - iy) / (distance || 1)) * speed - rand(80, 260);
      const spin = rand(-420, 420);
      const time = rand(0.9, 1.4);
      const frames = Array.from({ length: 11 }, (_, f) => {
        const t = (f / 10) * time;
        return {
          transform: `translate(${(vx * t).toFixed(1)}px, ${(vy * t + 1100 * t * t).toFixed(1)}px) rotate(${(spin * t).toFixed(1)}deg)`,
          opacity: f < 7 ? 1 : 1 - (f - 7) / 3,
        };
      });
      animations.push([shard, frames, time * 1000, distance * 0.35]);
    }
  }
  document.body.append(shards);
  svg.remove();
  win.style.visibility = "hidden";
  sound(shatter);
  say(caption.dataset.crashed);
  await Promise.all(animations.map(([shard, frames, duration, delay]) =>
    shard.animate(frames, { duration, delay, easing: "linear", fill: "forwards" }).finished));
  shards.remove();
  await wait(900);
}

async function comeBack() {
  win.getAnimations().forEach((a) => a.cancel());
  win.style.visibility = "";
  sound(pop);
  await win.animate([
    { opacity: 0, transform: "scale(0.6)" },
    { opacity: 1, transform: "scale(1.05)", offset: 0.65 },
    { opacity: 1, transform: "none" },
  ], { duration: calm.matches ? 1 : 460, easing: "cubic-bezier(0.2, 0.9, 0.3, 1)" }).finished;
  closed = false;
  busy = false;
  host()?.start();
  say("");
}

// The app needs 400 px, like its smallest window. Narrower (phones), it is scaled down.
const body = win.querySelector(".win-body");
new ResizeObserver(() => {
  const scale = Math.min(1, body.clientWidth / MIN_W);
  frame.style.cssText = scale < 1
    ? `position: absolute; left: 0; top: ${TITLE_H}px; width: ${MIN_W}px; height: ${(body.clientHeight - TITLE_H) / scale}px; transform: scale(${scale}); transform-origin: 0 0;`
    : "";
}).observe(body);

// ------------------------------------------------------------ wiring

win.querySelector("[data-win=min]").addEventListener("click", minimize);
win.querySelector("[data-win=max]").addEventListener("click", toggleMaximize);
win.querySelector("[data-win=close]").addEventListener("click", close);
win.querySelector(".titlebar").addEventListener("dblclick", (e) => !e.target.closest("button") && toggleMaximize());
for (const grip of win.querySelectorAll("[data-grip]")) grip.addEventListener("pointerdown", (e) => resizeFrom(grip.dataset.grip, e));

// The buttons beside the window open the matching tab.
for (const button of document.querySelectorAll("[data-app-tab]")) {
  button.addEventListener("click", () => {
    host()?.setTab(button.dataset.appTab);
    win.scrollIntoView({ block: "nearest", behavior: calm.matches ? "auto" : "smooth" });
  });
}

// Hotkeys of the app work on the whole page, like global hotkeys in Windows.
addEventListener("keydown", (e) => {
  if (closed || (e.target.closest && e.target.closest("input, textarea, select"))) return;
  if (host()?.hotkey(e)) e.preventDefault();
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && win.classList.contains("max")) toggleMaximize();
});
