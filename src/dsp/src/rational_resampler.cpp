#include "somike/dsp/rational_resampler.h"

#include <algorithm>
#include <cmath>
#include <numbers>
#include <numeric>

namespace somike::dsp {

namespace {

constexpr double kZeroCrossings = 16.0;  // filter half-width, in periods of the lower rate
constexpr double kPassBand = 0.90;       // cut-off relative to the lower Nyquist frequency
constexpr double kKaiserBeta = 8.0;      // ~80 dB stop-band attenuation

// Modified Bessel function of the first kind, order 0 (power series).
double BesselI0(double x) {
    double sum = 1.0;
    double term = 1.0;
    const double quarter = x * x / 4.0;
    for (int k = 1; k < 64; ++k) {
        term *= quarter / (static_cast<double>(k) * k);
        sum += term;
        if (term < sum * 1e-12) {
            break;
        }
    }
    return sum;
}

}  // namespace

bool RationalResampler::Configure(std::uint32_t from_rate, std::uint32_t to_rate) {
    identity_ = false;
    taps_ = 0;
    coefficients_.clear();
    history_.clear();
    if (from_rate == 0 || to_rate == 0) {
        return false;
    }
    if (from_rate == to_rate) {
        identity_ = true;
        up_ = down_ = 1;
        return true;
    }
    const std::uint32_t g = std::gcd(from_rate, to_rate);
    const std::uint32_t up = to_rate / g;
    const std::uint32_t down = from_rate / g;
    if (up > kMaxPhases || down > kMaxPhases * 8) {
        return false;
    }
    up_ = up;
    down_ = down;

    // Prototype low-pass at the virtual rate from_rate * up: one period of the
    // lower rate spans max(up, down) samples there.
    const double span = static_cast<double>(std::max(up, down));
    taps_ = static_cast<std::uint32_t>(std::ceil(2.0 * kZeroCrossings * span / up));
    const std::size_t length = std::size_t{taps_} * up;
    const double centre = (static_cast<double>(length) - 1.0) / 2.0;
    const double cutoff = 0.5 * kPassBand / span;  // cycles per virtual sample
    const double i0_beta = BesselI0(kKaiserBeta);

    std::vector<double> prototype(length);
    double sum = 0.0;
    for (std::size_t n = 0; n < length; ++n) {
        const double t = static_cast<double>(n) - centre;
        const double x = 2.0 * cutoff * t;
        const double sinc = std::abs(x) < 1e-12 ? 1.0 : std::sin(std::numbers::pi * x) / (std::numbers::pi * x);
        const double r = t / (centre + 0.5);
        const double window = std::abs(r) < 1.0 ? BesselI0(kKaiserBeta * std::sqrt(1.0 - r * r)) / i0_beta : 0.0;
        prototype[n] = 2.0 * cutoff * sinc * window;
        sum += prototype[n];
    }
    // Unity DC gain after zero-stuffing by `up`.
    const double scale = sum != 0.0 ? static_cast<double>(up) / sum : 0.0;

    // Branch p uses prototype taps p, p + up, p + 2 up, ... applied to the
    // newest, second newest, ... input sample.
    coefficients_.assign(std::size_t{up} * taps_, 0.0f);
    for (std::uint32_t p = 0; p < up; ++p) {
        for (std::uint32_t k = 0; k < taps_; ++k) {
            coefficients_[std::size_t{p} * taps_ + k] =
                static_cast<float>(prototype[p + std::size_t{k} * up] * scale);
        }
    }
    history_.assign(std::size_t{taps_} * 2, 0.0f);
    Reset();
    return true;
}

void RationalResampler::Reset() noexcept {
    std::fill(history_.begin(), history_.end(), 0.0f);
    head_ = 0;
    phase_ = 0;
}

std::size_t RationalResampler::MaxOutput(std::size_t inputs) const noexcept {
    if (identity_) {
        return inputs;
    }
    return (inputs * up_ + up_) / down_ + 1;
}

double RationalResampler::delay() const noexcept {
    if (identity_ || taps_ == 0) {
        return 0.0;
    }
    return (static_cast<double>(taps_) * up_ - 1.0) / 2.0 / up_;
}

std::size_t RationalResampler::Process(const float* in, std::size_t count, float* out) noexcept {
    if (identity_) {
        std::copy(in, in + count, out);
        return count;
    }
    if (taps_ == 0) {
        return 0;
    }
    std::size_t written = 0;
    for (std::size_t i = 0; i < count; ++i) {
        head_ = (head_ == 0 ? taps_ : head_) - 1;
        history_[head_] = in[i];
        history_[head_ + taps_] = in[i];
        const float* window = history_.data() + head_;  // [0] newest
        while (phase_ < up_) {
            const float* h = coefficients_.data() + std::size_t{phase_} * taps_;
            float acc = 0.0f;
            for (std::uint32_t k = 0; k < taps_; ++k) {
                acc += h[k] * window[k];
            }
            out[written++] = acc;
            phase_ += down_;
        }
        phase_ -= up_;
    }
    return written;
}

}  // namespace somike::dsp
