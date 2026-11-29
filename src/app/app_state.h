// The contract between the native app and the HTML UI (src/app/ui/app.js).
//
// Native -> UI (WebView2 PostWebMessageAsJson):
//   {"type":"state","state":{...UiState...}}
//   {"type":"icons","icons":{"spotify.exe":"data:image/png;base64,..."}}
//   {"type":"toast","text":"...","tone":"info"|"err"}
// UI -> native (chrome.webview.postMessage):
//   {"cmd":"ready"|"toggleLive"|"setup"|"repair"|"uninstall"|"refresh"|"openLogs"}
//   {"cmd":"selectSource","id":"spotify.exe"}   {"cmd":"selectMic","id":"{0.0.1...}"}
//   {"cmd":"setGain","value":1.25}              {"cmd":"setMuteMic","value":true}
//
//
// The "My mic" tab (src/app/ui/voice.js) has its own messages:
// Native -> UI:
//   {"type":"mic.state","settings":{"gainDb":0,"highPass":false,"noiseSuppression":false,
//    "suppression":1,"gate":false,"gateDb":-50,"compressor":false,"limiter":true},
//    "monitor":false,"test":"off"|"running"|"noaccess"|"failed"}                when it changes
//   {"type":"mic.meter","live":true,"effect":true,"effectMissing":false,"level":-23.5,
//    "output":-20.1,"reduction":3.2,"speech":0.9,"gateOpen":true,"suppressing":true}
//                                                                 ~20x per second while visible
// UI -> native:
//   {"cmd":"mic.ready"}                         the tab's script runs: send mic.state
//   {"cmd":"mic.set","settings":{"gainDb":3}}   any subset of the settings above
//   {"cmd":"mic.recommended"}                   good defaults for voice chat (keeps the volume)
//   {"cmd":"mic.reset"}                         back to the original microphone sound
//   {"cmd":"mic.visible","value":true}          the tab is (not) on screen
//   {"cmd":"mic.monitor","value":true}          "hear myself"
//   {"cmd":"mic.openPrivacy"}                   Windows privacy settings for the microphone
//
// Pure (no Win32), so it is unit-tested. All strings are UTF-8.
#pragma once

#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "somike/dsp/voice_settings.h"

namespace somike::app {

inline constexpr char kSystemSourceId[] = "system";

struct UiSource {
    std::string id;        // lower-case executable name, or kSystemSourceId
    std::string name;      // "Spotify"
    std::string icon_key;  // key into the icons map (empty: letter avatar)
    bool running = false;  // a process of this app exists
    bool active = false;   // currently producing sound
    bool system = false;   // the "All system audio" entry
};

struct UiMic {
    std::string id;
    std::string name;
    bool is_default = false;
};

enum class LivePhase { Off, Live, Waiting, Error };

struct UiState {
    bool setup_view = false;  // injector not installed on the selected mic
    bool setup_busy = false;
    std::string setup_message;
    bool setup_error = false;

    std::vector<UiMic> mics;
    std::string mic_id;
    bool mic_muted_in_windows = false;

    bool installed = false;
    bool enhancements_off = false;
    bool needs_update = false;  // 0.1.0 install that raw-mode apps (Discord) bypass
    bool mic_in_use = false;    // an app has the microphone open (APO alive)

    std::vector<UiSource> sources;
    std::string source_id;

    bool live_on = false;
    LivePhase live_phase = LivePhase::Off;
    std::string live_message;

    float level = 0.0f;  // 0..1 peak of the routed audio
    float gain = 1.0f;
    bool mute_mic = false;
};

[[nodiscard]] std::string SerializeStateMessage(const UiState& state);
[[nodiscard]] std::string SerializeIconsMessage(const std::map<std::string, std::string>& icons);
[[nodiscard]] std::string SerializeToastMessage(std::string_view text, bool error);

struct UiCommand {
    std::string cmd;
    std::string id;
    std::optional<double> number;
    std::optional<bool> flag;
};

// Returns nullopt for malformed input (not JSON, no "cmd" string).
[[nodiscard]] std::optional<UiCommand> ParseCommand(std::string_view json);

// ---- "My mic" tab -----------------------------------------------------------

// The app's own capture of the microphone (level meter, "hear myself").
enum class MicTestState { Off, Running, NoAccess, Failed };

struct UiVoiceMeter {
    bool live = false;            // there is a level to show
    bool from_effect = false;     // measured inside Somike's audio effect
    bool effect_missing = false;  // the microphone is open, but the effect does not answer
    float level_db = -100.0f;     // after volume, before the gate
    float output_db = -100.0f;    // what others hear
    float reduction_db = 0.0f;    // compressor + limiter
    float speech = -1.0f;         // speech probability, negative if unknown
    bool gate_open = true;
    bool suppressing = false;     // noise suppression is running
};

[[nodiscard]] std::string SerializeVoiceState(const dsp::VoiceParams& params, bool monitoring,
                                              MicTestState test);
[[nodiscard]] std::string SerializeVoiceMeter(const UiVoiceMeter& meter);

// Applies the "settings" object of a "mic.set" command to `params` (missing
// or mistyped fields keep their value; the result is sanitised). Returns
// false for malformed messages.
[[nodiscard]] bool ApplyVoiceSettings(std::string_view json, dsp::VoiceParams& params);

}  // namespace somike::app
