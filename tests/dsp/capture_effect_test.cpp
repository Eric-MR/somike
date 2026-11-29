// What the APO does to a microphone buffer: voice settings from the shared
// region, then app audio mixed in. RingWriter/PublishVoiceParams play the app.
#include <gtest/gtest.h>

#include <cmath>
#include <vector>

#include "somike/dsp/capture_effect.h"
#include "somike/dsp/ring_writer.h"
#include "somike/dsp/voice_settings.h"
#include "support/test_region.h"

namespace somike::dsp {
namespace {

constexpr std::uint32_t kFrames = 480;

class CaptureEffectTest : public ::testing::Test {
protected:
    void SetUp() override {
        ASSERT_TRUE(effect.Configure({48000, 2}, kFrames));
    }

    // One engine period of a constant microphone signal.
    std::vector<float> Block(float level) { return std::vector<float>(kFrames * 2, level); }

    bool Process(std::vector<float>& buffer, bool silent = false) {
        now += 10;
        return effect.Process(buffer.data(), kFrames, silent, now);
    }

    test::TestRegion region;
    RingWriter writer{region.span()};
    CaptureEffect effect;
    std::uint64_t now = 100'000;
};

TEST_F(CaptureEffectTest, WithoutSettingsTheMicrophonePassesThrough) {
    effect.Attach(region.span(), true);
    auto buffer = Block(0.25f);
    EXPECT_FALSE(Process(buffer));
    EXPECT_EQ(buffer, Block(0.25f));
}

TEST_F(CaptureEffectTest, VoiceSettingsApplyWithoutTheAppRouting) {
    VoiceParams params = VoiceParams::Bypass();
    params.gain_db = 6.0206f;  // x2
    PublishVoiceParams(region.span(), params);
    effect.Attach(region.span(), true);

    auto buffer = Block(0.1f);
    for (int i = 0; i < 20; ++i) {  // let the 20 ms gain ramp settle
        buffer = Block(0.1f);
        EXPECT_TRUE(Process(buffer));
    }
    EXPECT_NEAR(buffer.back(), 0.2f, 1e-4f);
}

TEST_F(CaptureEffectTest, SettingsChangesArePickedUpWhileRunning) {
    effect.Attach(region.span(), true);
    auto buffer = Block(0.1f);
    EXPECT_FALSE(Process(buffer));

    VoiceParams params = VoiceParams::Bypass();
    params.gain_db = -6.0206f;
    PublishVoiceParams(region.span(), params);
    for (int i = 0; i < 20; ++i) {
        buffer = Block(0.1f);
        Process(buffer);
    }
    EXPECT_NEAR(buffer.back(), 0.05f, 1e-4f);

    PublishVoiceParams(region.span(), VoiceParams::Bypass());
    for (int i = 0; i < 40; ++i) {
        buffer = Block(0.1f);
        Process(buffer);
    }
    EXPECT_FALSE(Process(buffer = Block(0.1f))) << "back to bypass once the ramp is done";
}

TEST_F(CaptureEffectTest, SilentBuffersBecomeRealZerosWhileProcessing) {
    PublishVoiceParams(region.span(), VoiceParams{});
    effect.Attach(region.span(), true);
    std::vector<float> buffer(kFrames * 2, 12345.0f);  // undefined contents
    EXPECT_TRUE(Process(buffer, /*silent=*/true));
    for (float s : buffer) {
        ASSERT_EQ(s, 0.0f);
    }
}

TEST_F(CaptureEffectTest, AppAudioIsMixedInAfterTheVoiceChain) {
    VoiceParams params = VoiceParams::Bypass();
    params.gain_db = -6.0206f;  // halves the microphone only
    PublishVoiceParams(region.span(), params);
    effect.Attach(region.span(), true);

    writer.SetGains(1.0f, 1.0f);
    writer.BeginSession(now);
    std::vector<float> app(48000 / 100 * 2, 0.3f);
    std::vector<float> buffer;
    for (int i = 0; i < 40; ++i) {
        writer.Write(app.data(), app.size() / 2, now + 10);
        buffer = Block(0.2f);
        Process(buffer);
    }
    // 0.2 * 0.5 (voice chain) + 0.3 (app audio, untouched by the chain).
    EXPECT_NEAR(buffer.back(), 0.4f, 1e-3f);
}

TEST_F(CaptureEffectTest, MeterIsPublishedOnlyWhileRequested) {
    effect.Attach(region.span(), true);
    auto buffer = Block(0.1f);
    Process(buffer);
    EXPECT_EQ(ReadVoiceMeter(region.span()).heartbeat_ms, 0u);

    RequestVoiceMeter(region.span(), now);
    for (int i = 0; i < 5; ++i) {
        buffer = Block(0.1f);
        Process(buffer);
    }
    const VoiceMeterSnapshot snapshot = ReadVoiceMeter(region.span());
    EXPECT_GT(snapshot.heartbeat_ms, 0u);
    EXPECT_NEAR(snapshot.meter.level_db, -20.0f, 0.1f);
    EXPECT_EQ(snapshot.meter.sample_rate, 48000u);
    EXPECT_EQ(snapshot.meter.channels, 2u);
}

TEST_F(CaptureEffectTest, DetachedEffectPassesThrough) {
    PublishVoiceParams(region.span(), VoiceParams::Recommended());
    // Never attached: no ring, no settings.
    auto buffer = Block(0.1f);
    EXPECT_FALSE(Process(buffer));
    EXPECT_EQ(buffer, Block(0.1f));
}

}  // namespace
}  // namespace somike::dsp
