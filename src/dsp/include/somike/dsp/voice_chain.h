// The microphone processing chain of the capture APO, in the order used by
// broadcast and streaming voice chains (OBS, WebRTC, podcast guides):
//
//   high-pass 80 Hz -> noise suppression -> volume -> noise gate
//     -> compressor -> limiter (-1 dBFS)
//
//   * the high-pass first, so rumble and plosives neither reach the noise
//     suppressor nor trigger the gate;
//   * noise suppression before every level-dependent stage, so they react
//     to the voice, not to the noise;
//   * the gate after the volume: its threshold compares to the level meter
//     the user sees;
//   * the limiter last, so turning the volume up cannot clip.
//
// Only the microphone passes through it; routed app audio and soundboard
// sounds are mixed in afterwards. Every change is smoothed (no clicks).
// Real-time safe after Configure().
#pragma once

#include <cstdint>
#include <vector>

#include "somike/dsp/biquad.h"
#include "somike/dsp/dynamics.h"
#include "somike/dsp/noise_suppressor.h"
#include "somike/dsp/voice_settings.h"

namespace somike::dsp {

class VoiceChain {
public:
    static constexpr float kHighPassHz = 80.0f;

    // Non-real-time; allocates (including the noise suppressor, so it can be
    // switched on later without allocating). False for unusable formats.
    // May throw std::bad_alloc.
    bool Configure(std::uint32_t sample_rate, std::uint32_t channels, std::uint32_t max_frames);
    [[nodiscard]] bool configured() const noexcept { return max_frames_ != 0; }

    void SetParams(const VoiceParams& params) noexcept;
    [[nodiscard]] const VoiceParams& params() const noexcept { return params_; }
    void Reset() noexcept;

    // True when Process() would leave the signal untouched.
    [[nodiscard]] bool idle() const noexcept;

    // Real-time. `io` holds valid microphone frames (silence as zeros).
    // Returns true when it modified them.
    bool Process(float* io, std::uint32_t frames) noexcept;
    // Real-time: only updates the meter (for an idle chain).
    void Measure(const float* io, std::uint32_t frames) noexcept;

    [[nodiscard]] VoiceMeter meter() const noexcept;
    [[nodiscard]] const NoiseSuppressor& noise_suppressor() const noexcept { return suppressor_; }

private:
    void UpdateMeters(float level_peak, float output_peak, std::uint32_t frames) noexcept;

    VoiceParams params_ = VoiceParams::Bypass();
    std::uint32_t sample_rate_ = 0;
    std::uint32_t channels_ = 0;
    std::uint32_t max_frames_ = 0;

    std::vector<HighPass4> high_pass_;  // one per channel
    float high_pass_mix_ = 0.0f;        // 0 = bypassed, 1 = filtered
    float fade_coefficient_ = 0.0f;     // 20 ms one-pole

    NoiseSuppressor suppressor_;
    bool suppressor_ok_ = false;

    float gain_ = 1.0f;         // smoothed linear volume
    float gain_target_ = 1.0f;

    NoiseGate gate_;
    Compressor compressor_;
    PeakLimiter limiter_;

    // Peak meters with PPM-like ballistics: instant rise, 20 dB/s fall.
    float level_db_ = -100.0f;
    float output_db_ = -100.0f;
    float reduction_db_ = 0.0f;
};

}  // namespace somike::dsp
