// The user's microphone ("voice") settings and their transport through the
// shared ring (protocol::VoiceBlock / protocol::VoiceMeterBlock).
//
// The app publishes VoiceParams; every APO instance reads them on the
// real-time thread and, while the app shows a level meter, publishes a
// VoiceMeter back. Everything read from shared memory is untrusted and
// sanitised. No Win32, no allocation, no locks.
#pragma once

#include <cstddef>
#include <cstdint>
#include <span>

namespace somike::dsp {

inline constexpr float kVoiceMinGainDb = -24.0f;
inline constexpr float kVoiceMaxGainDb = 24.0f;
inline constexpr float kVoiceMinGateDb = -80.0f;
inline constexpr float kVoiceMaxGateDb = -10.0f;
inline constexpr float kVoiceDefaultGateDb = -50.0f;

struct VoiceParams {
    float gain_db = 0.0f;            // input volume, kVoiceMinGainDb..kVoiceMaxGainDb
    bool high_pass = false;          // cut rumble below 80 Hz
    bool noise_suppression = false;  // RNNoise
    float suppression = 1.0f;        // strength 0..1 (1 = full)
    bool gate = false;               // silence the mic below the threshold
    float gate_threshold_db = kVoiceDefaultGateDb;
    bool compressor = false;  // even out the level
    bool limiter = true;      // keep peaks below -1 dBFS

    bool operator==(const VoiceParams&) const = default;

    // What an APO does when no settings were ever published: nothing at all.
    [[nodiscard]] static constexpr VoiceParams Bypass() noexcept {
        VoiceParams p;
        p.limiter = false;
        return p;
    }
    // A sensible starting point for voice chat: high-pass, noise suppression,
    // compressor and limiter. No gate, which can chop the start of words.
    [[nodiscard]] static constexpr VoiceParams Recommended() noexcept {
        VoiceParams p;
        p.high_pass = true;
        p.noise_suppression = true;
        p.compressor = true;
        return p;
    }
};

// Clamps every field into its range; NaN falls back to the default value.
[[nodiscard]] VoiceParams SanitizeVoiceParams(const VoiceParams& params) noexcept;

// True when processing with `params` leaves the signal untouched.
[[nodiscard]] bool IsBypass(const VoiceParams& params) noexcept;

// Levels published by the APO for the app's meter.
struct VoiceMeter {
    float level_db = -100.0f;   // after volume, before the gate (what the gate threshold compares to)
    float output_db = -100.0f;  // processed microphone
    float reduction_db = 0.0f;  // compressor + limiter gain reduction, >= 0
    float speech = -1.0f;       // speech probability 0..1 (noise suppression), negative if unknown
    bool gate_open = true;
    std::uint32_t active_flags = 0;  // protocol::VoiceFlag bits actually running
    std::uint32_t sample_rate = 0;
    std::uint32_t channels = 0;
};

struct VoiceMeterSnapshot {
    std::uint64_t heartbeat_ms = 0;  // 0: no APO ever published a meter
    VoiceMeter meter;
};

// ---- app side ---------------------------------------------------------------

// Publishes `params` to every APO instance (seqlock write). The region must be
// a mapped ring (protocol::kRegionBytes, 64-byte aligned); otherwise no-op.
void PublishVoiceParams(std::span<std::byte> region, const VoiceParams& params) noexcept;

// Reads back what is published; false when nothing (consistent) is.
[[nodiscard]] bool ReadPublishedVoiceParams(std::span<const std::byte> region, VoiceParams& out) noexcept;

// Asks the APOs to publish levels for the next ~1.5 s.
void RequestVoiceMeter(std::span<std::byte> region, std::uint64_t now_ms) noexcept;
[[nodiscard]] VoiceMeterSnapshot ReadVoiceMeter(std::span<const std::byte> region) noexcept;

// Whether an APO published this snapshot within the last `window_ms`.
// Heartbeats in the future are left over from before a reboot.
[[nodiscard]] bool IsVoiceMeterFresh(const VoiceMeterSnapshot& snapshot, std::uint64_t now_ms,
                                     std::uint64_t window_ms) noexcept;

// ---- APO side ---------------------------------------------------------------

// Real-time safe reader of the published settings. Keeps the last
// consistent copy, so a concurrent write never yields a torn mix of fields.
class VoiceSettingsReader {
public:
    void Attach(std::span<std::byte> region, bool writable) noexcept;
    void Detach() noexcept;
    [[nodiscard]] bool attached() const noexcept { return base_ != nullptr; }

    // Returns true when the settings changed since the previous call; `out`
    // then holds them (Bypass() when nothing is published).
    bool Poll(VoiceParams& out) noexcept;

    // True while the app asked for a meter within the last `window_ms`.
    [[nodiscard]] bool MeterRequested(std::uint64_t now_ms,
                                      std::uint64_t window_ms = 1500) const noexcept;
    void PublishMeter(const VoiceMeter& meter, std::uint64_t now_ms) noexcept;

private:
    std::byte* base_ = nullptr;
    bool writable_ = false;
    bool polled_ = false;  // Poll() reported the current state at least once
    std::uint32_t sequence_ = 0;
    bool present_ = false;
    VoiceParams current_ = VoiceParams::Bypass();
};

}  // namespace somike::dsp
