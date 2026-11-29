// Second-order IIR sections (RBJ "Audio EQ Cookbook" designs), transposed
// direct form II in double precision: at 80 Hz and 48-192 kHz the poles sit
// very close to z = 1, where single precision loses too many bits.
#pragma once

#include <cmath>
#include <numbers>

namespace somike::dsp {

struct BiquadCoefficients {
    double b0 = 1.0, b1 = 0.0, b2 = 0.0;
    double a1 = 0.0, a2 = 0.0;  // a0 normalised to 1

    // RBJ high-pass. `q` = 1/sqrt(2) gives a 2nd-order Butterworth.
    [[nodiscard]] static BiquadCoefficients HighPass(double cutoff_hz, double sample_rate,
                                                     double q) noexcept {
        BiquadCoefficients c;
        if (!(sample_rate > 0.0) || !(cutoff_hz > 0.0) || cutoff_hz >= 0.49 * sample_rate || !(q > 0.0)) {
            return c;  // identity
        }
        const double w0 = 2.0 * std::numbers::pi * cutoff_hz / sample_rate;
        const double cos_w0 = std::cos(w0);
        const double alpha = std::sin(w0) / (2.0 * q);
        const double a0 = 1.0 + alpha;
        c.b0 = (1.0 + cos_w0) / 2.0 / a0;
        c.b1 = -(1.0 + cos_w0) / a0;
        c.b2 = c.b0;
        c.a1 = -2.0 * cos_w0 / a0;
        c.a2 = (1.0 - alpha) / a0;
        return c;
    }
};

class Biquad {
public:
    void SetCoefficients(const BiquadCoefficients& c) noexcept { c_ = c; }
    void Reset() noexcept { z1_ = z2_ = 0.0; }

    [[nodiscard]] double Process(double x) noexcept {
        const double y = c_.b0 * x + z1_;
        z1_ = c_.b1 * x - c_.a1 * y + z2_;
        z2_ = c_.b2 * x - c_.a2 * y;
        return y;
    }

    // Flushes tiny states to zero (no denormals during long silences).
    void Settle() noexcept {
        if (std::abs(z1_) < 1e-15) z1_ = 0.0;
        if (std::abs(z2_) < 1e-15) z2_ = 0.0;
    }

private:
    BiquadCoefficients c_{};
    double z1_ = 0.0;
    double z2_ = 0.0;
};

// 4th-order Butterworth high-pass (24 dB/octave) as two cascaded sections.
class HighPass4 {
public:
    void Configure(double cutoff_hz, double sample_rate) noexcept {
        // Pole-pair Qs of a 4th-order Butterworth: 1 / (2 cos(pi/8)), 1 / (2 cos(3 pi/8)).
        first_.SetCoefficients(BiquadCoefficients::HighPass(cutoff_hz, sample_rate, 0.54119610014619698));
        second_.SetCoefficients(BiquadCoefficients::HighPass(cutoff_hz, sample_rate, 1.3065629648763766));
    }
    void Reset() noexcept {
        first_.Reset();
        second_.Reset();
    }
    [[nodiscard]] float Process(float x) noexcept {
        return static_cast<float>(second_.Process(first_.Process(x)));
    }
    void Settle() noexcept {
        first_.Settle();
        second_.Settle();
    }

private:
    Biquad first_;
    Biquad second_;
};

}  // namespace somike::dsp
