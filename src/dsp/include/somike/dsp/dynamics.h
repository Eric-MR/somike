// Level-dependent stages of the voice chain: noise gate, compressor, peak
// limiter. All of them are linked across channels (one detector on the
// loudest channel, the same gain on every channel), process interleaved
// float frames in place and are real-time safe after Configure().
//
// Every stage fades in and out when it is switched on or off, so changing a
// setting never clicks.
#pragma once

#include <cstddef>
#include <cstdint>

namespace somike::dsp {

// One-pole smoothing coefficient for a time constant: y += (1 - a) * (x - y).
[[nodiscard]] float OnePoleCoefficient(float time_constant_s, float sample_rate) noexcept;

[[nodiscard]] float DbToGain(float db) noexcept;
[[nodiscard]] float GainToDb(float gain) noexcept;  // floors at -100 dB

// Noise gate: mutes the microphone between words.
//   * detector: peak envelope of the loudest channel (instant attack, 20 ms release);
//   * opens at the threshold and closes only 6 dB below it (hysteresis), after
//     a 200 ms hold, so it does not chatter or cut off the ends of words;
//   * gain fades in within ~1 ms (no lookahead, so no added latency) and
//     out with a 40 ms time constant.
// Typical streaming/broadcast gate settings (OBS, Discord's input sensitivity).
class NoiseGate {
public:
    void Configure(float sample_rate) noexcept;
    void SetThreshold(float threshold_db) noexcept;
    void SetEnabled(bool enabled) noexcept { enabled_ = enabled; }
    void Reset() noexcept;
    // Returns false (buffer untouched) while switched off and fully open.
    bool Process(float* io, std::size_t frames, std::uint32_t channels) noexcept;
    [[nodiscard]] bool open() const noexcept { return !enabled_ || open_; }
    [[nodiscard]] bool idle() const noexcept { return !enabled_ && gain_ >= 1.0f; }

private:
    bool enabled_ = false;
    bool open_ = true;
    float open_threshold_ = 0.0f;   // linear
    float close_threshold_ = 0.0f;  // linear, 6 dB below
    float envelope_ = 0.0f;
    float gain_ = 1.0f;
    std::uint32_t hold_ = 0;
    std::uint32_t hold_samples_ = 0;
    float envelope_release_ = 0.0f;
    float attack_ = 0.0f;
    float release_ = 0.0f;
};

// Feed-forward compressor after Giannoulis, Massberg and Reiss, "Digital
// Dynamic Range Compressor Design - A Tutorial and Analysis" (JAES 2012):
// soft-knee gain computer in the log domain followed by a smooth branching
// attack/release detector on the gain reduction. Voice settings: -20 dBFS
// threshold, 3:1, 10 dB knee, 5 ms attack, 120 ms release, +6 dB make-up.
class Compressor {
public:
    struct Settings {
        float threshold_db = -20.0f;
        float ratio = 3.0f;
        float knee_db = 10.0f;
        float attack_ms = 5.0f;
        float release_ms = 120.0f;
        float makeup_db = 6.0f;
    };

    void Configure(float sample_rate, const Settings& settings) noexcept;
    void Configure(float sample_rate) noexcept { Configure(sample_rate, Settings{}); }
    void SetEnabled(bool enabled) noexcept { enabled_ = enabled; }
    void Reset() noexcept;
    bool Process(float* io, std::size_t frames, std::uint32_t channels) noexcept;
    [[nodiscard]] bool idle() const noexcept { return !enabled_ && mix_ <= 0.0f; }
    // Largest gain reduction applied during the last Process() call (dB, >= 0).
    [[nodiscard]] float block_reduction_db() const noexcept { return block_reduction_db_; }

    // The static curve: output level (dB) for an input level (dB).
    [[nodiscard]] float StaticCurve(float input_db) const noexcept;

private:
    Settings settings_{};
    bool enabled_ = false;
    float mix_ = 0.0f;          // 0..1 fade of the whole stage
    float reduction_db_ = 0.0f;  // smoothed gain reduction
    float attack_ = 0.0f;
    float release_ = 0.0f;
    float fade_ = 0.0f;
    float block_reduction_db_ = 0.0f;
};

// Brick-wall peak limiter without lookahead: the gain drops instantly to
// whatever keeps the loudest channel at the ceiling, holds for 10 ms (about
// one period of a low voice, so it does not distort it) and recovers with an
// 80 ms time constant. The output never exceeds the ceiling (-1 dBFS).
class PeakLimiter {
public:
    void Configure(float sample_rate, float ceiling_db = -1.0f) noexcept;
    void SetEnabled(bool enabled) noexcept { enabled_ = enabled; }
    void Reset() noexcept;
    bool Process(float* io, std::size_t frames, std::uint32_t channels) noexcept;
    [[nodiscard]] bool idle() const noexcept { return !enabled_ && gain_ >= 1.0f; }
    [[nodiscard]] float block_reduction_db() const noexcept { return block_reduction_db_; }
    [[nodiscard]] float ceiling() const noexcept { return ceiling_; }

private:
    bool enabled_ = false;
    float ceiling_ = 1.0f;
    float gain_ = 1.0f;
    std::uint32_t hold_ = 0;
    std::uint32_t hold_samples_ = 0;
    float release_ = 0.0f;
    float block_reduction_db_ = 0.0f;
};

}  // namespace somike::dsp
