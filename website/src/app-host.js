// Stands in for the native Somike app, so the real interface (src/app/ui) runs
// on the website. It answers the same messages as the WebView2 bridge of the
// C++ app, but plays everything on the speakers instead of mixing it into a
// microphone:
//   Spotify  a random song from a few that belong to everybody
//   Chrome   a short, silly video (speech synthesis of the browser)
//   Discord  a few seconds of a very basic voice call
// The soundboard works like in the app: synthesized sounds, files dropped onto
// the window, and free sounds searched live on Openverse.
//
// A classic script, loaded before app.js (build.mjs puts it there), because
// app.js looks for window.chrome.webview as soon as it runs.
(() => {
  "use strict";

  const params = new URLSearchParams(location.search);
  const lang = params.get("lang") === "de" ? "de" : "en";
  let sounds = null;
  const loaded = import(document.currentScript.dataset.sounds).then((module) => (sounds = module));

  // ------------------------------------------------------------ words

  const TEXT = {
    en: {
      song: (s) => `Spotify plays “${s.title}”, ${s.about.en}. Public domain.`,
      video: "Google Chrome: ",
      videos: [
        "Hey everyone, welcome back! Today I taught my rubber duck to join voice chats. It went... loud.",
        "Day 47 of explaining to my mom what a soundboard is. She now thinks I'm a DJ.",
        "My top three microphone tips. One: unmute. Two: unmute. Three: you know the rest.",
      ],
      calls: [
        [["nova", "Can you hear me?"], ["quackmaster", "Yeah. Wait, why is there music?"],
          ["nova", "That's Somike. It plays right into my mic."], ["quackmaster", "Okay, that's actually sick."]],
        [["quackmaster", "I'm back. Did I miss anything?"], ["nova", "No. But your mic is super loud."],
          ["quackmaster", "Better?"], ["nova", "Perfect."]],
      ],
    },
    de: {
      song: (s) => `Spotify spielt „${s.title}“, ${s.about.de}. Gemeinfrei.`,
      video: "Google Chrome: ",
      videos: [
        "Hey Leute, willkommen zurück! Heute habe ich meiner Quietscheente beigebracht, in Voice-Chats mitzureden. Es wurde ... laut.",
        "Tag 47: Ich erkläre meiner Mutter, was ein Soundboard ist. Sie hält mich jetzt für einen DJ.",
        "Meine drei besten Mikrofon-Tipps. Eins: Stummschaltung aus. Zwei: Stummschaltung aus. Drei: Ihr wisst Bescheid.",
      ],
      calls: [
        [["nova", "Hört ihr mich?"], ["quackmaster", "Ja. Warte, wieso läuft da Musik?"],
          ["nova", "Das ist Somike, das spielt direkt in mein Mikro."], ["quackmaster", "Okay, das ist echt krass."]],
        [["quackmaster", "Bin wieder da. Hab ich was verpasst?"], ["nova", "Nee. Aber dein Mikro ist mega laut."],
          ["quackmaster", "Besser?"], ["nova", "Perfekt."]],
      ],
    },
  }[lang];
  // The app itself speaks English, so its toasts do too.
  const TOAST = {
    refreshed: "App list refreshed",
    noLogs: "This is the website version: it has no log folder",
    noFolder: "This is the website version: your sounds stay in this browser tab",
    noMic: "This is the website version: it doesn't use your microphone",
    connected: "Connected. Somike is ready.",
    searchFailed: "Couldn't reach Openverse. Check your connection and try again.",
    tooLong: (name) => `“${name}” is longer than 5 minutes`,
    unreadable: (name) => `Couldn't read “${name}”. Is it an audio file?`,
    previewFailed: "This sound doesn't play in your browser",
  };

  // ------------------------------------------------------------ the bridge

  const listeners = new Set();
  // Answers arrive later, like from the real app.
  const toUi = (data) => setTimeout(() => { for (const listener of listeners) listener({ data }); }, 0);
  const toast = (text, tone = "info") => toUi({ type: "toast", text, tone });
  const caption = (text) => parent !== window && parent.postMessage({ somike: "caption", text }, location.origin);

  window.chrome = window.chrome || {};
  window.chrome.webview = {
    postMessage: (message) => handle(message),
    postMessageWithAdditionalObjects: (message, files) => handle(message, files),
    addEventListener: (type, listener) => type === "message" && listeners.add(listener),
    removeEventListener: (type, listener) => listeners.delete(listener),
  };

  // ------------------------------------------------------------ app audio

  const APPS = [
    { id: "spotify.exe", name: "Spotify" },
    { id: "chrome.exe", name: "Google Chrome" },
    { id: "discord.exe", name: "Discord" },
  ];
  const state = {
    view: "main",
    setup: { busy: false, message: "", error: false },
    mics: [
      { id: "mic-1", name: "Microphone (USB Headset)", isDefault: true },
      { id: "mic-2", name: "Microphone (Realtek(R) Audio)", isDefault: false },
    ],
    micId: "mic-1",
    micMutedInWindows: false,
    injector: { installed: true, enhancementsOff: false, needsUpdate: false, micInUse: true },
    sources: APPS.map(({ id, name }) => ({ id, name, running: true, active: false, iconKey: "" })),
    sourceId: "spotify.exe",
    live: { on: true, phase: "live", message: "" },  // live from the start: the demo is about hearing it
    level: 0,
    gain: 1,
    muteMic: false,
  };
  const pushState = () => toUi({ type: "state", state: JSON.parse(JSON.stringify(state)) });

  let playing = null;  // the app that makes sound: { id, voice?, speech?, level }
  let lastSong = -1;
  const pick = (list, not) => {
    let i;
    do i = Math.floor(Math.random() * list.length); while (list.length > 1 && i === not);
    return i;
  };

  function startApp(id) {
    stopApp();
    const app = { id, voice: null, speech: null, level: 0 };
    playing = app;
    state.sources.forEach((source) => (source.active = source.id === id));
    loaded.then(() => {
      if (playing !== app) return;
      if (id === "spotify.exe") {
        lastSong = pick(sounds.SONGS, lastSong);
        const song = sounds.SONGS[lastSong];
        app.voice = new sounds.Voice(song.play, { gain: state.gain });
        caption(TEXT.song(song));
      } else if (id === "chrome.exe") {
        const line = TEXT.videos[pick(TEXT.videos)];
        app.voice = new sounds.Voice(sounds.jingle, { gain: state.gain });
        setTimeout(() => playing === app && speak(app, [[null, line]], (_, text) => `${TEXT.video}“${text}”`), 750);
      } else {
        const call = TEXT.calls[pick(TEXT.calls)];
        app.voice = new sounds.Voice(sounds.join, { gain: state.gain });
        setTimeout(() => playing === app && speak(app, call, (who, text) => `Discord · ${who}: ${text}`), 450);
      }
      wake();
    });
    pushState();
  }

  function stopApp() {
    if (!playing) return;
    if (playing.voice) playing.voice.stop();
    if (playing.speech) {
      playing.speech.cancelled = true;
      if (window.speechSynthesis) speechSynthesis.cancel();
    }
    playing = null;
    for (const source of state.sources) source.active = false;
    caption("");
  }

  function finishApp() {
    stopApp();
    pushState();
  }

  // Speech synthesis of the browser, with a different voice per person.
  function voicesFor() {
    const all = window.speechSynthesis ? speechSynthesis.getVoices() : [];
    const own = all.filter((v) => v.lang.toLowerCase().startsWith(lang));
    const list = own.length ? own : all;
    // Natural voices sound far better where the browser has them.
    return list.slice().sort((a, b) => /natural|online/i.test(b.name) - /natural|online/i.test(a.name));
  }

  function speak(app, lines, describe) {
    const speech = { cancelled: false, words: 0 };
    app.speech = speech;
    const voices = voicesFor();
    const people = [...new Set(lines.map(([who]) => who))];
    let index = 0;
    const next = () => {
      if (speech.cancelled || playing !== app) return;
      if (index >= lines.length) return setTimeout(() => playing === app && finishApp(), 400);
      const [who, text] = lines[index++];
      caption(describe(who, text));
      const person = Math.max(0, people.indexOf(who));
      if (!voices.length) {
        // No speech synthesis: talk without words, the caption says it.
        const talk = sounds.talk(Math.min(6, Math.max(1.2, text.length * 0.055)), people.length > 1 ? [1.3, 0.8][person % 2] : 1);
        app.voice = new sounds.Voice(talk, { gain: state.gain });
        speech.words = 1;
        setTimeout(next, (sounds.lengthOf(talk) + 0.3) * 1000);
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang === "de" ? "de-DE" : "en-US";
      utterance.voice = voices[person % voices.length];
      utterance.pitch = people.length > 1 ? [1.25, 0.75][person % 2] : 1.05;
      utterance.rate = 1.05;
      utterance.volume = Math.min(1, state.gain);
      utterance.onboundary = () => { speech.words = 1; };
      utterance.onstart = () => { speech.words = 1; };
      utterance.onend = () => setTimeout(next, 250);
      utterance.onerror = () => setTimeout(next, 250);
      speechSynthesis.speak(utterance);
    };
    // Some browsers fill the voice list a moment later.
    if (!voices.length && window.speechSynthesis && !speak.waited) {
      speak.waited = true;
      setTimeout(() => speak(app, lines, describe), 300);
      return;
    }
    next();
  }
  if (window.speechSynthesis) speechSynthesis.getVoices();  // starts loading the voices

  function selectSource(id) {
    if (!state.sources.some((s) => s.id === id)) return;
    state.sourceId = id;
    if (state.live.on) state.live.phase = "live";
    startApp(id);  // in the demo a click also starts the app: a new song, video or call
  }

  function toggleLive() {
    if (!state.injector.installed) return;
    state.live.on = !state.live.on;
    state.live.phase = state.live.on ? "live" : "off";
    pushState();
  }

  function setGain(value) {
    state.gain = Math.max(0, Math.min(2, Number(value) || 0));
    if (playing && playing.voice) playing.voice.setGain(state.gain);
  }

  // ------------------------------------------------------------ soundboard

  const COLORS = ["#8b5cf6", "#ec4899", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#06b6d4", "#3b82f6", "#a855f7", "#ef4444"];
  const BOARD = [
    ["Air horn", "📯", "#ec4899", "airhorn", { vk: 0x61, mods: 0, label: "Num 1" }],
    ["Applause", "👏", "#22c55e", "applause", { vk: 0x62, mods: 0, label: "Num 2" }],
    ["Drum roll", "🥁", "#f97316", "drumRoll", { vk: 0x31, mods: 3, label: "Ctrl+Alt+1" }],
    ["Sad trombone", "🎺", "#eab308", "sadTrombone", { vk: 0x63, mods: 0, label: "Num 3" }],
    ["Crickets", "🦗", "#14b8a6", "crickets", null],
    ["Evil laugh", "😂", "#a855f7", "evilLaugh", { vk: 0x7c, mods: 0, label: "F13" }],
    ["Explosion", "💥", "#ef4444", "explosion", null],
    ["Ding", "🔔", "#06b6d4", "ding", { vk: 0x44, mods: 3, label: "Ctrl+Alt+D" }],
    ["Victory fanfare", "🏆", "#3b82f6", "fanfare", null],
  ];
  const NO_KEY = { vk: 0, mods: 0, label: "" };
  let library = null;
  const audioOf = new Map();  // sound id -> { play } | { buffer } | { url }
  let nextId = 1;

  function makeLibrary() {
    library = {
      ready: true,
      settings: { micVolume: 0.8, monitor: true, monitorVolume: 0.5, stopHotkey: { vk: 0x13, mods: 0, label: "Pause" }, stopHotkeyFailed: false },
      sounds: BOARD.map(([name, emoji, color, sound, hotkey]) => {
        const id = `demo-${nextId++}`;
        audioOf.set(id, { play: sounds[sound] });
        return { id, name, emoji, color, volume: 1, durationMs: Math.round(sounds.lengthOf(sounds[sound]) * 1000),
          hotkey: hotkey || NO_KEY, hotkeyFailed: false, broken: false, credit: null };
      }),
    };
  }
  const pushLibrary = () => library && toUi({ type: "sb.library", library: JSON.parse(JSON.stringify(library)) });
  const findSound = (id) => library && library.sounds.find((s) => s.id === id);

  let board = null;  // the sound that plays: { id, voice?, element?, len, startedAt, loading }

  function pushPlaying() {
    const list = board && !board.loading ? [{ id: board.id, pos: Math.round(performance.now() - board.startedAt), len: Math.round(board.len * 1000) }] : [];
    toUi({ type: "sb.playing", playing: list, loading: board && board.loading ? [board.id] : [] });
  }

  // One sound at a time; pressing it again starts it over.
  function playSound(id) {
    const sound = findSound(id);
    const source = audioOf.get(id);
    if (!sound || !source || !sounds) return;
    stopSound(false);
    const gain = sound.volume * library.settings.micVolume;
    const now = { id, voice: null, element: null, len: sound.durationMs / 1000, startedAt: performance.now(), loading: false };
    board = now;
    if (source.play) {
      now.voice = new sounds.Voice(source.play, { gain });
    } else if (source.buffer) {
      now.voice = new sounds.Voice((v, t) => v.buffer(source.buffer, t), { gain });
    } else {
      // Sounds from Openverse are streamed: other sites don't allow reading their audio.
      const element = new Audio(source.url);
      element.volume = Math.min(1, gain);
      now.element = element;
      now.loading = true;
      element.addEventListener("playing", () => {
        if (board !== now || !now.loading) return;
        now.loading = false;
        now.startedAt = performance.now();
        if (Number.isFinite(element.duration)) now.len = element.duration;
        pushPlaying();
      });
      element.addEventListener("ended", () => board === now && stopSound());
      const failed = () => {
        if (board !== now) return;  // stopped or replaced meanwhile
        toast(TOAST.previewFailed, "err");
        stopSound();
      };
      element.addEventListener("error", failed);
      element.play().catch(failed);  // e.g. blocked by the browser: else it would load forever
    }
    pushPlaying();
    wake();
  }

  function stopSound(push = true) {
    if (board) {
      if (board.voice) board.voice.stop();
      if (board.element) board.element.pause();
      board = null;
    }
    if (push) pushPlaying();
  }

  function addSound(name, source, durationMs, credit = null) {
    const id = `demo-${nextId++}`;
    audioOf.set(id, source);
    library.sounds.push({ id, name, emoji: "", color: COLORS[library.sounds.length % COLORS.length], volume: 1, durationMs,
      hotkey: NO_KEY, hotkeyFailed: false, broken: false, credit });
    return id;
  }

  async function addFiles(files) {
    await loaded;
    let added = 0;
    let last = "";
    for (const file of files) {
      const name = file.name.replace(/\.[^.]+$/, "").replace(/_/g, " ").trim() || "Sound";
      try {
        const buffer = await sounds.audio().context.decodeAudioData(await file.arrayBuffer());
        if (buffer.duration > 300) {
          toast(TOAST.tooLong(name), "err");
          continue;
        }
        addSound(name, { buffer }, Math.round(buffer.duration * 1000));
        added++;
        last = name;
      } catch {
        toast(TOAST.unreadable(name), "err");
      }
    }
    if (added) {
      pushLibrary();
      toast(added === 1 ? `Added “${last}”` : `Added ${added} sounds`);
    }
  }

  function chooseFiles() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "audio/*,.mp3,.wav,.flac,.m4a,.aac,.wma,.ogg,.opus";
    input.multiple = true;
    input.addEventListener("change", () => input.files.length && addFiles([...input.files]));
    input.click();
  }

  // Free sounds: the same Openverse search as the app (Myinstants doesn't allow websites to ask).
  const catalog = new Map();  // Openverse id -> result
  const onlineState = new Map();
  let preview = null;  // { id, element }

  function setOnline(id, value) {
    onlineState.set(id, value);
    toUi({ type: "sb.online", id, state: value });
  }

  async function search(query, page) {
    const url = "https://api.openverse.org/v1/audio/?q=" + encodeURIComponent(query) +
      `&license=cc0,pdm&length=shortest&extension=mp3,wav,flac&mature=false&page_size=20&page=${page}`;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json();
      const items = (data.results || [])
        .filter((r) => ["cc0", "pdm"].includes(r.license) && /^https:\/\//.test(r.url || "") &&
          ["mp3", "wav", "flac"].includes(String(r.filetype).toLowerCase()) && !r.mature)
        .map((r) => {
          catalog.set(r.id, r);
          return {
            id: r.id, title: (r.title || "Untitled").slice(0, 120), creator: (r.creator || "").slice(0, 80), license: r.license,
            source: r.source, url: /^https:\/\//.test(r.foreign_landing_url || "") ? r.foreign_landing_url : "",
            durationMs: r.duration || 0, state: onlineState.get(r.id) || "idle",
          };
        });
      toUi({ type: "sb.results", query, page, pageCount: Math.min(data.page_count || 1, 12), total: data.result_count || 0, error: "", items });
    } catch {
      toUi({ type: "sb.results", query, page, pageCount: 0, total: 0, error: TOAST.searchFailed, items: [] });
    }
  }

  function togglePreview(id) {
    const wasThis = preview && preview.id === id;
    if (preview) {
      preview.element.pause();
      setOnline(preview.id, onlineState.get(preview.id) === "added" ? "added" : "idle");
      preview = null;
    }
    const item = catalog.get(id);
    if (wasThis || !item) return;
    const element = new Audio(item.url);
    element.volume = 0.8;
    preview = { id, element };
    const back = () => onlineState.get(id) === "added" ? "added" : "idle";
    setOnline(id, "loading");
    element.addEventListener("playing", () => preview && preview.id === id && setOnline(id, "previewing"));
    element.addEventListener("ended", () => {
      if (!preview || preview.id !== id) return;
      preview = null;
      setOnline(id, back());
    });
    const failed = () => {
      if (!preview || preview.id !== id) return;  // stopped or replaced meanwhile
      preview = null;
      setOnline(id, back());
      toast(TOAST.previewFailed, "err");
    };
    element.addEventListener("error", failed);
    element.play().catch(failed);
  }

  function addOnline(id) {
    const item = catalog.get(id);
    if (!item || onlineState.get(id) === "added") return;
    setOnline(id, "adding");
    const name = (item.title || "Sound").replace(/\.(wav|mp3|flac|ogg|aiff?)$/i, "").replace(/[_]+/g, " ").trim().slice(0, 60) || "Sound";
    addSound(name, { url: item.url }, item.duration || 0,
      { title: item.title || "", creator: item.creator || "", license: item.license, url: item.foreign_landing_url || "" });
    setTimeout(() => {
      setOnline(id, "added");
      pushLibrary();
      toast(`Added “${name}”`);
    }, 300);
  }

  function setHotkey({ id, vk, mods, label }) {
    const key = { vk, mods, label };
    if (vk) {
      for (const other of library.sounds) if (other.hotkey.vk === vk && other.hotkey.mods === mods) other.hotkey = NO_KEY;
      const stop = library.settings.stopHotkey;
      if (id && stop.vk === vk && stop.mods === mods) library.settings.stopHotkey = NO_KEY;
    }
    if (id) {
      const sound = findSound(id);
      if (sound) sound.hotkey = vk ? key : NO_KEY;
    } else {
      library.settings.stopHotkey = vk ? key : NO_KEY;
    }
  }

  // ------------------------------------------------------------ messages from the interface

  let capturing = false;

  function handle(m, files) {
    if (!m || typeof m.cmd !== "string") return;
    const sound = m.id && findSound(m.id);
    switch (m.cmd) {
      case "ready":
        pushState();
        loaded.then(() => {
          if (!library) makeLibrary();
          pushLibrary();
          pushPlaying();
        });
        return;
      case "selectSource": return selectSource(m.id);
      case "toggleLive": return toggleLive();
      case "setGain": return setGain(m.value);
      case "setMuteMic": state.muteMic = !!m.value; break;
      case "selectMic": state.micId = m.id; break;
      case "refresh": toast(TOAST.refreshed); return;
      case "openLogs": toast(TOAST.noLogs); return;
      case "uninstall":
        stopApp();
        Object.assign(state, { view: "setup", live: { on: false, phase: "off", message: "" } });
        state.injector.installed = false;
        break;
      case "setup":
      case "repair":
        state.setup = { busy: true, message: "Allow the Windows prompt. Sound pauses for a moment…", error: false };
        setTimeout(() => {
          state.setup = { busy: false, message: "", error: false };
          Object.assign(state.injector, { installed: true, enhancementsOff: false, needsUpdate: false });
          state.view = "main";
          pushState();
          toast(TOAST.connected);
        }, 1800);
        break;

      case "mic.ready": return pushVoice();
      case "mic.set": Object.assign(voice.settings, m.settings); return pushVoice();
      case "mic.recommended":
        Object.assign(voice.settings, { highPass: true, noiseSuppression: true, suppression: 1, gate: false, compressor: true, limiter: true });
        return pushVoice();
      case "mic.reset": voice.settings = { ...VOICE }; return pushVoice();
      case "mic.visible": return showVoice(!!m.value);
      case "mic.monitor":
        if (m.value) toast(TOAST.noMic);
        return pushVoice();  // the switch goes back to off

      case "sb.play": case "sb.test": return playSound(m.id);
      case "sb.stop": if (board && board.id === m.id) stopSound(); return;
      case "sb.stopAll": return stopSound();
      case "sb.import": return chooseFiles();
      case "sb.drop": if (files) addFiles([...files]); return;
      case "sb.capture": capturing = !!m.value; return;
      case "sb.openFolder": toast(TOAST.noFolder); return;
      case "sb.openLink":
        if (/^https:\/\//.test(m.url || "")) window.open(m.url, "_blank", "noopener");
        return;
      case "sb.search": search(String(m.query || ""), Number(m.page) || 1); return;
      case "sb.preview": return togglePreview(m.id);
      case "sb.add": return addOnline(m.id);
      case "sb.rename": if (sound) sound.name = String(m.value).slice(0, 60); return pushLibrary();
      case "sb.look": if (sound) Object.assign(sound, { emoji: m.emoji, color: m.color }); return pushLibrary();
      case "sb.volume":
        if (sound) sound.volume = m.value;
        if (board && board.id === m.id && board.voice) board.voice.setGain(m.value * library.settings.micVolume);
        return pushLibrary();
      case "sb.remove":
        if (board && board.id === m.id) stopSound();
        library.sounds = library.sounds.filter((s) => s.id !== m.id);
        audioOf.delete(m.id);
        return pushLibrary();
      case "sb.hotkey": setHotkey(m); return pushLibrary();
      case "sb.settings":
        for (const key of ["micVolume", "monitor", "monitorVolume"]) if (key in m) library.settings[key] = m[key];
        return pushLibrary();
      default: return;
    }
    pushState();
  }

  // ------------------------------------------------------------ my mic

  // The website never opens a microphone. The level of an imaginary speaker
  // reacts to the volume, noise suppression and the gate like in the app.
  const VOICE = { gainDb: 0, highPass: false, noiseSuppression: false, suppression: 1, gate: false, gateDb: -50, compressor: false, limiter: true };
  const voice = { settings: { ...VOICE }, level: -60, timer: 0 };

  function pushVoice() {
    // "Hear myself" stays off: there is nothing to hear.
    toUi({ type: "mic.state", settings: { ...voice.settings }, monitor: false, test: voice.timer ? "running" : "off" });
  }

  function showVoice(visible) {
    clearInterval(voice.timer);
    voice.timer = visible ? setInterval(tickVoice, 50) : 0;
    voice.level = -60;
    pushVoice();
  }

  function tickVoice() {
    const s = voice.settings;
    const t = performance.now() / 1000;
    const talking = t % 7 < 5 && Math.sin(t * 9) > -0.6;
    const raw = (talking ? -23 + 5 * Math.sin(t * 23) : s.noiseSuppression ? -75 : -48) + s.gainDb;
    voice.level = Math.max(raw, voice.level - 1);
    toUi({
      type: "mic.meter", live: true, effect: true, effectMissing: false, level: voice.level, output: voice.level,
      reduction: 0, speech: s.noiseSuppression ? (talking ? 0.95 : 0.05) : -1,
      gateOpen: !s.gate || voice.level >= s.gateDb, suppressing: s.noiseSuppression,
    });
  }

  // ------------------------------------------------------------ levels and endings

  let ticking = 0;
  function wake() {
    if (!ticking) ticking = setInterval(tick, 90);
  }

  function tick() {
    let busy = false;
    if (playing) {
      busy = true;
      let level = 0;
      if (playing.voice && playing.voice.playing) level = playing.voice.level() * 2.4;
      if (playing.speech && playing.speech.words) {
        level = Math.max(level, 0.12 + 0.35 * playing.speech.words * Math.random());
        playing.speech.words *= 0.8;
      }
      if (playing.voice && !playing.voice.playing && !playing.speech) finishApp();
      const live = state.live.on && state.live.phase === "live";
      const next = live && playing ? Math.min(1, level) : 0;
      if (next || state.level) {
        state.level = next;
        pushState();
      }
    } else if (state.level) {
      state.level = 0;
      pushState();
    }
    if (board) {
      busy = true;
      if (board.voice && !board.voice.playing) stopSound();
    }
    if (!busy) {
      clearInterval(ticking);
      ticking = 0;
    }
  }

  // ------------------------------------------------------------ hotkeys

  // Hotkeys of the app work everywhere: inside this window, and on the page
  // around it (window.js passes them on).
  function hotkey(e) {
    if (capturing || e.repeat || !running) return false;
    const mods = (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.shiftKey ? 4 : 0) | (e.metaKey ? 8 : 0);
    const vk = e.keyCode;
    if (vk === 0x4d && mods === 3) {
      toggleLive();
      return true;
    }
    if (!library) return false;
    const same = (key) => key && key.vk && key.vk === vk && key.mods === mods;
    if (same(library.settings.stopHotkey)) {
      stopSound();
      return true;
    }
    const sound = library.sounds.find((s) => same(s.hotkey));
    if (!sound) return false;
    playSound(sound.id);
    return true;
  }

  addEventListener("keydown", (e) => {
    const typing = e.target.closest && e.target.closest("input, textarea, select") && !e.ctrlKey && !e.altKey;
    if (!typing && hotkey(e)) e.preventDefault();
  });

  // ------------------------------------------------------------ the window around it (window.js)

  let running = true;
  window.somikeHost = {
    hotkey,
    /** The window was closed: everything stops, like quitting the app. */
    quit() {
      running = false;
      stopApp();
      stopSound();
      if (preview) togglePreview(preview.id);
      state.live = { on: false, phase: "off", message: "" };
      pushState();
    },
    /** The window is back: a fresh start that remembers the settings. */
    start() {
      running = true;
      state.live = { on: true, phase: "live", message: "" };
      pushState();
      pushLibrary();
    },
    tab: () => document.getElementById("app")?.dataset.tab || "mic",
    setTab(tab) {
      document.getElementById(tab === "sounds" ? "tab-sounds" : "tab-mic")?.click();
    },
  };

  // The browse sheet of the app names Myinstants, which the website can't search.
  document.addEventListener("DOMContentLoaded", () => {
    const note = document.querySelector(".sb-attrib");
    if (note) {
      note.innerHTML = 'Free sounds from <button type="button" class="link" data-link="https://freesound.org/">Freesound</button> and ' +
        '<button type="button" class="link" data-link="https://commons.wikimedia.org/">Wikimedia Commons</button>, found with ' +
        '<button type="button" class="link" data-link="https://openverse.org/">Openverse</button>. ▶ plays only for you.';
    }
  });
})();
