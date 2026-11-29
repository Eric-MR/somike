// Streaming polyphase resampler for a fixed rational ratio (e.g. 44.1 kHz ->
// 48 kHz is 160/147), mono. Kaiser-windowed sinc low-pass (about 80 dB stop
// band, pass band up to 90 % of the lower Nyquist frequency).
//
// Used to run 48 kHz-only processing (the noise suppressor) on microphones
// that run at another rate. Real-time safe after Configure().
#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

namespace somike::dsp {

class RationalResampler {
public:
    // Largest number of polyphase branches (interpolation factor) accepted;
    // covers every common rate (11.025 kHz <-> 48 kHz needs 640).
    static constexpr std::uint32_t kMaxPhases = 1024;

    // Non-real-time (allocates). False for rates of 0 or a ratio that would
    // need more than kMaxPhases branches.
    bool Configure(std::uint32_t from_rate, std::uint32_t to_rate);
    void Reset() noexcept;

    [[nodiscard]] bool configured() const noexcept { return taps_ != 0 || identity_; }
    [[nodiscard]] bool identity() const noexcept { return identity_; }
    [[nodiscard]] std::uint32_t up() const noexcept { return up_; }
    [[nodiscard]] std::uint32_t down() const noexcept { return down_; }

    // Upper bound of the outputs produced from `inputs` inputs.
    [[nodiscard]] std::size_t MaxOutput(std::size_t inputs) const noexcept;
    // Group delay in input samples.
    [[nodiscard]] double delay() const noexcept;

    // Real-time safe. `out` must have room for MaxOutput(count) samples.
    // Returns the number of samples written.
    std::size_t Process(const float* in, std::size_t count, float* out) noexcept;

private:
    bool identity_ = false;
    std::uint32_t up_ = 1;
    std::uint32_t down_ = 1;
    std::uint32_t taps_ = 0;          // per branch
    std::vector<float> coefficients_;  // up_ branches x taps_, newest-sample first
    std::vector<float> history_;       // 2 x taps_: mirrored, so a window is contiguous
    std::size_t head_ = 0;
    std::uint32_t phase_ = 0;
};

}  // namespace somike::dsp
