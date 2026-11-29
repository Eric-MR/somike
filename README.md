# Somike

[![CI](https://github.com/Eric-MR/somike/actions/workflows/ci.yml/badge.svg)](https://github.com/Eric-MR/somike/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Eric-MR/somike?sort=semver&label=release)](https://github.com/Eric-MR/somike/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: Windows 11 x64](https://img.shields.io/badge/platform-Windows%2011%20x64-0078d4)

Route the audio of any Windows application into your **real, physical
microphone**, so Discord, games and other voice chats receive it as mic
input. No virtual audio device is created, and the microphone selection in
your other apps stays exactly as it is. A soundboard with global hotkeys
plays short sounds into the same microphone, and the **My mic** tab makes
your own voice louder, quieter and cleaner in every app.

**Website, download and user guide: <https://eric-mr.github.io/somike/>**
(English and German; the home page runs the real interface in your browser).

> [!NOTE]
> The binaries are **not code-signed yet**: SmartScreen warns once, and
> Windows blocks Somike completely while *Smart App Control* is on. See
> [Limitations](#limitations).

## How it works

```
 Source app (Spotify, browser, game...)
        |  WASAPI process loopback (per app, or everything)
        v
 somike.exe  --writes-->  %ProgramData%\Somike\ring-v1.bin  (shared ring)
                                         |
                                         v reads
 Physical mic --> audiodg.exe [ ... -> somike_apo.dll (capture effect) ] --> Discord, games, ...
```

1. **Capture**: `somike.exe` records the selected application's output with
   the WASAPI *process loopback* API (Windows build 20348+, i.e. Windows 11).
2. **Transport**: audio goes into a lock-free ring buffer in a shared
   memory-mapped file.
3. **Inject**: a small *Audio Processing Object* (APO), registered as the
   **endpoint effect** of your existing microphone, runs inside the Windows
   audio engine. It mixes the ring audio into the microphone signal before
   Windows hands it to the apps, so every app that records from the mic
   receives the mix, including apps that record in *raw* mode such as Discord.

The full investigation, including why this works without a virtual device and
what the trade-offs are, is in [docs/feasibility.md](docs/feasibility.md).

## Quick start

Requirements: **Windows 11** (x64) and a microphone. Windows 10 is not
supported (per-app capture needs build 20348+), nor are ARM64 PCs yet.

1. Download **`Somike-Setup-<version>.exe`** from the
   [website](https://eric-mr.github.io/somike/#download) or the
   [latest release](https://github.com/Eric-MR/somike/releases/latest) and run it.
   Keep **Connect Somike to my default microphone** checked: one Windows
   prompt, and sound pauses for a second. The setup program is not
   code-signed yet, so SmartScreen may warn ("More info → Run anyway"); with
   *Smart App Control* on, Windows blocks it (see [Limitations](#limitations)).
2. Click the app you want to hear in your mic. Apps that are playing show up
   automatically with their icon; *All system audio* is always there.
3. Press **Go live** (or **Ctrl+Alt+M** anywhere, e.g. in a game).

For another microphone, pick it at the bottom of the window and click
**Set up** once.

It is plug and play: if the chosen app is not running yet, Somike shows
*Waiting* and connects the moment it starts; if the app or Windows Audio
restarts, it reconnects by itself. Volume, "mute my voice" and the microphone
are on the same screen; your choices are remembered.

![Somike live, playing Spotify into the microphone](docs/images/app-live.png)

To update, run the new setup program (it keeps your settings). To uninstall,
use *Settings → Apps → Installed apps → Somike*; this also restores every
microphone exactly as it was. **Remove Somike from this microphone** in the
**⋯** menu does that for one microphone only.

The command-line tools in `C:\Program Files\Somike` cover the same and more:

```powershell
somike-apoctl list                      # microphones + injector state
somike-apoctl status                    # detailed diagnostics (live APO heartbeat)
somike-apoctl install --dry-run         # show exactly what would change
somike-apoctl install --restart-audio   # elevated
somike-apoctl uninstall --all --restart-audio
somike-selftest --modes                 # end-to-end check on the default mic (plays a test tone)
```

## Soundboard

The **Soundboard** tab plays short sounds straight into your microphone, with
a click or a global hotkey, whether or not an app is live at the same time.

- **Your own files**: **Add files** or drag & drop MP3, WAV, FLAC, M4A/AAC,
  WMA (Ogg/Opus with the free *Web Media Extensions* from the Microsoft
  Store). Files are copied into `%LOCALAPPDATA%\Somike\Soundboard`, so the
  board keeps working when the originals move. Up to 5 minutes per sound.
- **Sound effects online**: **Get sounds** searches as you type on
  [Myinstants](https://www.myinstants.com) as well as
  [Freesound](https://freesound.org) and
  [Wikimedia Commons](https://commons.wikimedia.org) (through
  [Openverse](https://openverse.org)). Every result shows its source; click
  it to open the sound's page. Freesound and Wikimedia results are limited to
  public-domain (CC0) sounds, free to use without giving credit. **Myinstants
  sounds are user uploads with no licence information**: they can be
  copyrighted or explicit, so check before you use them in public. ▶ lets
  you listen first (only you hear it); the source of every downloaded sound
  is kept and shown.
- **Hotkeys**: every sound can get one (e.g. *Num 1*, *F13*, *Ctrl+Alt+1*),
  plus one to stop all sounds. They work in every app, also in games.
- **Hear them myself**: sounds also play on your speakers/headphones, with
  their own volume, separate from how loud they are in the mic.
- **One sound at a time**: every click or hotkey press starts the sound from
  the beginning and stops any other one. **■** on a playing sound stops it.
- Edit name, icon, colour, volume and hotkey with **⋯** (or a right-click).

![The soundboard tab](docs/images/app-soundboard.png)

## My mic

The **My mic** tab changes how your own voice sounds. It works in every app,
also in Discord, and stays active while Somike is closed. App audio and
sounds are not affected.

- **Your level** shows how loud you are and marks the right range. **Hear
  myself** plays your mic the way others hear it (use headphones). The tab
  uses your microphone only while it is open, and records nothing.
- **Volume**: from -24 to +24 dB. **Set it for me** listens for 4 seconds
  while you talk and picks the volume. **Prevent distortion** catches loud
  peaks, so a higher volume doesn't crackle.
- **Noise suppression**: removes fans, keyboards and other background noise
  with [RNNoise](https://github.com/xiph/rnnoise), a small neural network
  that runs on your PC. It delays your voice by about 20 ms. A lower
  **Strength** sounds more natural.
- **Cut low rumble** (below 80 Hz), **Even out my voice** (quiet parts
  louder, loud parts softer) and a **Noise gate** that mutes the mic while
  you don't speak. Its threshold is the line on the level.
- **Use recommended** turns on good settings for voice chat and keeps your
  volume.

With noise suppression on here, turn it off in Discord and other apps, so
your voice isn't processed twice. The settings apply to every microphone
Somike is set up on. Why it works this way:
[ADR 0007](docs/adr/0007-voice-processing.md).

## Building from source

Visual Studio 2022/2026 or the Build Tools with the C++ workload, CMake 3.25+
and Ninja:

```powershell
./scripts/build.ps1 -Preset release        # builds + runs unit tests
./scripts/build-installer.ps1              # Somike-Setup-<version>.exe (needs Inno Setup 6)
```

The binaries end up in `build/release/bin`, the setup program in
`build/installer`. Details, debugging the APO, the UI and smoke tests and the
release process: [docs/building.md](docs/building.md).

## Repository layout

| Path | What |
|------|------|
| `src/protocol` | Header-only shared-memory layout and APO identity (single source of truth) |
| `src/dsp` | Portable, unit-tested core: ring writer/reader, resampler, mixer, `Injector`, the voice chain (`VoiceChain`) |
| `src/common` | Small Win32 helpers (handles, registry, mapping, logging) |
| `src/installer` | Endpoint inspection, install planning, elevated system changes with backup |
| `src/core` | App engine: device/session discovery, loopback capture, router, settings |
| `src/apo` | `somike_apo.dll`, the capture APO (thin COM shell around `dsp::Injector`) |
| `src/apoctl` | `somike-apoctl.exe`, CLI installer and diagnostics |
| `src/app` | `somike.exe`: Win32 window + WebView2 hosting the HTML UI in `src/app/ui` |
| `tools` | `somike-selftest` (hardware check), `ui-dev` (UI preview server, test matrix, app driver, icon) |
| `tests` | GoogleTest unit tests |
| `website` | The GitHub Pages website (plain HTML/CSS/JS, runs `src/app/ui` in the browser), see [website/README.md](website/README.md) |
| `docs` | Feasibility study, architecture, IPC spec, build guide, ADRs |
| `.github` | CI, release, smoke-test and website workflows, issue and pull-request templates |

## Documentation

- [User guide](https://eric-mr.github.io/somike/docs/) on the website (also [in German](https://eric-mr.github.io/somike/de/docs/))
- [Feasibility study](docs/feasibility.md): the technical investigation and alternatives
- [Architecture](docs/architecture.md): components, threading, failure model, roadmap
- [IPC protocol](docs/ipc-protocol.md): the shared ring buffer specification
- [Building & debugging](docs/building.md)
- [Architecture decision records](docs/adr)
- [Changelog](CHANGELOG.md)

## Contributing and feedback

Bug reports, [compatibility reports](https://github.com/Eric-MR/somike/issues/new?template=compatibility.yml)
(which microphones and apps work) and pull requests are welcome; see
[CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).
Please report security problems privately as described in
[SECURITY.md](SECURITY.md).

## Limitations

- **Admin once**: registering an effect on a microphone needs administrator
  rights and an audio-service restart. Routing itself runs unelevated.
- **Not code-signed yet**: SmartScreen warns about the setup program
  ("More info → Run anyway"). With *Smart App Control* or WDAC enforcing,
  Windows blocks unsigned binaries completely, including the APO inside
  `audiodg.exe`, so Somike cannot run there until releases are signed.
- **Windows 11 only**: per-app capture (process loopback) needs build 20348+,
  which Windows 10 never got. **ARM64** Windows runs a native ARM64 audio
  engine that cannot load the x64 APO; the setup program refuses both.
- **Windows N editions**: the soundboard decodes sounds with Media
  Foundation, which N editions only have with the *Media Feature Pack*
  (Settings → System → Optional features). Routing app audio works without it.
- **Exclusive-mode streams** bypass all effects, so apps that open the mic
  that way (rare for voice apps) don't get the routed audio. Raw-mode capture,
  which Discord uses, is covered.
- **Driver updates** may reset the microphone's effect configuration; the app
  detects this and offers **Repair**.
- Apps' own noise suppression (Discord, Teams...) may filter music; turn it
  down for best results.
- Choosing *All system audio* while in a voice chat feeds the other
  participants' voices back to them; prefer routing a single app.

## License

[MIT](LICENSE). Included components and their licences:
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
