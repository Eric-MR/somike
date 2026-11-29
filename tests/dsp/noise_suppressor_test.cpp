// The RNNoise wrapper: latency, alignment of the "strength" mix, resampled
// rates, odd block sizes and switching on and off.
#include <gtest/gtest.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <numbers>
#include <random>
#include <vector>

#include "somike/dsp/noise_suppressor.h"

namespace somike::dsp {
namespace {

std::vector<float> Noise(std::size_t samples, float amplitude, std::uint32_t seed = 7) {
    std::mt19937 rng(seed);
    std::uniform_real_distribution<float> dist(-amplitude, amplitude);
    std::vector<float> out(samples);
    for (float& s : out) s = dist(rng);
    return out;
}

std::vector<float> Sine(double hz, double rate, std::size_t samples, double amplitude = 0.25) {
    std::vector<float> out(samples);
    for (std::size_t i = 0; i < samples; ++i) {
        out[i] = static_cast<float>(amplitude * std::sin(2.0 * std::numbers::pi * hz * i / rate));
    }
    return out;
}

// Runs `in` (interleaved) through `ns` in blocks of `block` frames.
std::vector<float> Suppress(NoiseSuppressor& ns, std::vector<float> in, std::uint32_t channels, std::uint32_t block) {
    const std::size_t frames = in.size() / channels;
    for (std::size_t f = 0; f + block <= frames; f += block) {
        ns.Process(in.data() + f * channels, block);
    }
    return in;
}

double Rms(const std::vector<float>& v, std::size_t from, std::size_t to) {
    double sum = 0.0;
    for (std::size_t i = from; i < to; ++i) sum += double{v[i]} * v[i];
    return std::sqrt(sum / static_cast<double>(std::max<std::size_t>(1, to - from)));
}

// Lag (in samples) at which `out` best matches `in`.
std::size_t BestLag(const std::vector<float>& in, const std::vector<float>& out, std::size_t max_lag,
                    std::size_t from, std::size_t count) {
    std::size_t best = 0;
    double best_score = -1e300;
    for (std::size_t lag = 0; lag <= max_lag; ++lag) {
        double score = 0.0;
        for (std::size_t i = from; i < from + count; ++i) score += double{out[i]} * in[i - lag];
        if (score > best_score) {
            best_score = score;
            best = lag;
        }
    }
    return best;
}

TEST(NoiseSuppressorTest, DisabledDoesNothing) {
    NoiseSuppressor ns;
    ASSERT_TRUE(ns.Configure(48000, 1, 480));
    auto buffer = Noise(480, 0.1f);
    const auto original = buffer;
    EXPECT_FALSE(ns.Process(buffer.data(), 480));
    EXPECT_EQ(buffer, original);
    EXPECT_FALSE(ns.active());
    EXPECT_LT(ns.speech_probability(), 0.0f);
}

TEST(NoiseSuppressorTest, RejectsTooManyChannels) {
    NoiseSuppressor ns;
    EXPECT_FALSE(ns.Configure(48000, NoiseSuppressor::kMaxChannels + 1, 480));
    EXPECT_FALSE(ns.supported());
}

TEST(NoiseSuppressorTest, RemovesSteadyNoise) {
    NoiseSuppressor ns;
    ASSERT_TRUE(ns.Configure(48000, 1, 480));
    ns.SetEnabled(true);
    const auto noise = Noise(48000 * 3, 0.03f);  // ~ -35 dBFS RMS hiss
    const auto out = Suppress(ns, noise, 1, 480);
    const double before = Rms(noise, 96000, 144000);
    const double after = Rms(out, 96000, 144000);
    EXPECT_LT(after, before * 0.1) << "at least 20 dB less noise";
    EXPECT_GE(ns.speech_probability(), 0.0f);
}

TEST(NoiseSuppressorTest, ZeroStrengthIsTheOriginalDelayedByTwentyMilliseconds) {
    NoiseSuppressor ns;
    ASSERT_TRUE(ns.Configure(48000, 2, 480));
    ns.SetStrength(0.0f);
    ns.SetEnabled(true);
    std::vector<float> in(48000 * 2);
    const auto left = Noise(48000, 0.2f, 1);
    const auto right = Noise(48000, 0.2f, 2);
    for (std::size_t f = 0; f < 48000; ++f) {
        in[2 * f] = left[f];
        in[2 * f + 1] = right[f];
    }
    const auto out = Suppress(ns, in, 2, 480);
    EXPECT_EQ(ns.buffered_frames(), 0u) << "10 ms blocks need no extra buffering";
    // After the 20 ms fade-in: exactly the input, 960 frames later.
    for (std::size_t f = 2000; f < 48000; ++f) {
        ASSERT_NEAR(out[2 * f], in[2 * (f - 960)], 1e-5f) << f;
        ASSERT_NEAR(out[2 * f + 1], in[2 * (f - 960) + 1], 1e-5f) << f;
    }
}

TEST(NoiseSuppressorTest, OddBlockSizesStayContinuous) {
    NoiseSuppressor ns;
    ASSERT_TRUE(ns.Configure(48000, 1, 512));
    ns.SetStrength(0.0f);
    ns.SetEnabled(true);
    const auto in = Noise(256 * 400, 0.2f);
    const auto out = Suppress(ns, in, 1, 256);
    const std::size_t lag = 960 + ns.buffered_frames();
    EXPECT_LE(ns.buffered_frames(), NoiseSuppressor::kFrame);
    for (std::size_t i = 4000; i < out.size(); ++i) {
        ASSERT_NEAR(out[i], in[i - lag], 1e-5f) << i;
    }
}

TEST(NoiseSuppressorTest, WorksAt44100Hz) {
    // Latency: measured on noise (a tone would match at every period).
    NoiseSuppressor timing;
    ASSERT_TRUE(timing.Configure(44100, 1, 441));
    timing.SetStrength(0.0f);
    timing.SetEnabled(true);
    const auto noise = Noise(44100 * 2, 0.2f);
    const auto delayed = Suppress(timing, noise, 1, 441);
    EXPECT_EQ(timing.buffered_frames(), 0u);
    // 960 frames at 48 kHz = 882 at 44.1 kHz, plus the two resampling filters.
    const std::size_t lag = BestLag(noise, delayed, 1200, 20000, 20000);
    EXPECT_GE(lag, 882u);
    EXPECT_LE(lag, 882u + 40u);

    // Level: a tone in the voice band keeps its level through both resamplers.
    NoiseSuppressor level;
    ASSERT_TRUE(level.Configure(44100, 1, 441));
    level.SetStrength(0.0f);
    level.SetEnabled(true);
    const auto tone = Sine(700, 44100, 44100 * 2);
    const auto out = Suppress(level, tone, 1, 441);
    EXPECT_NEAR(Rms(out, 20000, 80000), Rms(tone, 20000, 80000), 0.002);
}

TEST(NoiseSuppressorTest, WorksAt16000HzAndRemovesNoise) {
    NoiseSuppressor ns;
    ASSERT_TRUE(ns.Configure(16000, 1, 160));
    ns.SetEnabled(true);
    const auto noise = Noise(16000 * 3, 0.03f);
    const auto out = Suppress(ns, noise, 1, 160);
    EXPECT_LT(Rms(out, 32000, 48000), Rms(noise, 32000, 48000) * 0.2);
}

TEST(NoiseSuppressorTest, SwitchingOffFadesBackToTheOriginal) {
    NoiseSuppressor ns;
    ASSERT_TRUE(ns.Configure(48000, 1, 480));
    ns.SetEnabled(true);
    auto first = Noise(48000, 0.05f);
    Suppress(ns, first, 1, 480);
    ns.SetEnabled(false);
    auto fade = Noise(4800, 0.05f, 3);
    Suppress(ns, fade, 1, 480);  // 100 ms: longer than the 20 ms fade
    EXPECT_FALSE(ns.active());
    auto after = Noise(480, 0.05f, 4);
    const auto original = after;
    EXPECT_FALSE(ns.Process(after.data(), 480));
    EXPECT_EQ(after, original);
}

TEST(NoiseSuppressorTest, SwitchingDoesNotClick) {
    NoiseSuppressor ns;
    ASSERT_TRUE(ns.Configure(48000, 1, 480));
    // A quiet steady tone; switching on and off must not produce jumps far
    // beyond the tone's own sample-to-sample steps.
    auto tone = Sine(200, 48000, 48000, 0.1);
    std::vector<float> out = tone;
    for (std::size_t f = 0; f < 48000; f += 480) {
        ns.SetEnabled((f / 4800) % 2 == 1);
        ns.Process(out.data() + f, 480);
    }
    float max_step = 0.0f;
    for (std::size_t i = 1; i < out.size(); ++i) max_step = std::max(max_step, std::abs(out[i] - out[i - 1]));
    const float tone_step = static_cast<float>(0.1 * 2.0 * std::numbers::pi * 200 / 48000);
    EXPECT_LT(max_step, tone_step * 6.0f);
}

}  // namespace
}  // namespace somike::dsp
