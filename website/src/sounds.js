// Every sound of the website, made with Web Audio: no sound files.
//
// A sound is a function (v, t) that schedules notes on a Voice `v`, starting
// at time `t`, and returns its length in seconds. Melodies of the songs are
// public domain (folk songs and classical pieces); the arrangements are ours.

let engine = null;
const levelSamples = new Float32Array(1024);  // Voice.level(), reused: it runs ~10 times a second

/** The shared AudioContext of this page, created on first use (after a click). */
export function audio() {
  if (!engine) {
    const Context = window.AudioContext || window.webkitAudioContext;
    const context = new Context();
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;
    const master = context.createGain();
    master.gain.value = 0.45;
    master.connect(limiter).connect(context.destination);
    const noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    engine = { context, master, noise };
  }
  if (engine.context.state !== "running") engine.context.resume();
  return engine;
}

/** One playing sound: its own gain (volume), an analyser (level) and every node it started. */
export class Voice {
  constructor(play, { gain = 1, pan = 0 } = {}) {
    const { context, master } = audio();
    this.context = context;
    this.sources = [];
    this.out = context.createGain();
    this.out.gain.value = gain;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 2048;
    const panner = context.createStereoPanner();
    panner.pan.value = pan;
    this.panner = panner;
    this.out.connect(this.analyser);
    this.out.connect(panner).connect(master);
    const start = context.currentTime + 0.03;
    this.start = start;
    this.end = start + play(this, start);
    // Nodes stay in the audio graph until they are disconnected: without this,
    // every sound that ends by itself would make the page a little heavier.
    this.cleanup = setTimeout(() => this.out.disconnect(), (this.end - context.currentTime + 1) * 1000);
  }

  get playing() { return this.context.currentTime < this.end; }

  setGain(value) { this.out.gain.setTargetAtTime(value, this.context.currentTime, 0.03); }

  /** RMS level of what is playing right now, about 0..0.7. */
  level() {
    this.analyser.getFloatTimeDomainData(levelSamples);
    let sum = 0;
    for (const s of levelSamples) sum += s * s;
    return Math.sqrt(sum / levelSamples.length);
  }

  filter(type, frequency, q = 1, target = this.out) {
    const filter = this.context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    filter.connect(target);
    return filter;
  }

  shape(source, start, length, gain, target, attack, release) {
    const envelope = this.context.createGain();
    release = Math.min(release ?? 0.06, length * 0.5);
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(gain, start + attack);
    envelope.gain.setValueAtTime(gain, Math.max(start + attack, start + length - release));
    envelope.gain.linearRampToValueAtTime(0, start + length);
    source.connect(envelope).connect(target);
    source.start(start);
    source.stop(start + length + 0.02);
    this.sources.push(source);
    return envelope;
  }

  tone(type, frequency, start, length, gain, target = this.out, attack = 0.005, release) {
    const osc = this.context.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, start);
    this.shape(osc, start, length, gain, target, attack, release);
    return osc;
  }

  /** A tone that dies away like a struck or plucked thing. */
  ping(type, frequency, start, decay, gain, target = this.out) {
    const osc = this.context.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, start);
    const envelope = this.context.createGain();
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(gain, start + 0.004);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + decay);
    osc.connect(envelope).connect(target);
    osc.start(start);
    osc.stop(start + decay + 0.02);
    this.sources.push(osc);
    return osc;
  }

  noise(start, length, gain, type = "bandpass", frequency = 1000, q = 0.8, target = this.out, attack = 0.002, release) {
    const source = this.context.createBufferSource();
    source.buffer = audio().noise;
    source.loop = true;
    source.loopStart = Math.random();
    const filter = this.filter(type, frequency, q, target);
    this.shape(source, start, length, gain, filter, attack, release);
    return filter;
  }

  /** A noise hit that dies away (claps, snares, cymbals, glass). */
  burst(start, decay, gain, type, frequency, q = 1, target = this.out) {
    const source = this.context.createBufferSource();
    source.buffer = audio().noise;
    source.loop = true;
    const filter = this.filter(type, frequency, q, target);
    const envelope = this.context.createGain();
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(gain, start + 0.002);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + decay);
    source.connect(envelope).connect(filter);
    source.start(start, Math.random());
    source.stop(start + decay + 0.02);
    this.sources.push(source);
    return filter;
  }

  /** Plays decoded audio (files the visitor dropped onto the app). */
  buffer(buffer, start) {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.out);
    source.start(start);
    this.sources.push(source);
    return buffer.duration;
  }

  stop() {
    const now = this.context.currentTime;
    this.end = Math.min(this.end, now);
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setTargetAtTime(0, now, 0.015);
    for (const source of this.sources) {
      try { source.stop(now + 0.1); } catch { /* already stopped */ }
    }
    clearTimeout(this.cleanup);
    this.cleanup = setTimeout(() => this.out.disconnect(), 250);
  }
}

/** Length of a sound in seconds, without playing it. */
export function lengthOf(play) {
  const nothing = new Proxy(function () {}, { get: () => nothing, apply: () => nothing });
  return play(nothing, 0);
}

const hz = (note) => 440 * 2 ** ((note - 69) / 12);
const rand = (a, b) => a + Math.random() * (b - a);

// ------------------------------------------------------------ drums

function kick(v, t, gain = 0.9) {
  const osc = v.tone("sine", 150, t, 0.24, gain);
  osc.frequency.exponentialRampToValueAtTime(45, t + 0.1);
}
const snare = (v, t, gain = 0.4) => {
  v.burst(t, 0.16, gain, "bandpass", 1900, 0.9);
  v.ping("triangle", 190, t, 0.08, gain * 0.6);
};
const clap = (v, t, gain = 0.4) => {
  for (const d of [0, 0.011, 0.023]) v.burst(t + d, d ? 0.03 : 0.14, gain, "bandpass", 1400, 1.4);
};
const hat = (v, t, gain = 0.12) => v.burst(t, 0.045, gain, "highpass", 8000, 0.7);
const crash = (v, t, gain = 0.3) => v.burst(t, 1.4, gain, "highpass", 5200, 0.5);
const tom = (v, t, pitch, gain = 0.6) => {
  const osc = v.tone("sine", pitch * 1.6, t, 0.28, gain);
  osc.frequency.exponentialRampToValueAtTime(pitch, t + 0.12);
};

// ------------------------------------------------------------ the hero microphone

export function music(v, t) {
  const beat = 60 / 116;
  const bars = [
    { bass: 38, chord: [62, 65, 69, 72] },
    { bass: 43, chord: [62, 65, 67, 71] },
    { bass: 46, chord: [62, 65, 69, 70] },
    { bass: 45, chord: [61, 64, 67, 69] },
  ];
  bars.forEach(({ bass, chord }, bar) => {
    const start = t + bar * 4 * beat;
    for (let i = 0; i < 4; i++) {
      kick(v, start + i * beat, 0.85);
      hat(v, start + (i + 0.5) * beat, 0.16);
      if (i % 2) snare(v, start + i * beat, 0.3);
    }
    [0, 0.75, 1.5, 2, 2.75, 3.5].forEach((at, i) => {
      v.tone("sawtooth", hz(bass + (i % 3 === 2 ? 12 : 0)), start + at * beat, beat * 0.42, 0.42, v.filter("lowpass", 520, 4));
    });
    for (const at of [0.5, 1.75, 3]) {
      const filter = v.filter("lowpass", 2400, 1);
      for (const note of chord) v.tone("square", hz(note), start + at * beat, beat * 0.3, 0.055, filter);
    }
  });
  return 16 * beat;
}

/** Film trailer hits. */
export function video(v, t) {
  [[0, 34], [1.7, 33]].forEach(([at, note], i) => {
    const start = t + at;
    const length = i ? 2.6 : 1.5;
    const filter = v.filter("lowpass", 160, 3);
    filter.frequency.setValueAtTime(160, start);
    filter.frequency.linearRampToValueAtTime(1500, start + 0.25);
    filter.frequency.exponentialRampToValueAtTime(180, start + length);
    for (const [ratio, detune] of [[1, -9], [1, 8], [2, -6], [2, 7], [3, 4]]) {
      v.tone("sawtooth", hz(note) * ratio, start, length, 0.17, filter, 0.05).detune.value = detune;
    }
    const sub = v.tone("sine", 95, start, 1.3, 0.75);
    sub.frequency.exponentialRampToValueAtTime(33, start + 1);
    v.noise(start, 0.5, 0.5, "lowpass", 900);
  });
  return 4.3;
}

export function game(v, t) {
  const step = 0.1;
  const lead = [74, 0, 69, 74, 77, 0, 76, 74, 72, 0, 76, 79, 81, 0, 79, 76, 77, 76, 74, 0, 69, 0, 74, 77, 79, 81, 0, 84, 81, 0, 86, 0];
  const bass = [38, 38, 45, 38, 36, 36, 43, 36, 41, 41, 48, 41, 43, 43, 45, 45];
  for (let round = 0; round < 2; round++) {
    const start = t + round * lead.length * step;
    lead.forEach((note, i) => note && v.tone("square", hz(note), start + i * step, step * 0.9, 0.16));
    bass.forEach((note, i) => v.tone("triangle", hz(note + 12), start + i * 2 * step, step * 1.6, 0.5));
    for (let i = 4; i < lead.length; i += 8) hat(v, start + i * step, 0.22);
  }
  return 2 * lead.length * step;
}

export function airhorn(v, t) {
  for (const [at, length] of [[0, 0.1], [0.14, 0.1], [0.28, 0.1], [0.46, 1.1]]) {
    const start = t + at;
    const filter = v.filter("bandpass", 1150, 0.6);
    for (const [pitch, gain] of [[466, 0.36], [554, 0.3], [698, 0.22]]) {
      const osc = v.tone("sawtooth", pitch * 0.86, start, length, gain, filter, 0.008);
      osc.frequency.exponentialRampToValueAtTime(pitch, start + 0.035);
      osc.frequency.setValueAtTime(pitch, start + length * 0.8);
      osc.frequency.linearRampToValueAtTime(pitch * 0.96, start + length);
    }
  }
  return 1.65;
}

export function quack(v, t) {
  for (const [at, length, pitch] of [[0, 0.13, 250], [0.2, 0.13, 235], [0.42, 0.24, 262]]) {
    const start = t + at;
    for (const [from, to, q, gain] of [[1250, 820, 6, 1], [2500, 2100, 9, 0.6]]) {
      const filter = v.filter("bandpass", from, q);
      filter.frequency.setValueAtTime(from, start);
      filter.frequency.exponentialRampToValueAtTime(to, start + length);
      const osc = v.tone("sawtooth", pitch, start, length, gain, filter, 0.012);
      osc.frequency.exponentialRampToValueAtTime(pitch * 0.74, start + length);
    }
  }
  return 0.75;
}

const VOWELS = { a: [760, 1200, 2500], e: [520, 1800, 2500], i: [300, 2250, 2950], o: [520, 880, 2450], u: [330, 820, 2250] };

/** A vowel sung at `pitch` Hz: the building block of every voice here. */
function vowel(v, t, length, letter, pitch, gain = 1, glide = 0.94) {
  VOWELS[letter].forEach((formant, n) => {
    const filter = v.filter("bandpass", formant, 7 + n * 2);
    const osc = v.tone("sawtooth", pitch, t, length, [1.5, 0.9, 0.4][n] * gain, filter, 0.02);
    osc.frequency.linearRampToValueAtTime(pitch * glide, t + length);
  });
}

/** Somebody talking, without saying anything. */
export function voice(v, t) {
  let at = 0;
  [["a", 1], ["o", 1.06], ["i", 1.02], ["e", 0.94], ["a", 1.1], ["u", 0.98], ["o", 0.92], ["e", 1.05], ["a", 1.3]].forEach(([letter, pitch], i, all) => {
    const last = i === all.length - 1;
    const length = last ? 0.3 : 0.11 + (i % 3) * 0.035;
    vowel(v, t + at, length, letter, 128 * pitch, 1, last ? 1.3 : 0.94);
    if (i % 2) v.noise(t + at - 0.02, 0.04, 0.12, "bandpass", 3200);
    at += length + (i === 4 ? 0.16 : 0.025);
  });
  return at + 0.1;
}

// ------------------------------------------------------------ soundboard

export function applause(v, t) {
  const length = 4.2;
  v.noise(t, length, 0.18, "bandpass", 2200, 0.5, v.out, 0.6, 1.6);
  for (let i = 0; i < 150; i++) {
    const at = Math.pow(Math.random(), 1.4) * (length - 0.4);
    const swell = Math.min(1, at / 0.5) * (1 - at / length);
    v.burst(t + at, rand(0.02, 0.05), 0.5 * swell + 0.05, "bandpass", rand(900, 2600), rand(0.8, 2));
  }
  return length;
}

export function drumRoll(v, t) {
  let at = 0;
  let i = 0;
  while (at < 2.3) {
    const swell = 0.12 + 0.3 * (at / 2.3);
    v.burst(t + at, 0.07, swell * (i % 2 ? 0.8 : 1), "bandpass", 2100, 0.9);
    at += Math.max(0.045, 0.085 - at * 0.018);
    i++;
  }
  kick(v, t + 2.35, 1);
  snare(v, t + 2.35, 0.6);
  crash(v, t + 2.35, 0.45);
  return 3.6;
}

export function sadTrombone(v, t) {
  let at = 0;
  [[55, 0.42], [54, 0.42], [53, 0.42], [52, 1.5]].forEach(([note, length], i) => {
    const start = t + at;
    const wah = v.filter("lowpass", 400, 6);
    wah.frequency.setValueAtTime(380, start);
    wah.frequency.linearRampToValueAtTime(1300, start + 0.12);
    wah.frequency.linearRampToValueAtTime(600, start + length);
    const osc = v.tone("sawtooth", hz(note), start, length, 0.5, wah, 0.03);
    if (i === 3) {
      const lfo = v.context.createOscillator?.();
      if (lfo) {
        const depth = v.context.createGain();
        lfo.frequency.value = 5.5;
        depth.gain.setValueAtTime(0, start);
        depth.gain.linearRampToValueAtTime(14, start + 0.5);
        lfo.connect(depth).connect(osc.detune);
        lfo.start(start);
        lfo.stop(start + length);
        v.sources.push(lfo);
      }
      osc.frequency.linearRampToValueAtTime(hz(note) * 0.97, start + length);
    }
    at += length + 0.05;
  });
  return at + 0.1;
}

export function crickets(v, t) {
  const length = 4;
  for (const [offset, pitch, pan] of [[0, 4700, 0], [0.23, 4300, 0.5]]) {
    for (let at = offset; at < length - 0.3; at += rand(0.55, 0.75)) {
      for (let k = 0; k < 3; k++) {
        const start = t + at + k * 0.045;
        v.ping("sine", pitch, start, 0.035, 0.14 + pan * 0.02);
      }
    }
  }
  return length;
}

export function evilLaugh(v, t) {
  vowel(v, t, 0.35, "u", 115, 1.1, 1.25);  // "mu"
  vowel(v, t + 0.3, 0.3, "a", 150, 1.2, 1.1);
  let at = 0.75;
  for (let i = 0; i < 6; i++) {
    v.noise(t + at, 0.05, 0.25, "bandpass", 1800, 0.7);  // "h"
    vowel(v, t + at + 0.04, 0.13, "a", 190 - i * 9, 1.1, 0.9);
    at += 0.21;
  }
  vowel(v, t + at + 0.05, 0.9, "a", 165, 1.2, 0.7);
  return at + 1.05;
}

export function explosion(v, t) {
  const rumble = v.noise(t, 3.2, 1.1, "lowpass", 1400, 0.6, v.out, 0.005, 2.6);
  rumble.frequency.setValueAtTime(1400, t);
  rumble.frequency.exponentialRampToValueAtTime(110, t + 2.4);
  const sub = v.tone("sine", 70, t, 2, 0.9, v.out, 0.005, 1.5);
  sub.frequency.exponentialRampToValueAtTime(28, t + 1.6);
  for (let i = 0; i < 26; i++) v.burst(t + rand(0.3, 2.6), rand(0.02, 0.06), rand(0.05, 0.22), "bandpass", rand(600, 3500), 1);
  return 3.3;
}

export function ding(v, t) {
  for (const [ratio, gain, decay] of [[1, 0.45, 1.4], [2.01, 0.2, 0.9], [2.76, 0.16, 0.7], [5.4, 0.08, 0.4]]) {
    v.ping("sine", 1318 * ratio, t, decay, gain);
  }
  return 1.4;
}

export function fanfare(v, t) {
  const brass = (note, start, length, gain = 0.32) => {
    const filter = v.filter("lowpass", 900, 1.5);
    filter.frequency.setValueAtTime(700, start);
    filter.frequency.linearRampToValueAtTime(2600, start + 0.07);
    filter.frequency.linearRampToValueAtTime(1500, start + length);
    for (const detune of [-7, 6]) v.tone("sawtooth", hz(note), start, length, gain, filter, 0.025).detune.value = detune;
  };
  [[67, 0, 0.16], [72, 0.18, 0.16], [76, 0.36, 0.16], [79, 0.54, 0.5], [76, 1.1, 0.16], [79, 1.28, 1.4]].forEach(([note, at, length]) => {
    brass(note, t + at, length);
    brass(note - 12, t + at, length, 0.18);
  });
  for (let i = 0; i < 9; i++) snare(v, t + i * 0.06, 0.08 + i * 0.02);
  crash(v, t + 1.28, 0.3);
  kick(v, t + 1.28, 0.8);
  return 2.9;
}

// ------------------------------------------------------------ the app window

/** Air rushing past; `pan` goes from where the window is to where it goes. */
export function whoosh(from, to, length = 0.5) {
  return (v, t) => {
    const filter = v.noise(t, length, 0.9, "bandpass", 400, 1.2, v.out, length * 0.45, length * 0.5);
    filter.frequency.setValueAtTime(350, t);
    filter.frequency.exponentialRampToValueAtTime(2600, t + length * 0.55);
    filter.frequency.exponentialRampToValueAtTime(700, t + length);
    v.panner.pan.setValueAtTime(from, t);
    v.panner.pan.linearRampToValueAtTime(to, t + length);
    return length;
  };
}

/** Glass cracking under pressure. */
export function crack(v, t) {
  for (let i = 0; i < 5; i++) {
    const at = t + rand(0, 0.07);
    v.burst(at, rand(0.012, 0.03), rand(0.4, 0.8), "bandpass", rand(2500, 6000), 2.5);
  }
  v.ping("sine", rand(2800, 3600), t, 0.05, 0.15);
  return 0.2;
}

/** A window breaking into pieces. */
export function shatter(v, t) {
  kick(v, t, 0.7);
  v.burst(t, 0.35, 0.9, "highpass", 2600, 0.6);
  v.burst(t, 0.12, 0.6, "bandpass", 1400, 0.8);
  for (let i = 0; i < 34; i++) {
    const at = t + 0.02 + Math.pow(Math.random(), 1.6) * 0.9;
    v.ping("sine", rand(2200, 7200), at, rand(0.08, 0.35), rand(0.04, 0.12));
    if (i % 3 === 0) v.burst(at, 0.03, 0.2, "highpass", 4000, 1);
  }
  return 1.2;
}

/** Something popping up. */
export function pop(v, t) {
  const osc = v.ping("sine", 320, t, 0.18, 0.55);
  osc.frequency.exponentialRampToValueAtTime(980, t + 0.07);
  v.burst(t, 0.025, 0.2, "bandpass", 3000, 1);
  return 0.25;
}

/** A window landing back in its place. */
export function thud(v, t) {
  const osc = v.ping("sine", 160, t, 0.16, 0.5);
  osc.frequency.exponentialRampToValueAtTime(70, t + 0.12);
  return 0.2;
}

// ------------------------------------------------------------ apps in the demo

/** The intro of a video channel. */
export function jingle(v, t) {
  [67, 71, 74, 79].forEach((note, i) => v.ping("square", hz(note), t + i * 0.09, 0.3, 0.12, v.filter("lowpass", 3000)));
  v.ping("sine", hz(91), t + 0.36, 0.6, 0.12);
  return 0.9;
}

/** Somebody joins the voice channel. */
export function join(v, t) {
  v.ping("sine", hz(76), t, 0.25, 0.3);
  v.ping("sine", hz(81), t + 0.1, 0.4, 0.3);
  return 0.5;
}

/** Fallback when the browser has no voices: talking without words, for about `seconds`. */
export function talk(seconds, pitch = 1) {
  const letters = Object.keys(VOWELS);
  return (v, t) => {
    let at = 0;
    let i = 0;
    while (at < seconds) {
      const length = 0.09 + ((i * 7) % 5) * 0.025;
      const last = at + length >= seconds;
      vowel(v, t + at, length, letters[(i * 3) % letters.length], 128 * pitch * (1 + 0.08 * Math.sin(i * 1.7)), 1, last ? 1.25 : 0.94);
      if (i % 2) v.noise(t + at - 0.02, 0.04, 0.12, "bandpass", 3200);
      at += length + (i % 6 === 5 ? 0.14 : 0.025);
      i++;
    }
    return at + 0.1;
  };
}

const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function midi(name) {
  const m = /^([A-G])([#b]?)(\d)$/.exec(name);
  if (!m) throw new Error(`Not a note: ${name}`);
  return 12 * (Number(m[3]) + 1) + NOTE[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
}

/** "E5 B4/.5 r/.5" -> notes with start and length in beats (default 1). */
function parse(line) {
  let at = 0;
  const notes = [];
  for (const token of line.trim().split(/\s+/)) {
    const [name, length = "1"] = token.split("/");
    const beats = Number(length);
    if (name !== "r") notes.push({ at, beats, notes: name.split("+").map(midi) });
    at += beats;
  }
  return { notes, beats: at };
}

const INSTRUMENTS = {
  chip: (v, note, t, length) => v.tone("square", hz(note), t, length * 0.9, 0.15),
  pluck: (v, note, t, length) => {
    const filter = v.filter("lowpass", 3200, 2);
    filter.frequency.setValueAtTime(3200, t);
    filter.frequency.exponentialRampToValueAtTime(700, t + length);
    for (const detune of [-8, 8]) v.tone("sawtooth", hz(note), t, length * 0.95, 0.13, filter).detune.value = detune;
  },
  strings: (v, note, t, length) => {
    const filter = v.filter("lowpass", 2600, 0.8);
    for (const detune of [-10, 0, 10]) v.tone("sawtooth", hz(note), t, length * 0.92, 0.075, filter, 0.03).detune.value = detune;
  },
  pizzicato: (v, note, t, length) => {
    const filter = v.filter("lowpass", 2200, 1);
    v.ping("sawtooth", hz(note), t, Math.min(0.4, length * 1.6), 0.24, filter);
  },
  keys: (v, note, t, length) => {
    v.ping("sine", hz(note), t, length * 2.2 + 0.3, 0.3);
    v.ping("triangle", hz(note) * 2, t, length + 0.2, 0.06);
  },
  bass: (v, note, t, length) => {
    v.tone("triangle", hz(note), t, length * 0.85, 0.5);
    v.tone("sawtooth", hz(note), t, length * 0.85, 0.12, v.filter("lowpass", 500, 2));
  },
  sub: (v, note, t, length) => v.tone("sine", hz(note), t, length * 0.9, 0.55),
  pad: (v, note, t, length) => v.tone("triangle", hz(note), t, length, 0.05, v.out, 0.05, 0.2),
};

const DRUMS = {
  chip(v, t, beat, beats) {
    for (let i = 0; i < beats; i++) {
      if (i % 2 === 0) kick(v, t + i * beat, 0.7);
      else v.burst(t + i * beat, 0.09, 0.35, "highpass", 1800, 0.6);
      hat(v, t + (i + 0.5) * beat, 0.1);
    }
  },
  pop(v, t, beat, beats) {
    for (let i = 0; i < beats; i++) {
      kick(v, t + i * beat, 0.8);
      if (i % 2) clap(v, t + i * beat, 0.35);
      hat(v, t + (i + 0.5) * beat, 0.14);
    }
  },
  epic(v, t, beat, beats) {
    crash(v, t + 8 * beat, 0.35);
    for (let i = 0; i < beats; i++) {
      kick(v, t + i * beat, 0.9);
      if (i % 2) snare(v, t + i * beat, 0.35);
      if (i >= 12) tom(v, t + (i + 0.5) * beat, 110 - (i - 12) * 12, 0.5);
    }
  },
  dance(v, t, beat, beats) {
    for (let i = 0; i < beats; i++) {
      kick(v, t + i * beat, 0.85);
      hat(v, t + (i + 0.5) * beat, 0.2);
      if (i % 2) snare(v, t + i * beat, 0.25);
    }
  },
  lofi(v, t, beat, beats) {
    for (let i = 2; i < beats; i += 6) kick(v, t + i * beat, 0.55);
    for (let i = 5; i < beats; i += 6) v.burst(t + i * beat, 0.08, 0.16, "bandpass", 1600, 1.2);
    for (let i = 0; i < beats; i += 2) hat(v, t + i * beat, 0.05);
    for (let i = 0; i < beats * 1.2; i++) v.burst(t + rand(0, beats * beat), 0.01, rand(0.02, 0.07), "highpass", 3000, 1);
  },
};

/** Builds a playable song: melody, bass, optional chords and drums. */
function song({ bpm, lead, bass, chords, drums, swing = 0 }) {
  return (v, t) => {
    const beat = 60 / bpm;
    let beats = 0;
    for (const [instrument, line] of [lead, bass, chords].filter(Boolean)) {
      const parsed = parse(line);
      beats = Math.max(beats, parsed.beats);
      for (const { at, beats: length, notes } of parsed.notes) {
        const offset = swing && at % 1 === 0.5 ? swing * beat : 0;
        for (const note of notes) INSTRUMENTS[instrument](v, note, t + at * beat + offset, length * beat);
      }
    }
    DRUMS[drums](v, t, beat, beats);
    return beats * beat + 0.8;
  };
}

/** Songs everybody knows that belong to everybody. */
export const SONGS = [
  {
    title: "Korobeiniki",
    about: { en: "a Russian folk song", de: "ein russisches Volkslied" },
    play: song({
      bpm: 150, drums: "chip",
      lead: ["chip", "E5 B4/.5 C5/.5 D5 C5/.5 B4/.5 A4 A4/.5 C5/.5 E5 D5/.5 C5/.5 B4/1.5 C5/.5 D5 E5 C5 A4 A4/2"],
      bass: ["bass", "A2/.5 A3/.5 A2/.5 A3/.5 A2/.5 A3/.5 A2/.5 A3/.5 A2/.5 A3/.5 A2/.5 A3/.5 A2/.5 A3/.5 A2/.5 A3/.5 " +
        "E2/.5 E3/.5 E2/.5 E3/.5 E2/.5 E3/.5 E2/.5 E3/.5 A2/.5 A3/.5 A2/.5 A3/.5 A2/2"],
    }),
  },
  {
    title: "Ode to Joy",
    about: { en: "Beethoven, 9th symphony", de: "Beethoven, 9. Sinfonie" },
    play: song({
      bpm: 116, drums: "pop",
      lead: ["pluck", "F#5 F#5 G5 A5 A5 G5 F#5 E5 D5 D5 E5 F#5 F#5/1.5 E5/.5 E5/2"],
      bass: ["sub", "D2/2 D2/2 A1/2 A1/2 D2/2 D2/2 A1/2 A1/2"],
      chords: ["pad", "D4+F#4+A4/4 C#4+E4+A4/4 D4+F#4+A4/4 C#4+E4+A4/4"],
    }),
  },
  {
    title: "In the Hall of the Mountain King",
    about: { en: "Edvard Grieg", de: "Edvard Grieg" },
    play: song({
      bpm: 138, drums: "epic",
      lead: ["pizzicato", "B4/.5 C#5/.5 D5/.5 E5/.5 F#5/.5 D5/.5 F#5 F5/.5 C#5/.5 F5 E5/.5 C5/.5 E5 " +
        "B4/.5 C#5/.5 D5/.5 E5/.5 F#5/.5 D5/.5 F#5/.5 B5/.5 A5/.5 F#5/.5 D5/.5 F#5/.5 A5/2"],
      bass: ["bass", "B1 F#2 B1 F#2 C#2 C#2 C2 C2 B1 F#2 B1 F#2 D2 F#2 A1/2"],
    }),
  },
  {
    title: "Eine kleine Nachtmusik",
    about: { en: "Mozart", de: "Mozart" },
    play: song({
      bpm: 126, drums: "dance",
      lead: ["strings", "G5 r/.5 D5/.5 G5 r/.5 D5/.5 G5/.5 D5/.5 G5/.5 B5/.5 D6/2 C6 r/.5 A5/.5 C6 r/.5 A5/.5 C6/.5 A5/.5 F#5/.5 A5/.5 D5/2"],
      bass: ["bass", "G2/.5 G3/.5 G2/.5 G3/.5 G2/.5 G3/.5 G2/.5 G3/.5 G2/.5 G3/.5 G2/.5 G3/.5 G2/.5 G3/.5 G2/.5 G3/.5 " +
        "D2/.5 D3/.5 D2/.5 D3/.5 D2/.5 D3/.5 D2/.5 D3/.5 D2/.5 D3/.5 D2/.5 D3/.5 D2/2"],
    }),
  },
  {
    title: "Für Elise",
    about: { en: "Beethoven", de: "Beethoven" },
    play: song({
      bpm: 290, drums: "lofi",
      lead: ["keys", "E5 D#5 E5 D#5 E5 B4 D5 C5 A4/2 r C4 E4 A4 B4/2 r E4 G#4 B4 C5/2 r E4 E5 D#5 E5 D#5 E5 B4 D5 C5 A4/4"],
      bass: ["keys", "r/8 A2 E3 A3 r/3 E2 E3 G#3 r/3 A2 E3 A3 r/3 r/6 A2/4"],
    }),
  },
];
