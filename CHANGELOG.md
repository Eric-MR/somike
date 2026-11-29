# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **My mic** tab: change how your own voice sounds in every app, also while
  Somike is closed.
  - **Volume** from -24 to +24 dB. **Set it for me** listens for 4 seconds and
    picks it. **Prevent distortion** (a limiter) catches loud peaks.
  - **Noise suppression** with [RNNoise](https://github.com/xiph/rnnoise), a
    small neural network, with adjustable strength. It delays your voice by
    about 20 ms.
  - **Cut low rumble** (below 80 Hz), **Even out my voice** (a compressor) and
    a **Noise gate**. **Use recommended** turns on good settings for voice
    chat.
  - A live level meter shows the right range and tells you if you are too
    quiet or too loud. **Hear myself** plays your mic the way others hear it.
    Both use the microphone only while the tab is open, and nothing is
    recorded.
  - Only the limiter is on at first, so an update does not change how you
    sound, except for peaks above -1 dBFS.
- `THIRD-PARTY-NOTICES.md` with the licences of the included components.

## [1.0.0] - 2026-11-29

First stable release. Somike is no longer labelled beta: app audio and the
soundboard work end to end on real hardware, and every build is installed,
updated and uninstalled on fresh Windows machines before it is published.
The binaries are still not code-signed (see the limitations in the README).

### Added
- **Website** on GitHub Pages, <https://eric-mr.github.io/somike/>, in
  English and German: download, user guide, and the real app interface
  running in the browser (it plays on the speakers instead of a microphone).
  It is rebuilt after every release and offers the newest final release.
- Soundboard: **Get sounds** also searches and downloads from
  [Myinstants](https://www.myinstants.com). Its sounds are user uploads
  without licence information and are marked **Licence unknown**.
- Soundboard: every search result shows its source (Myinstants, Freesound or
  Wikimedia) and links to the sound's page. If one source is down, the results
  of the other are still shown.

### Changed
- Soundboard: **Get sounds** searches while you type; Enter is no longer
  needed. It waits for a short pause (0.4 s, at least 2 characters) to respect
  the limits of the online sources, and skips outdated searches.
- Soundboard: one press restarts a playing sound from the beginning instead of
  stopping it, so it can be spammed. Only one sound plays at a time. A **■**
  button on a playing sound stops it.
- Soundboard: the library is only turned into a UI update when it changed,
  instead of four times a second (noticeable with large boards).
- Releases without a suffix are regular GitHub releases; `-beta.N` and
  `-rc.N` stay pre-releases for test versions.
- Setup: the publisher link under *Settings → Apps* opens the website.
- README: current screenshots (with the soundboard), links to the website.

### Fixed
- Soundboard search: a search text with repeated spaces no longer loads
  forever, and new results stop a preview that is no longer listed.
- Soundboard search: **Show more** stays within the 240 results Openverse
  serves without an account.
- Soundboard: when the speakers or headphones could not be opened, or were
  unplugged while a sound played, the sound showed as playing forever and a
  preview in **Get sounds** never ended.
- Soundboard: a sound that finished importing or downloading after the board
  had filled up (500 sounds) left its copy in the sounds folder, and the
  message ended without a reason. It now says the board is full.
- The message shown when the WebView2 Runtime is missing no longer mentions
  Windows 10.

## [0.2.0-beta.3] - 2026-11-28

Third public pre-release (**beta, not finished**): the soundboard.

### Added
- **Soundboard** tab: play short sounds into the microphone with a click or a
  global hotkey, with or without a live app. Import your own files (MP3, WAV,
  FLAC, M4A/AAC, WMA; drag & drop or **Add files**), or search and download
  free public-domain (CC0) effects from Freesound and Wikimedia Commons via
  Openverse, with preview and kept credits. Per-sound name, icon, colour,
  volume and hotkey, a stop-all hotkey, and an optional monitor output so you
  hear the sounds yourself. See ADR 0006. Sounds are decoded with Windows
  Media Foundation: on Windows N editions add the *Media Feature Pack*
  (Settings → System → Optional features); everything else works without it.
- Router: a second, clock-independent source. Sounds are mixed into the
  captured app audio, or written by a paced pump thread while no app plays.

### Changed
- The app volume is applied before the ring (producer side) instead of by the
  APO, so app and soundboard volumes are independent.

## [0.2.0-beta.2] - 2026-11-28

Second public pre-release (**beta, not finished**): a real setup program
instead of a zip, automatic tests on fresh Windows machines and a round of UI
fixes.

### Added
- **Setup program** `Somike-Setup-<version>.exe` (replaces the zip). Installs
  to `C:\Program Files\Somike` with a Start menu entry, connects Somike to the
  default microphone in the same Windows prompt, installs the WebView2
  Runtime when it is missing, and speaks English and German. Running a newer
  setup program updates in place (closes Somike, replaces the in-use APO,
  restarts Windows Audio, keeps settings). Uninstalling via *Settings → Apps*
  restores every microphone first. It refuses ARM64 Windows and Windows
  builds below 20348 with a clear message.
- Every build is installed, started, updated and uninstalled automatically on
  fresh Windows Server 2022 and 2025 VMs, and setup is checked to refuse
  Windows 11 ARM64 (`scripts/smoke-test.ps1`); releases are published only
  after these tests pass.
- `somike-apoctl restart-audio`.
- `tools/ui-dev/matrix.mjs`: UI test matrix (every state at six window sizes
  and display scales, layout and console checks, screenshots).

### Fixed
- UI: controls stuck out of narrow windows when the microphone is muted in
  Windows; toasts were squeezed and drawn under the live button; on laptops
  at 125/150 % scaling "Go live" and "Set up" were out of view (compact
  layout, app tiles scroll inside their card); app names were cut off in a
  maximized window; the microphone list was empty without a hint when no
  microphone is connected; the menu offered Repair/Remove before setup.
- UI accessibility: status texts were re-announced by screen readers several
  times per second; menu state, Escape and arrow-key navigation fixed.
- Settings are saved when Windows logs off or shuts down, and when the setup
  program closes Somike.

### Changed
- Requirements stated correctly: Windows 11 (build 20348+). Windows 10 never
  received that build, so it was never supported.

## [0.2.0-beta.1] - 2026-11-27

First public pre-release. **Beta: not finished**, made for testing and
feedback. Validated on real hardware (Windows 11 build 26200, Corsair HS80
USB microphone) with Spotify as the source and Discord as the receiver.
Binaries are not code-signed yet.

### Fixed
- **Discord did not hear the routed audio.** Discord records in raw mode, and
  Windows skips stream effects (SFX) for raw streams. Somike now installs as
  the microphone's endpoint effect (EFX), which every capture stream passes
  (default, communications, raw). `install` / the app's **Update** button
  upgrades existing installations and keeps the original backup. See
  ADR 0005.
- APO: support COM aggregation. The audio engine creates every APO with
  `CreateInstance(outer, IID_IUnknown)`; refusing it made Windows switch off
  "Audio enhancements" for the microphone.
- APO: implement `IAudioSystemEffects3` (probed by Windows 11) and accept the
  `APOInitSystemEffects3` init structure.
- Installer/status: `PKEY_AudioEndpoint_Disable_SysFx` lives in
  `FxProperties`, not `Properties`; disabled enhancements were not detected or
  re-enabled.
- APO: no `OutputDebugString` inside `audiodg.exe`: an attached debug-output
  listener blocks each call, which Windows treats as a hung effect.

### Changed
- New desktop app UI (replaces the Win32 control window): HTML/CSS UI in
  WebView2, dark design inspired by Voicemod and T3 Code. One screen: app tiles
  with real icons, a big **Go live** button with level meter, volume,
  "mute my voice", microphone; a guided one-click first-time setup.
- Plug and play: apps are grouped per executable and captured from the root of
  their process tree (Spotify, Chrome, Discord are multi-process); live routing
  waits for an app that is not running yet and re-attaches when the app or
  Windows Audio restarts; apps seen earlier stay listed while running; first
  run preselects whatever is playing; app names come from version resources.

### Added
- `somike.exe --source <app.exe|system> --live` for shortcuts; window title and
  Ctrl+Alt+M reflect/toggle the live state from anywhere.
- `somike-selftest.exe`: hardware end-to-end check (plays a tone, routes it,
  records the microphone, measures level and residual per phase); `--listen`
  and `--tone` modes for real-app scenarios; `--modes` checks every capture
  processing mode (default, communications, raw) and `--listen --mode raw`
  records like Discord.
- UI tooling: `tools/ui-dev/serve.mjs` (browser preview with mock backend),
  `drive.mjs` (drives the real window via the WebView2 DevTools port),
  `make-icon.ps1` (app icon).
- Tests for process-tree resolution and the UI JSON contract.
- APO diagnostics log `%ProgramData%\Somike\apo.log` (created by the installer,
  written only by `audiodg.exe`, capped at 1 MB).
- COM contract tests for `somike_apo.dll` (aggregation, `IAudioSystemEffects3`,
  `Initialize`).
- Open-source project setup: MIT license, security policy, code of conduct,
  issue and pull-request templates, Dependabot for GitHub Actions.
- Release workflow: a pushed `v*` tag builds, tests and publishes the portable
  zip (with `somike-selftest.exe`), a symbols zip and `SHA256SUMS.txt` with
  build provenance attestations; versions with a suffix become pre-releases.

## [0.1.0] - 2026-11-26

Internal foundation; never published.

### Added
- Feasibility study: injecting into the physical microphone through a capture
  stream-effect APO, without a virtual device.
- `somike_apo.dll`: capture SFX APO (in place, float32, any rate and channel
  count) that mixes routed audio into microphone streams and falls back to
  pass-through on any error.
- Shared-memory ring protocol v1 with per-consumer read positions, priming,
  overrun/underrun handling, heartbeat timeout and diagnostics block.
- Drift-compensating linear resampler and channel-mapping mixer.
- `somike-apoctl.exe`: `list`, `status`, `install` (auto/composite/replace
  strategies, dry run, lossless registry backup), `uninstall`.
- `somike.exe`: Win32 UI with source/microphone selection, volume, "mute my
  voice", start/stop button, global hotkey Ctrl+Alt+M, live injector status.
- CMake presets, build script, GitHub Actions CI, unit tests.

[Unreleased]: https://github.com/Eric-MR/somike/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/Eric-MR/somike/compare/v0.2.0-beta.3...v1.0.0
[0.2.0-beta.3]: https://github.com/Eric-MR/somike/compare/v0.2.0-beta.2...v0.2.0-beta.3
[0.2.0-beta.2]: https://github.com/Eric-MR/somike/compare/v0.2.0-beta.1...v0.2.0-beta.2
[0.2.0-beta.1]: https://github.com/Eric-MR/somike/releases/tag/v0.2.0-beta.1
