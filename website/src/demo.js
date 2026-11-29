// The playable microphone on the home page. It follows the rules of the app:
// one app (music, video, game) at a time, pressing it again stops it; one
// soundboard sound at a time, pressing it again starts it over; your voice is
// always in the mix. The sounds are in sounds.js.
import { drawMic } from "./mic.js";
import { Voice, airhorn, game, music, quack, video, voice } from "./sounds.js";

const svg = document.getElementById("mic");
const status = document.getElementById("status");
const keys = [...document.querySelectorAll("[data-play]")];
const words = svg.dataset.words.split(",");
const idleText = status.textContent;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

const SOUNDS = [
  { play: music, lane: "app" },
  { play: video, lane: "app" },
  { play: game, lane: "app" },
  { play: airhorn, lane: "board" },
  { play: quack, lane: "board" },
  { play: voice, lane: "voice" },
];

// ------------------------------------------------------------------ picture

const POINTS = 40;       // points of the waveform across the capsule
const SAMPLES = 1000;    // audio samples shown, about 20 ms
const rows = words.map((_, i) => ({
  body: svg.querySelector(`[data-row="${i}"]`),
  gaps: svg.querySelectorAll(".mic-gaps")[i],
  slits: svg.querySelectorAll(".mic-slits")[i],
  voice: null, hover: false, grow: 0, level: 0, middle: 0, span: 1,
  wave: new Float32Array(POINTS),
}));
const samples = new Float32Array(2048);
let frame = 0;
let lastTime = 0;

function listen(row) {
  row.voice.analyser.getFloatTimeDomainData(samples);
  // Start at a rising edge, like an oscilloscope, so the wave stands still.
  let first = 1;
  while (first < samples.length - SAMPLES && !(samples[first - 1] < 0 && samples[first] >= 0)) first++;
  if (first === samples.length - SAMPLES) first = 0;
  const each = SAMPLES / POINTS;
  let energy = 0;
  for (let p = 0; p < POINTS; p++) {
    let sum = 0;
    for (let i = 0; i < each; i++) {
      const sample = samples[first + p * each + i];
      sum += sample;
      energy += sample * sample;
    }
    const px = Math.max(-17, Math.min(17, (sum / each) * 75));
    row.wave[p] += (px - row.wave[p]) * 0.55;
  }
  return Math.sqrt(energy / SAMPLES);
}

function shift(xi, t) {
  let y = 0;
  const at = ((xi + 1) / 2) * (POINTS - 1);
  const left = Math.min(POINTS - 2, Math.floor(at));
  for (const row of rows) {
    if (!row.level) continue;
    const distance = (t - row.middle) / row.span;
    const wave = row.wave[left] + (row.wave[left + 1] - row.wave[left]) * (at - left);
    y += wave * Math.exp(-distance * distance);
  }
  // The outline of the capsule stays calm, only the lettering moves.
  return y * (1 - xi ** 4) * Math.min(1, 6 * t * (1 - t));
}

function paint() {
  const drawn = drawMic(words, { grow: rows.map((row) => row.grow), shift });
  drawn.forEach(({ body, gaps, slits, t0, t1 }, i) => {
    const row = rows[i];
    row.body.setAttribute("d", body);
    row.gaps.setAttribute("d", gaps);
    row.slits.setAttribute("d", slits);
    row.middle = (t0 + t1) / 2;
    row.span = t1 - t0;
  });
}

function tick(time) {
  const seconds = Math.min(0.05, (time - lastTime) / 1000 || 0.016);
  lastTime = time;
  let moving = false;
  let ended = false;
  for (const row of rows) {
    if (row.voice && !row.voice.playing) {
      row.voice.out.disconnect();
      row.voice = null;
      ended = true;
    }
    let target = row.hover ? 0.22 : 0;
    if (row.voice && !calm.matches) {
      row.level = listen(row);
      target = 0.3 + Math.min(1.1, row.level * 4);
    } else if (row.level) {
      row.level = 0;
      row.wave.fill(0);
    }
    row.grow += (target - row.grow) * (1 - Math.exp(-seconds * (target > row.grow ? 22 : 9)));
    if (Math.abs(target - row.grow) < 0.002) row.grow = target;
    moving ||= !!row.voice || row.grow !== target;
  }
  if (ended) showState();
  paint();
  frame = moving ? requestAnimationFrame(tick) : 0;
}

function wake() {
  if (frame) return;
  lastTime = 0;
  frame = requestAnimationFrame(tick);
}

function showState() {
  const on = [];
  rows.forEach((row, i) => {
    row.body.classList.toggle("on", !!row.voice);
    keys[i].classList.toggle("on", !!row.voice);
    if (row.voice) on.push(keys[i].querySelector("span").textContent);
  });
  status.textContent = on.length ? `${status.dataset.playing} ${on.join(", ")}` : idleText;
}

function press(index) {
  const { play, lane } = SOUNDS[index];
  const wasOn = !!rows[index].voice;
  rows.forEach((row, i) => {
    if (row.voice && SOUNDS[i].lane === lane) {
      row.voice.stop();
      row.voice = null;
    }
  });
  if (!(wasOn && lane === "app")) rows[index].voice = new Voice(play);
  showState();
  wake();
}

// ------------------------------------------------------------------ input

keys.forEach((key, i) => {
  key.addEventListener("click", () => press(i));
  key.addEventListener("pointerenter", () => hover(i, true));
  key.addEventListener("pointerleave", () => hover(i, false));
});
rows.forEach((row, i) => {
  row.body.addEventListener("click", () => press(i));
  row.body.addEventListener("pointerenter", (e) => hover(i, e.pointerType === "mouse"));
  row.body.addEventListener("pointerleave", () => hover(i, false));
});

function hover(index, on) {
  if (calm.matches) return;
  rows[index].hover = on;
  wake();
}

addEventListener("keydown", (e) => {
  if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
  // Only the number row: the number pad belongs to the soundboard of the app further down.
  if (e.target.closest?.("input, textarea, select")) return;
  const index = /^Digit([1-6])$/.exec(e.code)?.[1] - 1;
  if (index >= 0) press(index);
});

// One ripple through the rows on arrival, so the mic looks alive.
if (!calm.matches) {
  rows.forEach((row, i) => setTimeout(() => {
    row.grow = 0.5;
    wake();
  }, 350 + i * 80));
}
