# ADR 0007: Voice processing in the APO, with RNNoise

- Status: accepted
- Date: 2026-11-29

## Context

Users want to change how their own voice sounds: above all louder or
quieter, plus good noise suppression and the other usual voice tools. It has
to work in every app, including Discord, which records in raw mode.

Only the endpoint effect sees every microphone stream (ADR 0005). The app
cannot process the microphone without a virtual device (ADR 0001).

The microphone path runs on a real-time thread in `audiodg.exe`: no
allocation, locks or I/O, and "never break the microphone" still applies.

## Decision

**A fixed chain in the APO** (`dsp::VoiceChain`), before app audio and
sounds are mixed in, so music is never filtered:

| # | Stage | Settings | Why here |
|---|---|---|---|
| 1 | High-pass | 80 Hz, 24 dB/octave Butterworth | Rumble and pops must not reach the suppressor or open the gate |
| 2 | Noise suppression | RNNoise, with a strength | Before every level-dependent stage, so they react to the voice, not to the noise |
| 3 | Volume | -24 to +24 dB, 20 ms smoothing | |
| 4 | Noise gate | 6 dB hysteresis, 200 ms hold, 40 ms release | After the volume: its threshold is the line on the level meter |
| 5 | Compressor | -20 dBFS, 3:1, 10 dB knee, 5/120 ms, +6 dB make-up | Design after Giannoulis, Massberg and Reiss (JAES 2012) |
| 6 | Limiter | -1 dBFS, instant attack, 10 ms hold, 80 ms release | Last, so more volume never clips. No lookahead, so no latency |

Streaming guides recommend the same order for suppression, gate, compressor
and limiter, with gain staging first
([StreamYard](https://streamyard.com/blog/how-to-set-up-microphone-filters-in-streaming-software),
[Streamlabs](https://streamlabs.com/tr-tr/content-hub/post/how-to-improve-mic-quality-in-streamlabs-desktop)).
They differ on where a high-pass goes. It removes rumble such as traffic or
air conditioning
([RØDE](https://help.rode.com/hc/en-us/articles/17366521638927-How-to-Use-R%C3%98DE-Audio-Processing-Controls)),
so we put it first. The numbers in the table are our choices within the usual ranges for voice,
not a standard.

The level meter marks speech peaks from -18 to -6 dBFS as good. Published
targets vary (often an average of -18 to -12 dBFS with peaks up to about
-6, e.g. [Saramonic](https://www.saramonic.com/blogs/microphone-level-guide));
**Set it for me** aims at peaks of -9 dBFS.

**RNNoise 0.2** for the suppression. It is a small recurrent network, open
source (BSD), written in C without allocations while processing, and its
release contains the trained model. It is built from the pinned release
(`cmake/Rnnoise.cmake`); SSE4.1 and AVX2 code is chosen at run time. It needs
48 kHz mono frames of 10 ms, so there is one instance per channel (up to 8)
and other rates go through `dsp::RationalResampler`. The strength mixes in
some of the original signal, delayed by the same 20 ms.

**Settings travel in the ring file**, in header space that version 1 kept
zero: `VoiceBlock` (app to APO, seqlock) and `VoiceMeterBlock` (levels back,
only while the app asks for them). No version bump is needed: old APOs ignore
the blocks, and an all-zero block means "no processing". Unlike routing,
the settings **do not depend on the app's heartbeat**. They are preferences
like the Windows microphone level and stay active while Somike is closed.

**By default only the limiter is on.** An update does not change how anyone
sounds, except for peaks above -1 dBFS. **Use recommended** turns on
high-pass, suppression, compressor and limiter. It leaves the gate off, which
can cut off the start of words, and keeps the volume.

## Measurements

Speech from the Windows voice with synthetic noise, full strength, 48 kHz
mono. SI-SDR is compared with the clean speech (before) and with the clean
speech after RNNoise's own high-pass (after). That filter only shifts the
phase of low frequencies, but SI-SDR counts this as an error.

| Noise | SNR | Noise before the speech | SI-SDR before | SI-SDR after |
|---|---:|---:|---:|---:|
| Fan | 15 dB | 55 dB less | 15.0 dB | 18.4 dB |
| Fan | 5 dB | 73 dB less | 5.0 dB | 11.2 dB |
| Keyboard | 15 dB | 25 dB less | 15.0 dB | 22.1 dB |
| Keyboard | 5 dB | 29 dB less | 5.1 dB | 15.9 dB |
| None | - | - | - | 33.4 dB |

This is one synthetic voice and generated noise, not a listening test with
real microphones. A release build needs about 1.4 % of one CPU core per
channel on the development PC.

## Consequences

- Noise suppression delays the microphone by 20 ms (one frame, plus one frame
  of lookahead in RNNoise 0.2), and by a little more at other sample rates or
  with engine periods that are not 10 ms. The other stages add no delay.
  `GetLatency` still reports 0, because the engine asks only once while the
  suppression can be switched at any time.
- `somike_apo.dll` grows from about 0.5 MB to 2 MB, mostly the model. The
  app does not contain RNNoise.
- The settings apply to every microphone Somike is set up on. Settings per
  microphone need the endpoint id in the APO and one block per microphone.
- The meter needs a running microphone stream, so the app opens the selected
  microphone while the tab is on screen (Windows shows its privacy
  indicator). It closes the stream when the tab or the window is hidden, and
  records nothing.
- After an update, the old APO can stay loaded until Windows Audio restarts.
  The app notices that no levels come back and offers **Repair**.

## Alternatives considered

- **WebRTC audio processing**: also has echo cancellation and automatic gain
  control, but is a large C++ dependency for `audiodg.exe`, and its classic
  suppressor handles changing noise such as typing less well.
- **DeepFilterNet** and similar larger networks: promising quality, but they
  need a Rust or ONNX runtime inside `audiodg.exe`.
- **Windows' own effects** (voice focus and others): depend on the driver and
  hardware, and raw-mode streams skip them.
- **Echo cancellation**: needs the speaker signal as a reference. Voice apps
  already do it, with better access to that signal.
- **Automatic gain control**: changes the volume all the time and works
  against the gain control of voice apps. **Set it for me** measures once
  instead, and the compressor evens out the rest.
