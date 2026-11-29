#include <gtest/gtest.h>

#include <algorithm>
#include <cmath>
#include <limits>
#include <numbers>
#include <vector>

#include "somike/dsp/voice_chain.h"
#include "somike/protocol/shared_ring.h"

namespace somike::dsp {
namespace {

constexpr std::uint32_t kRate = 48000;
constexpr std::uint32_t kBlock = 480;

std::vector<float> Sine(double hz, std::size_t frames, double amplitude, std::uint32_t channels = 1) {
    std::vector<float> out(frames * channels);
    for (std::size_t f = 0; f < frames; ++f) {
        const float v = static_cast<float>(amplitude * std::sin(2.0 * std::numbers::pi * hz * f / kRate));
        for (std::uint32_t c = 0; c < channels; ++c) out[f * channels + c] = v;
    }
    return out;
}

std::vector<float> ProcessAll(VoiceChain& chain, std::vector<float> in, std::uint32_t channels = 1) {
    const std::size_t frames = in.size() / channels;
    for (std::size_t f = 0; f + kBlock <= frames; f += kBlock) {
        chain.Process(in.data() + f * channels, kBlock);
    }
    return in;
}

float Peak(const std::vector<float>& v, std::size_t from = 0) {
    float p = 0.0f;
    for (std::size_t i = from; i < v.size(); ++i) p = std::max(p, std::abs(v[i]));
    return p;
}

void Prepare(VoiceChain& chain, const VoiceParams& params, std::uint32_t channels = 1) {
    EXPECT_TRUE(chain.Configure(kRate, channels, kBlock));
    chain.SetParams(params);
    chain.Reset();
}

TEST(VoiceChainTest, BypassLeavesTheMicrophoneUntouched) {
    VoiceChain chain;
    Prepare(chain, VoiceParams::Bypass());
    EXPECT_TRUE(chain.idle());
    auto block = Sine(440, kBlock, 0.3);
    const auto original = block;
    EXPECT_FALSE(chain.Process(block.data(), kBlock));
    EXPECT_EQ(block, original);
    // ... but still meters it.
    EXPECT_NEAR(chain.meter().level_db, 20.0f * std::log10(0.3f), 0.1f);
}

TEST(VoiceChainTest, DefaultSettingsOnlyCatchPeaks) {
    VoiceChain chain;
    Prepare(chain, VoiceParams{});  // limiter only
    EXPECT_FALSE(chain.idle());
    const auto normal = Sine(440, kRate, 0.5);
    EXPECT_EQ(ProcessAll(chain, normal), normal);
}

TEST(VoiceChainTest, VolumeMakesItLouderAndQuieter) {
    VoiceParams louder = VoiceParams::Bypass();
    louder.gain_db = 6.0f;
    VoiceChain up;
    Prepare(up, louder);
    const auto out_up = ProcessAll(up, Sine(440, kRate, 0.1));
    EXPECT_NEAR(Peak(out_up, kRate / 2), 0.1f * std::pow(10.0f, 6.0f / 20.0f), 0.002f);

    VoiceParams quieter = VoiceParams::Bypass();
    quieter.gain_db = -12.0f;
    VoiceChain down;
    Prepare(down, quieter);
    const auto out_down = ProcessAll(down, Sine(440, kRate, 0.4));
    EXPECT_NEAR(Peak(out_down, kRate / 2), 0.4f * std::pow(10.0f, -12.0f / 20.0f), 0.002f);
}

TEST(VoiceChainTest, MaximumVolumeWithTheLimiterNeverClips) {
    VoiceParams loud;
    loud.gain_db = kVoiceMaxGainDb;
    loud.limiter = true;
    VoiceChain chain;
    Prepare(chain, loud, 2);
    const auto out = ProcessAll(chain, Sine(300, kRate, 0.5, 2), 2);
    EXPECT_LE(Peak(out), std::pow(10.0f, -1.0f / 20.0f) + 1e-5f);
    EXPECT_GT(chain.meter().reduction_db, 10.0f);
}

TEST(VoiceChainTest, HighPassRemovesRumbleAndKeepsTheVoice) {
    VoiceParams params = VoiceParams::Bypass();
    params.high_pass = true;
    VoiceChain rumble_chain;
    Prepare(rumble_chain, params);
    const auto rumble = ProcessAll(rumble_chain, Sine(30, kRate, 0.5));
    EXPECT_LT(Peak(rumble, kRate / 2), 0.5f * 0.05f) << "30 Hz: more than 26 dB down";

    VoiceChain voice_chain;
    Prepare(voice_chain, params);
    const auto voice = ProcessAll(voice_chain, Sine(1000, kRate, 0.5));
    EXPECT_NEAR(Peak(voice, kRate / 2), 0.5f, 0.01f);
}

TEST(VoiceChainTest, ChangingTheVolumeIsSmooth) {
    VoiceChain chain;
    Prepare(chain, VoiceParams::Bypass());
    auto signal = Sine(100, kRate, 0.05);
    for (std::size_t f = 0; f + kBlock <= signal.size(); f += kBlock) {
        if (f == kRate / 2) {
            VoiceParams p = VoiceParams::Bypass();
            p.gain_db = 24.0f;
            chain.SetParams(p);
        }
        chain.Process(signal.data() + f, kBlock);
    }
    float max_step = 0.0f;
    for (std::size_t i = 1; i < signal.size(); ++i) {
        max_step = std::max(max_step, std::abs(signal[i] - signal[i - 1]));
    }
    // A jump from x1 to x16 would step by ~0.75 at once; a 20 ms ramp stays tiny.
    EXPECT_LT(max_step, 0.12f);
}

TEST(VoiceChainTest, GateFollowsTheMeteredLevel) {
    VoiceParams params = VoiceParams::Bypass();
    params.gate = true;
    params.gate_threshold_db = -30.0f;
    params.gain_db = 12.0f;  // -40 dBFS input becomes -28: above the threshold
    VoiceChain chain;
    Prepare(chain, params);
    const auto out = ProcessAll(chain, Sine(300, kRate, 0.01));
    EXPECT_TRUE(chain.meter().gate_open);
    EXPECT_NEAR(chain.meter().level_db, 20.0f * std::log10(0.01f * 3.981f), 0.2f);
    EXPECT_GT(Peak(out, kRate / 2), 0.03f);

    params.gain_db = 0.0f;  // now -40 dBFS: below
    chain.SetParams(params);
    const auto muted = ProcessAll(chain, Sine(300, kRate, 0.01));
    EXPECT_FALSE(chain.meter().gate_open);
    EXPECT_LT(Peak(muted, kRate / 2), 1e-4f);
}

TEST(VoiceChainTest, NoiseSuppressionReportsItselfInTheMeter) {
    VoiceParams params = VoiceParams::Bypass();
    params.noise_suppression = true;
    VoiceChain chain;
    Prepare(chain, params);
    ProcessAll(chain, Sine(300, kRate / 10, 0.1));
    EXPECT_NE(chain.meter().active_flags & protocol::kVoiceNoiseSuppression, 0u);
    EXPECT_GE(chain.meter().speech, 0.0f);
}

TEST(VoiceChainTest, GarbageInputNeverComesOutAsGarbage) {
    VoiceChain chain;
    Prepare(chain, VoiceParams::Recommended());
    std::vector<float> block(kBlock, std::numeric_limits<float>::quiet_NaN());
    block[3] = std::numeric_limits<float>::infinity();
    chain.Process(block.data(), kBlock);
    for (float s : block) {
        ASSERT_TRUE(std::isfinite(s));
        ASSERT_LE(std::abs(s), 1.0f);
    }
    // ... and the chain recovers.
    const auto out = ProcessAll(chain, Sine(1000, kRate, 0.1));
    for (float s : out) ASSERT_TRUE(std::isfinite(s));
}

// Regression: one NaN used to stay in the filter state. The output was then
// "cleaned" to silence for good, i.e. a dead microphone.
TEST(VoiceChainTest, TheMicrophoneComesBackAfterGarbageInput) {
    VoiceParams filters = VoiceParams::Recommended();
    filters.noise_suppression = false;
    VoiceParams suppression = VoiceParams::Recommended();
    suppression.suppression = 0.3f;  // keeps part of the original, so a tone stays audible
    for (const VoiceParams& params : {filters, suppression}) {
        for (const float garbage : {std::numeric_limits<float>::quiet_NaN(), std::numeric_limits<float>::infinity(),
                                    -std::numeric_limits<float>::infinity(), 1e30f}) {
            VoiceChain chain;
            Prepare(chain, params);
            std::vector<float> block(kBlock, garbage);
            chain.Process(block.data(), kBlock);
            const auto out = ProcessAll(chain, Sine(500, kRate * 2, 0.1));
            EXPECT_GT(Peak(out, kRate), 0.02f) << "dead after " << garbage;
        }
    }
}

TEST(VoiceChainTest, RecommendedSettingsWorkOnEveryCommonFormat) {
    for (const std::uint32_t rate : {8000u, 16000u, 24000u, 32000u, 44100u, 48000u, 96000u}) {
        for (const std::uint32_t channels : {1u, 2u, 4u}) {
            VoiceChain chain;
            const std::uint32_t block = rate / 100;
            ASSERT_TRUE(chain.Configure(rate, channels, block)) << rate << "/" << channels;
            chain.SetParams(VoiceParams::Recommended());
            EXPECT_TRUE(chain.noise_suppressor().supported()) << rate << "/" << channels;
            std::vector<float> buffer(std::size_t{block} * channels, 0.01f);
            for (int i = 0; i < 20; ++i) {
                EXPECT_TRUE(chain.Process(buffer.data(), block));
            }
        }
    }
}

}  // namespace
}  // namespace somike::dsp
