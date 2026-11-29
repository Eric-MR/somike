#include <gtest/gtest.h>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <vector>

#include "somike/dsp/rational_resampler.h"

namespace somike::dsp {
namespace {

std::vector<float> Sine(double hz, double rate, std::size_t samples, double amplitude = 0.5) {
    std::vector<float> out(samples);
    for (std::size_t i = 0; i < samples; ++i) {
        out[i] = static_cast<float>(amplitude * std::sin(2.0 * std::numbers::pi * hz * i / rate));
    }
    return out;
}

// Resamples in engine-sized blocks, like the noise suppressor does.
std::vector<float> ResampleBlocks(RationalResampler& r, const std::vector<float>& in, std::size_t block) {
    std::vector<float> out;
    std::vector<float> scratch(r.MaxOutput(block));
    for (std::size_t i = 0; i < in.size(); i += block) {
        const std::size_t n = std::min(block, in.size() - i);
        const std::size_t written = r.Process(in.data() + i, n, scratch.data());
        EXPECT_LE(written, r.MaxOutput(n));
        out.insert(out.end(), scratch.begin(), scratch.begin() + static_cast<std::ptrdiff_t>(written));
    }
    return out;
}

double Rms(const std::vector<float>& v, std::size_t from, std::size_t to) {
    double sum = 0.0;
    for (std::size_t i = from; i < to; ++i) sum += double{v[i]} * v[i];
    return std::sqrt(sum / static_cast<double>(to - from));
}

// Amplitude of `hz` in `v` (single-bin DFT over a whole number of periods).
double ToneAmplitude(const std::vector<float>& v, double hz, double rate, std::size_t from, std::size_t count) {
    double re = 0.0, im = 0.0;
    for (std::size_t i = 0; i < count; ++i) {
        const double phase = 2.0 * std::numbers::pi * hz * static_cast<double>(i) / rate;
        re += v[from + i] * std::cos(phase);
        im += v[from + i] * std::sin(phase);
    }
    return 2.0 * std::hypot(re, im) / static_cast<double>(count);
}

TEST(RationalResamplerTest, SameRateIsACopy) {
    RationalResampler r;
    ASSERT_TRUE(r.Configure(48000, 48000));
    EXPECT_TRUE(r.identity());
    const auto in = Sine(1000, 48000, 480);
    std::vector<float> out(480);
    EXPECT_EQ(r.Process(in.data(), in.size(), out.data()), 480u);
    EXPECT_EQ(out, in);
}

TEST(RationalResamplerTest, ReducesTheRatio) {
    RationalResampler r;
    ASSERT_TRUE(r.Configure(44100, 48000));
    EXPECT_EQ(r.up(), 160u);
    EXPECT_EQ(r.down(), 147u);
}

TEST(RationalResamplerTest, RejectsRatiosThatNeedTooManyBranches) {
    RationalResampler r;
    EXPECT_FALSE(r.Configure(47999, 48000));
    EXPECT_FALSE(r.Configure(0, 48000));
}

TEST(RationalResamplerTest, TenMillisecondBlocksMapExactly) {
    // The common engine periods turn into exactly one 10 ms frame at 48 kHz.
    for (const std::uint32_t rate : {8000u, 16000u, 32000u, 44100u, 96000u}) {
        RationalResampler r;
        ASSERT_TRUE(r.Configure(rate, 48000)) << rate;
        const auto in = Sine(300, rate, rate / 100 * 20);
        const auto out = ResampleBlocks(r, in, rate / 100);
        EXPECT_EQ(out.size(), 480u * 20) << rate;
    }
}

TEST(RationalResamplerTest, KeepsAToneAt441To48) {
    RationalResampler r;
    ASSERT_TRUE(r.Configure(44100, 48000));
    const auto in = Sine(1000, 44100, 44100);
    const auto out = ResampleBlocks(r, in, 441);
    ASSERT_GT(out.size(), 40000u);
    // 1 kHz has exactly 48 samples per period at 48 kHz: 30 000 samples = 625 periods.
    EXPECT_NEAR(ToneAmplitude(out, 1000, 48000, 9600, 30000), 0.5, 0.005);
}

TEST(RationalResamplerTest, RoundTripKeepsTheLevel) {
    RationalResampler up;
    RationalResampler down;
    ASSERT_TRUE(up.Configure(16000, 48000));
    ASSERT_TRUE(down.Configure(48000, 16000));
    const auto in = Sine(440, 16000, 16000);
    const auto mid = ResampleBlocks(up, in, 160);
    const auto out = ResampleBlocks(down, mid, 480);
    EXPECT_NEAR(Rms(out, 4000, 15000), Rms(in, 4000, 15000), 0.003);
}

TEST(RationalResamplerTest, RemovesContentAboveTheNewNyquist) {
    RationalResampler down;
    ASSERT_TRUE(down.Configure(48000, 16000));
    const auto in = Sine(12000, 48000, 48000);  // would alias to 4 kHz
    const auto out = ResampleBlocks(down, in, 480);
    EXPECT_LT(Rms(out, 2000, out.size()), 0.5 / std::sqrt(2.0) * 1e-3);  // < -60 dB
}

TEST(RationalResamplerTest, PassesTheVoiceBand) {
    RationalResampler down;
    ASSERT_TRUE(down.Configure(48000, 16000));
    const auto in = Sine(6000, 48000, 48000);  // 6 kHz: within 90 % of the 8 kHz Nyquist
    const auto out = ResampleBlocks(down, in, 480);
    EXPECT_NEAR(ToneAmplitude(out, 6000, 16000, 2000, 8000), 0.5, 0.01);
}

}  // namespace
}  // namespace somike::dsp
