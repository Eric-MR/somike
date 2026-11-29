// Noise suppression with RNNoise (Xiph.Org, BSD), the recurrent-network
// suppressor also used by OBS, Jitsi and Mumble: it removes steady and
// non-steady noise (fans, keyboards, traffic) while keeping speech.
//
// RNNoise works on 10 ms frames of 48 kHz mono; this wrapper runs one
// instance per channel, resamples other rates to 48 kHz and back, and keeps
// the latency as low as the engine period allows: 20 ms of RNNoise itself
// (one frame plus one frame of lookahead) plus only as much buffering as
// block sizes that are not multiples of 10 ms need.
//
// "Strength" mixes in some of the original signal (time-aligned), which
// limits how much noise is taken away: at full strength the noise is
// removed completely, lower values sound more natural on loud backgrounds.
//
// Real-time safe after Configure().
#pragma once

#include <cstdint>
#include <memory>
#include <vector>

namespace somike::dsp {

class NoiseSuppressor {
public:
    static constexpr std::uint32_t kMaxChannels = 8;
    static constexpr std::uint32_t kFrame = 480;           // RNNoise frame (10 ms at 48 kHz)
    static constexpr std::uint32_t kAlgorithmicDelay = 960;  // RNNoise output lag at 48 kHz

    NoiseSuppressor();
    ~NoiseSuppressor();
    NoiseSuppressor(const NoiseSuppressor&) = delete;
    NoiseSuppressor& operator=(const NoiseSuppressor&) = delete;

    // Non-real-time; allocates. False (and Process() a no-op) for formats it
    // cannot handle: more than kMaxChannels channels or an exotic rate. May
    // throw std::bad_alloc.
    bool Configure(std::uint32_t sample_rate, std::uint32_t channels, std::uint32_t max_frames);
    [[nodiscard]] bool supported() const noexcept { return supported_; }

    void SetEnabled(bool enabled) noexcept { enabled_ = enabled; }
    void SetStrength(float strength) noexcept;  // 0..1
    void Reset() noexcept;

    // Real-time safe; in place on interleaved frames (at most max_frames).
    // Returns false when it left the buffer untouched (off).
    bool Process(float* io, std::uint32_t frames) noexcept;

    // Running: enabled, or still fading out.
    [[nodiscard]] bool active() const noexcept { return supported_ && (enabled_ || fade_ > 0.0f); }
    // Speech probability of the last frame (0..1), negative while inactive.
    [[nodiscard]] float speech_probability() const noexcept;
    // Extra buffering beyond RNNoise's own delay, in endpoint frames.
    [[nodiscard]] std::uint32_t buffered_frames() const noexcept { return padding_; }

private:
    struct Channel;

    void ProcessChannel(Channel& channel, std::uint32_t index, std::uint32_t frames) noexcept;

    bool supported_ = false;
    bool enabled_ = false;
    std::uint32_t sample_rate_ = 0;
    std::uint32_t channels_ = 0;
    std::uint32_t max_frames_ = 0;
    float strength_ = 1.0f;
    float floor_ = 0.0f;         // share of the original signal, from the strength
    float fade_ = 0.0f;          // 0 = original, 1 = suppressed
    float fade_step_ = 0.0f;     // per endpoint frame
    std::uint32_t padding_ = 0;  // endpoint frames of extra latency added so far

    std::vector<std::unique_ptr<Channel>> state_;
    std::vector<float> input_;   // one channel, endpoint rate
    std::vector<float> output_;  // all channels interleaved, endpoint rate
    std::vector<float> from48_;  // scratch for one frame resampled back
    float frame_in_[kFrame];
    float frame_out_[kFrame];
    float mixed_[kFrame];
};

}  // namespace somike::dsp
