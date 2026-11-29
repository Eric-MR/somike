// Somike "My mic" tab: how your own voice sounds in every app. Talks to the
// native app with "mic.*" messages (src/app/app_state.h); the processing
// itself runs in Somike's audio effect (src/dsp/voice_chain.h).
// Without WebView2 a mock backend simulates someone talking, so the design can
// be previewed in a browser (tools/ui-dev/serve.mjs): add ?tab=voice and
// &mic=on|quiet|loud|gate|noaccess|missing to the URL.
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const bridge = window.chrome && window.chrome.webview;
  const query = new URLSearchParams(location.search);
  const notify = (text, tone = "info") => (typeof window.toast === "function" ? window.toast(text, tone) : console.log(text));

  // The meter shows peaks from -60 to 0 dBFS. Speech that peaks between
  // -18 and -6 dBFS is the usual target: loud and clear, with headroom.
  const METER_MIN = -60;
  const GOOD_MIN = -18;
  const GOOD_MAX = -6;
  const AUTO_TARGET = -9;        // peak level "Set it for me" aims at
  const AUTO_MS = 4000;
  const AUTO_MIN_SAMPLES = 10;   // half a second of speech
  const SPEECH_FLOOR = -50;      // quieter than this is not speech
  const ADVICE_WINDOW_MS = 4000;
  const PEAK_HOLD_MS = 1500;
  const GAIN_MIN = -24;
  const GAIN_MAX = 24;

  const vo = {
    settings: null,
    monitor: false,
    test: "off",
    app: null,          // last app state (app.js)
    meter: null,        // last level message
    visible: false,
    history: [],        // [{ t, level }] of the last few seconds
    peak: { level: METER_MIN, t: 0 },
    auto: null,         // { until, samples } while "Set it for me" listens
    pending: {},        // settings not sent yet (throttled sliders)
    sendTimer: 0,
  };

  // ------------------------------------------------------------------ transport
  function send(cmd, extra = {}) {
    const message = { cmd, ...extra };
    if (bridge) bridge.postMessage(message);
    else mock.handle(message);
  }

  function receive(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "mic.state") {
      vo.settings = m.settings;
      vo.monitor = m.monitor;
      vo.test = m.test;
      renderSettings();
      renderBanner();
      renderStatus();
    } else if (m.type === "mic.meter") {
      onMeter(m);
    }
  }

  // Sliders send while dragging, at most every 40 ms.
  function change(settings, now = true) {
    Object.assign(vo.pending, settings);
    clearTimeout(vo.sendTimer);
    const flush = () => {
      const pending = vo.pending;
      vo.pending = {};
      send("mic.set", { settings: pending });
    };
    if (now) flush();
    else vo.sendTimer = setTimeout(flush, 40);
  }

  // ------------------------------------------------------------------ helpers
  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const percentOf = (db) => clamp(((db - METER_MIN) / -METER_MIN) * 100, 0, 100);
  const formatGain = (db) => `${db > 0 ? "+" : db < 0 ? "−" : ""}${Math.abs(Math.round(db))} dB`;
  const formatDb = (db) => `${db < 0 ? "−" : ""}${Math.abs(Math.round(db))} dB`;
  const dragging = (slider) => slider.dataset.dragging === "true";

  // ------------------------------------------------------------------ settings
  function showGain(db) {
    const slider = $("vo-gain");
    slider.value = db;
    // Filled from the centre (0 dB) to the thumb.
    const at = ((db - GAIN_MIN) / (GAIN_MAX - GAIN_MIN)) * 100;
    slider.style.setProperty("--from", `${Math.min(50, at)}%`);
    slider.style.setProperty("--to", `${Math.max(50, at)}%`);
    slider.setAttribute("aria-valuetext", formatGain(db));
    setText($("vo-gain-out"), formatGain(db));
  }

  function showSlider(slider, output, value, text) {
    const min = Number(slider.min);
    const max = Number(slider.max);
    slider.value = value;
    slider.style.setProperty("--fill", `${clamp(((value - min) / (max - min)) * 100, 0, 100)}%`);
    slider.setAttribute("aria-valuetext", text);
    setText(output, text);
  }

  function showThreshold(db) {
    showSlider($("vo-threshold"), $("vo-threshold-out"), db, formatDb(db));
    $("vo-gate-mark").style.left = `${percentOf(db)}%`;
  }

  function showStrength(percent) {
    showSlider($("vo-strength"), $("vo-strength-out"), percent, `${percent}%`);
  }

  function renderSettings() {
    const s = vo.settings;
    if (!s) return;
    if (!dragging($("vo-gain"))) showGain(s.gainDb);
    if (!dragging($("vo-strength"))) showStrength(Math.round(s.suppression * 100));
    if (!dragging($("vo-threshold"))) showThreshold(s.gateDb);
    for (const input of document.querySelectorAll("#voice [data-setting]")) {
      input.checked = !!s[input.dataset.setting];
    }
    $("vo-ns-more").hidden = !s.noiseSuppression;
    $("vo-gate-more").hidden = !s.gate;
    $("vo-gate-mark").hidden = !s.gate;
    $("vo-monitor").checked = vo.monitor;
  }

  // ------------------------------------------------------------------ problems
  // The most important reason why the settings or the meter do not work.
  function currentProblem() {
    const app = vo.app;
    if (app && app.injector.enhancementsOff) {
      return { text: "Windows turned off audio enhancements for this mic, so these settings do nothing.",
        button: app.setup.busy ? "Repairing…" : "Repair", cmd: "repair", busy: app.setup.busy };
    }
    if (app && app.micMutedInWindows) return { text: "Your microphone is muted in Windows, so nobody hears you." };
    if (vo.test === "noaccess") {
      return { text: "Windows blocks microphone access for desktop apps, so Somike can't show your level.",
        button: "Open settings", cmd: "mic.openPrivacy" };
    }
    if (vo.test === "failed") {
      return { text: "Can't open the microphone for the level. Maybe it was unplugged, or another program uses it exclusively." };
    }
    if (vo.meter && vo.meter.effectMissing) {
      return { text: "Somike's audio effect doesn't answer on this mic, so these settings may do nothing. Repair reconnects it.",
        button: app && app.setup.busy ? "Repairing…" : "Repair", cmd: "repair", busy: !!(app && app.setup.busy) };
    }
    return null;
  }

  function renderBanner() {
    const problem = currentProblem();
    $("vo-banner").hidden = !problem;
    if (!problem) return;
    setText($("vo-banner-text"), problem.text);
    const button = $("vo-banner-btn");
    button.hidden = !problem.button;
    button.disabled = !!problem.busy;
    button.dataset.cmd = problem.cmd || "";
    setText(button, problem.button || "");
  }

  // ------------------------------------------------------------------ meter
  function onMeter(m) {
    const now = performance.now();
    vo.meter = m;
    const level = m.live ? m.level : -100;
    if (m.live) vo.history.push({ t: now, level });
    while (vo.history.length && now - vo.history[0].t > ADVICE_WINDOW_MS) vo.history.shift();
    if (level >= vo.peak.level || now - vo.peak.t > PEAK_HOLD_MS) vo.peak = { level, t: now };

    const meter = $("vo-meter");
    meter.style.setProperty("--level", `${percentOf(level)}%`);
    meter.style.setProperty("--peak", `${percentOf(vo.peak.level)}%`);
    meter.dataset.peak = String(vo.peak.level > METER_MIN);
    meter.dataset.muted = String(!m.gateOpen);
    meter.setAttribute("aria-valuenow", String(Math.round(clamp(level, METER_MIN, 0))));
    if (vo.auto) collectAuto(m.live && m.effect ? level : -100);
    renderStatus();
    renderAdvice();
    renderBanner();
  }

  function resetMeter() {
    vo.meter = null;
    vo.history = [];
    vo.peak = { level: METER_MIN, t: 0 };
    const meter = $("vo-meter");
    meter.style.setProperty("--level", "0%");
    meter.style.setProperty("--peak", "0%");
    meter.dataset.peak = "false";
    meter.dataset.muted = "false";
    if (vo.auto) finishAuto(true);
    renderStatus();
    renderAdvice();
    renderBanner();
  }

  function renderStatus() {
    const m = vo.meter;
    let tone = "idle";
    let text = "Listening";
    if (vo.test === "noaccess" || vo.test === "failed") {
      tone = "err";
      text = "No signal";
    } else if (m && m.live) {
      const talking = m.speech >= 0 ? m.speech > 0.6 && m.level > SPEECH_FLOOR : m.level > -40;
      if (!m.gateOpen) text = "Muted by the gate";
      else if (m.level > -3) { tone = "warn"; text = "Too loud"; }
      else if (talking) { tone = "ok"; text = "Speaking"; }
      else text = "Quiet";
    } else {
      text = "Opening mic…";
    }
    $("vo-status").dataset.tone = tone;
    setText($("vo-status-text"), text);
  }

  // Based on the loudest moment of the last seconds, so it does not flicker
  // between words.
  function renderAdvice() {
    const el = $("vo-advice");
    let tone = "idle";
    let text = "Say something at your normal volume.";
    if (vo.auto) {
      text = "Speak normally, like in a voice chat…";
    } else if (vo.history.length) {
      const loudest = Math.max(...vo.history.map((h) => h.level));
      if (loudest > GOOD_MAX + 3) { tone = "warn"; text = "Very loud. Turn the volume down a little."; }
      else if (loudest >= GOOD_MIN) { tone = "ok"; text = "Sounds good. Others hear you well."; }
      else if (loudest > -32) text = "A bit quiet. Turn the volume up a little.";
      else if (loudest > SPEECH_FLOOR) text = "You're very quiet. Turn the volume up.";
    }
    el.dataset.tone = tone;
    setText(el, text);
  }

  // ------------------------------------------------------------------ "Set it for me"
  function startAuto() {
    if (vo.auto) return finishAuto(true);
    // Without Somike's effect the volume changes nothing that can be measured.
    if (!vo.meter || !vo.meter.live || !vo.meter.effect || !vo.settings) {
      notify(vo.meter && vo.meter.effectMissing
        ? "This needs Somike's audio effect. Click Repair above first."
        : "The microphone isn't ready yet. Try again in a moment.", "err");
      return;
    }
    vo.auto = { until: performance.now() + AUTO_MS, samples: [], gain: vo.settings.gainDb };
    $("vo-gain").disabled = true;
    updateAutoButton();
    renderAdvice();
  }

  function updateAutoButton() {
    const button = $("vo-auto");
    button.classList.toggle("vo-listening", !!vo.auto);
    const left = vo.auto ? Math.max(1, Math.ceil((vo.auto.until - performance.now()) / 1000)) : 0;
    setText(button, vo.auto ? `Listening… ${left}` : "Set it for me");
  }

  function collectAuto(level) {
    if (level > SPEECH_FLOOR) vo.auto.samples.push(level);
    if (performance.now() >= vo.auto.until) finishAuto(false);
    else updateAutoButton();
  }

  function finishAuto(cancelled) {
    const { samples, gain } = vo.auto;
    vo.auto = null;
    $("vo-gain").disabled = false;
    updateAutoButton();
    if (!cancelled) {
      if (samples.length < AUTO_MIN_SAMPLES) {
        notify("I couldn't hear you. Check that the right microphone is selected, then try again.", "err");
      } else {
        // A high percentile instead of the maximum: one cough doesn't count.
        samples.sort((a, b) => a - b);
        const loud = samples[Math.floor((samples.length - 1) * 0.9)];
        const next = clamp(Math.round(gain + AUTO_TARGET - loud), GAIN_MIN, GAIN_MAX);
        showGain(next);
        change({ gainDb: next });
        vo.history = [];
        notify(next === gain ? "Your volume is already right." : `Volume set to ${formatGain(next)}.`);
      }
    }
    renderAdvice();
  }

  // ------------------------------------------------------------------ visibility
  // The native app opens the microphone only while this tab is on screen.
  function updateVisible() {
    const app = $("app");
    const visible = app.dataset.tab === "voice" && app.dataset.view === "main" && document.visibilityState === "visible";
    if (visible === vo.visible) return;
    vo.visible = visible;
    resetMeter();
    send("mic.visible", { value: visible });
  }

  // ------------------------------------------------------------------ events
  function bindSlider(slider, show, toSettings) {
    slider.addEventListener("input", () => {
      slider.dataset.dragging = "true";
      const value = Number(slider.value);
      show(value);
      change(toSettings(value), false);
    });
    slider.addEventListener("change", () => {
      delete slider.dataset.dragging;
      change(toSettings(Number(slider.value)));
    });
  }

  function bindEvents() {
    bindSlider($("vo-gain"), showGain, (gainDb) => ({ gainDb }));
    bindSlider($("vo-strength"), showStrength, (percent) => ({ suppression: percent / 100 }));
    bindSlider($("vo-threshold"), showThreshold, (gateDb) => ({ gateDb }));
    $("vo-gain").addEventListener("dblclick", () => {
      showGain(0);
      change({ gainDb: 0 });
    });
    for (const input of document.querySelectorAll("#voice [data-setting]")) {
      input.addEventListener("change", () => change({ [input.dataset.setting]: input.checked }));
    }
    $("vo-monitor").addEventListener("change", (e) => send("mic.monitor", { value: e.target.checked }));
    $("vo-auto").addEventListener("click", startAuto);
    $("vo-recommended").addEventListener("click", () => {
      send("mic.recommended");
      notify("Recommended settings are on. Your volume stays the same.");
    });
    $("vo-reset").addEventListener("click", () => {
      if (vo.auto) finishAuto(true);
      send("mic.reset");
      notify("Everything is back to the start.");
    });
    $("vo-banner-btn").addEventListener("click", (e) => {
      if (e.currentTarget.dataset.cmd) sendToApp(e.currentTarget.dataset.cmd);
    });
    document.addEventListener("somike:state", (e) => {
      vo.app = e.detail;
      renderBanner();
      updateVisible();
    });
    new MutationObserver(updateVisible).observe($("app"), { attributes: true, attributeFilter: ["data-tab", "data-view"] });
    document.addEventListener("visibilitychange", updateVisible);
  }

  // "repair" belongs to the app (app.js), everything else to this tab.
  function sendToApp(cmd) {
    if (cmd.startsWith("mic.") || bridge) send(cmd);
    else if (typeof window.send === "function") window.send(cmd);
  }

  // ------------------------------------------------------------------ mock backend (browser preview only)
  const mock = {
    settings: { gainDb: 0, highPass: false, noiseSuppression: false, suppression: 1, gate: false, gateDb: -50, compressor: false, limiter: true },
    monitor: false,
    scenario: query.get("mic") || "",
    still: query.has("still"),
    visible: false,
    level: -60,
    init() {
      if (["on", "gate"].includes(this.scenario)) {
        Object.assign(this.settings, { gainDb: 4, highPass: true, noiseSuppression: true, suppression: 0.9, compressor: true });
      }
      if (this.scenario === "gate") Object.assign(this.settings, { gate: true, gateDb: -38 });
      this.push();
      setInterval(() => this.tick(), this.still ? 250 : 50);
    },
    push() {
      const test = !this.visible ? "off" : this.scenario === "noaccess" ? "noaccess" : "running";
      receive({ type: "mic.state", settings: { ...this.settings }, monitor: this.monitor, test });
    },
    // Words of ~0.3 s with short pauses, and a longer one every few seconds.
    voiceLevel() {
      const base = { quiet: -42, loud: -1 }[this.scenario] ?? -14;
      if (this.still) return base;
      const t = performance.now() / 1000;
      const talking = t % 7 < 5 && Math.sin(t * 9) > -0.6;
      const noise = this.settings.noiseSuppression ? -75 : -48;
      return talking ? base + 5 * Math.sin(t * 23) - 3 : noise;
    },
    tick() {
      if (!this.visible || this.scenario === "noaccess") return;
      const s = this.settings;
      const raw = this.voiceLevel() + s.gainDb;
      this.level = this.still ? raw : Math.max(raw, this.level - 1);
      const gateOpen = !s.gate || this.level >= s.gateDb;
      receive({
        type: "mic.meter", live: true, effect: this.scenario !== "missing", effectMissing: this.scenario === "missing",
        level: this.level, output: gateOpen ? Math.min(-1, this.level) : -100, reduction: 0,
        speech: s.noiseSuppression ? (this.level > -35 ? 0.95 : 0.05) : -1, gateOpen, suppressing: s.noiseSuppression,
      });
    },
    handle(m) {
      switch (m.cmd) {
        case "mic.set": Object.assign(this.settings, m.settings); break;
        case "mic.recommended":
          Object.assign(this.settings, { highPass: true, noiseSuppression: true, suppression: 1, gate: false, compressor: true, limiter: true });
          break;
        case "mic.reset":
          this.settings = { gainDb: 0, highPass: false, noiseSuppression: false, suppression: 1, gate: false, gateDb: -50, compressor: false, limiter: true };
          break;
        case "mic.visible":
          this.visible = m.value;
          if (!m.value) this.monitor = false;
          break;
        case "mic.monitor": this.monitor = m.value; break;
        case "mic.openPrivacy": notify("Opens the Windows privacy settings in the real app"); return;
      }
      this.push();
    },
  };

  // ------------------------------------------------------------------ start
  bindEvents();
  // app.js may have received its state before this script ran, and the native
  // app only sends it again when something changes.
  if (typeof state !== "undefined" && state) vo.app = state;
  renderBanner();
  if (bridge) {
    bridge.addEventListener("message", (e) => receive(e.data));
    send("mic.ready");  // asks for the settings; a push sent before this script ran is lost
  } else {
    mock.init();
  }
  updateVisible();
})();
