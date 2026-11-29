#pragma once

#include <windows.h>

#include <string>
#include <string_view>

#include "somike/dsp/voice_settings.h"

namespace somike::core {

// User preferences, persisted as UTF-8 "key=value" lines:
//
//   # Somike settings
//   source=Spotify.exe
//   microphone={0.0.1.00000000}.{...}
//   inject_gain=1.00
//   mute_microphone=false
//   voice_gain_db=0.0
//   voice_high_pass=false
//   voice_noise_suppression=false
//   voice_suppression=1.00
//   voice_gate=false
//   voice_gate_threshold_db=-50.0
//   voice_compressor=false
//   voice_limiter=true
struct Settings {
    std::wstring source_executable;  // empty: all system audio
    std::wstring microphone_id;      // empty: default capture device
    float inject_gain = 1.0f;        // 0.0 .. 2.0
    bool mute_microphone = false;
    dsp::VoiceParams voice;          // the "My mic" tab

    bool operator==(const Settings&) const = default;
};

// Pure codec (unit-tested). Unknown keys are ignored, invalid values keep
// their defaults.
[[nodiscard]] Settings ParseSettings(std::string_view text);
[[nodiscard]] std::string SerializeSettings(const Settings& settings);

// %APPDATA%\Somike\settings.ini
[[nodiscard]] std::wstring DefaultSettingsPath();

[[nodiscard]] Settings LoadSettings(const std::wstring& path);
// Atomic replace (write temp file, then rename).
[[nodiscard]] HRESULT SaveSettings(const std::wstring& path, const Settings& settings);

}  // namespace somike::core
