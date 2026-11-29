#include <gtest/gtest.h>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <vector>

#include "somike/dsp/dynamics.h"

namespace somike::dsp {
namespace {

constexpr float kRate = 48000.0f;

std::vector<float> Sine(float amplitude, float hz, std::size_t frames, std::uint32_t channels = 1) {
    std::vector<float> out(frames * channels);
    for (std::size_t f = 0; f < frames; ++f) {
        const float v = amplitude * std::sin(2.0f * std::numbers::pi_v<float> * hz * f / kRate);
        for (std::uint32_t c = 0; c < channels; ++c) {
            out[f * channels + c] = v;
        }
    }
    return out;
}

float Peak(const std::vector<float>& v, std::size_t from = 0) {
    float p = 0.0f;
    for (std::size_t i = from; i < v.size(); ++i) p = std::max(p, std::abs(v[i]));
    return p;
}

// ------------------------------------------------------------------ gate
TEST(NoiseGateTest, DisabledLeavesTheSignalAlone) {
    NoiseGate gate;
    gate.Configure(kRate);
    auto signal = Sine(0.001f, 440.0f, 4800);
    const auto original = signal;
    EXPECT_FALSE(gate.Process(signal.data(), 4800, 1));
    EXPECT_EQ(signal, original);
    EXPECT_TRUE(gate.open());
}

TEST(NoiseGateTest, MutesQuietNoiseAfterTheHold) {
    NoiseGate gate;
    gate.Configure(kRate);
    gate.SetThreshold(-40.0f);
    gate.SetEnabled(true);
    auto quiet = Sine(0.001f, 440.0f, 48000);  // -60 dBFS
    ASSERT_TRUE(gate.Process(quiet.data(), 48000, 1));
    EXPECT_FALSE(gate.open());
    // 200 ms hold + release: the last half second is silent.
    EXPECT_LT(Peak(quiet, 24000), 1e-5f);
}

TEST(NoiseGateTest, PassesSpeechLevelUntouched) {
    NoiseGate gate;
    gate.Configure(kRate);
    gate.SetThreshold(-40.0f);
    gate.SetEnabled(true);
    auto loud = Sine(0.1f, 440.0f, 9600);  // -20 dBFS
    const auto original = loud;
    gate.Process(loud.data(), 9600, 1);
    EXPECT_TRUE(gate.open());
    for (std::size_t i = 0; i < loud.size(); ++i) {
        ASSERT_FLOAT_EQ(loud[i], original[i]) << i;
    }
}

TEST(NoiseGateTest, HysteresisKeepsItOpenJustBelowTheThreshold) {
    NoiseGate gate;
    gate.Configure(kRate);
    gate.SetThreshold(-40.0f);
    gate.SetEnabled(true);
    auto open = Sine(0.1f, 440.0f, 4800);
    gate.Process(open.data(), 4800, 1);
    // -43 dBFS: below the open threshold, above the close threshold (-46).
    auto between = Sine(0.0071f, 440.0f, 48000);
    gate.Process(between.data(), 48000, 1);
    EXPECT_TRUE(gate.open());
    EXPECT_GT(Peak(between, 40000), 0.006f);
}

TEST(NoiseGateTest, IsLinkedAcrossChannels) {
    NoiseGate gate;
    gate.Configure(kRate);
    gate.SetThreshold(-40.0f);
    gate.SetEnabled(true);
    // Left loud, right quiet: both stay open because the left one is speech.
    std::vector<float> stereo(9600 * 2);
    for (std::size_t f = 0; f < 9600; ++f) {
        stereo[2 * f] = 0.1f * std::sin(0.05f * f);
        stereo[2 * f + 1] = 0.0001f * std::sin(0.05f * f);
    }
    const auto original = stereo;
    gate.Process(stereo.data(), 9600, 2);
    EXPECT_EQ(stereo, original);
}

// ------------------------------------------------------------------ compressor
TEST(CompressorTest, StaticCurveFollowsThresholdRatioAndKnee) {
    Compressor compressor;
    compressor.Configure(kRate);  // -20 dB, 3:1, 10 dB knee
    EXPECT_FLOAT_EQ(compressor.StaticCurve(-40.0f), -40.0f);  // below the knee
    EXPECT_FLOAT_EQ(compressor.StaticCurve(-25.0f), -25.0f);  // knee start
    EXPECT_NEAR(compressor.StaticCurve(-14.0f), -20.0f + 6.0f / 3.0f, 1e-4f);  // above the knee
    EXPECT_NEAR(compressor.StaticCurve(-15.0f), -20.0f + 5.0f / 3.0f, 1e-4f);  // knee end
    // Continuous and monotonic through the knee.
    float previous = compressor.StaticCurve(-30.0f);
    for (float x = -29.9f; x < -10.0f; x += 0.1f) {
        const float y = compressor.StaticCurve(x);
        EXPECT_GE(y, previous - 1e-5f);
        EXPECT_LT(y - previous, 0.11f);
        previous = y;
    }
}

TEST(CompressorTest, DisabledLeavesTheSignalAlone) {
    Compressor compressor;
    compressor.Configure(kRate);
    auto signal = Sine(0.5f, 440.0f, 4800);
    const auto original = signal;
    EXPECT_FALSE(compressor.Process(signal.data(), 4800, 1));
    EXPECT_EQ(signal, original);
}

TEST(CompressorTest, EvensOutLoudAndQuietSpeech) {
    Compressor loud_side;
    loud_side.Configure(kRate);
    loud_side.SetEnabled(true);
    loud_side.Reset();
    auto loud = Sine(0.5f, 300.0f, 48000);  // -6 dBFS peaks
    loud_side.Process(loud.data(), 48000, 1);

    Compressor quiet_side;
    quiet_side.Configure(kRate);
    quiet_side.SetEnabled(true);
    quiet_side.Reset();
    auto quiet = Sine(0.02f, 300.0f, 48000);  // -34 dBFS peaks
    quiet_side.Process(quiet.data(), 48000, 1);

    const float in_range = 20.0f * std::log10(0.5f / 0.02f);
    const float out_range = 20.0f * std::log10(Peak(loud, 24000) / Peak(quiet, 24000));
    EXPECT_LT(out_range, in_range - 5.0f);   // clearly compressed
    EXPECT_GT(Peak(quiet, 24000), 0.02f * 1.8f);  // make-up gain lifts quiet speech
    EXPECT_GT(loud_side.block_reduction_db(), 3.0f);
}

// ------------------------------------------------------------------ limiter
TEST(PeakLimiterTest, NeverExceedsTheCeiling) {
    PeakLimiter limiter;
    limiter.Configure(kRate, -1.0f);
    limiter.SetEnabled(true);
    auto hot = Sine(2.0f, 200.0f, 48000, 2);  // +6 dBFS
    limiter.Process(hot.data(), 48000, 2);
    EXPECT_LE(Peak(hot), limiter.ceiling() + 1e-6f);
    EXPECT_GT(Peak(hot), limiter.ceiling() * 0.98f);
    EXPECT_GT(limiter.block_reduction_db(), 6.0f);
}

TEST(PeakLimiterTest, LeavesSignalsBelowTheCeilingAlone) {
    PeakLimiter limiter;
    limiter.Configure(kRate, -1.0f);
    limiter.SetEnabled(true);
    auto normal = Sine(0.5f, 200.0f, 9600);
    const auto original = normal;
    limiter.Process(normal.data(), 9600, 1);
    EXPECT_EQ(normal, original);
    EXPECT_EQ(limiter.block_reduction_db(), 0.0f);
}

TEST(PeakLimiterTest, RecoversAfterALoudBurst) {
    PeakLimiter limiter;
    limiter.Configure(kRate, -1.0f);
    limiter.SetEnabled(true);
    auto burst = Sine(4.0f, 200.0f, 4800);
    limiter.Process(burst.data(), 4800, 1);
    auto after = Sine(0.5f, 200.0f, 48000);
    limiter.Process(after.data(), 48000, 1);
    // A second later the gain is back to unity.
    EXPECT_NEAR(Peak(after, 40000), 0.5f, 0.005f);
}

}  // namespace
}  // namespace somike::dsp

namespace somike::dsp {
namespace {

// Regression: float one-pole recoveries used to stall a hair below unity, so
// a stage that had worked once never became idle again.
TEST(DynamicsIdleTest, StagesBecomeIdleAgainAfterWorking) {
    PeakLimiter limiter;
    limiter.Configure(kRate, -1.0f);
    limiter.SetEnabled(true);
    auto burst = Sine(4.0f, 200.0f, 4800);
    limiter.Process(burst.data(), 4800, 1);
    limiter.SetEnabled(false);
    auto quiet = Sine(0.1f, 200.0f, 96000);
    limiter.Process(quiet.data(), 96000, 1);
    EXPECT_TRUE(limiter.idle());

    NoiseGate gate;
    gate.Configure(kRate);
    gate.SetThreshold(-20.0f);
    gate.SetEnabled(true);
    auto below = Sine(0.01f, 200.0f, 48000);
    gate.Process(below.data(), 48000, 1);
    gate.SetEnabled(false);
    gate.Process(below.data(), 48000, 1);
    EXPECT_TRUE(gate.idle());

    Compressor compressor;
    compressor.Configure(kRate);
    compressor.SetEnabled(true);
    auto loud = Sine(0.5f, 200.0f, 48000);
    compressor.Process(loud.data(), 48000, 1);
    compressor.SetEnabled(false);
    compressor.Process(loud.data(), 48000, 1);
    EXPECT_TRUE(compressor.idle());
}

}  // namespace
}  // namespace somike::dsp
