// Voice settings transport: app (PublishVoiceParams) -> shared region ->
// APO (VoiceSettingsReader), and the level meter back.
#include <gtest/gtest.h>

#include <cmath>
#include <limits>

#include "somike/dsp/detail/atomic_field.h"
#include "somike/dsp/ring_writer.h"
#include "somike/dsp/voice_settings.h"
#include "somike/protocol/shared_ring.h"
#include "support/test_region.h"

namespace somike::dsp {
namespace {

namespace proto = somike::protocol;

class VoiceSettingsTest : public ::testing::Test {
protected:
    test::TestRegion region;
    RingWriter writer{region.span()};  // initialises the header
    VoiceSettingsReader reader;
};

TEST_F(VoiceSettingsTest, NothingPublishedMeansBypass) {
    reader.Attach(region.span(), true);
    VoiceParams params;
    params.gain_db = 7.0f;
    ASSERT_TRUE(reader.Poll(params));  // the first poll always reports
    EXPECT_EQ(params, VoiceParams::Bypass());
    EXPECT_TRUE(IsBypass(params));
    EXPECT_FALSE(reader.Poll(params));
}

TEST_F(VoiceSettingsTest, DefaultsAreNotBypassBecauseOfTheLimiter) {
    EXPECT_FALSE(IsBypass(VoiceParams{}));
    EXPECT_TRUE(IsBypass(VoiceParams::Bypass()));
}

TEST_F(VoiceSettingsTest, PublishedSettingsReachTheReader) {
    reader.Attach(region.span(), true);
    VoiceParams params;
    reader.Poll(params);

    VoiceParams wanted = VoiceParams::Recommended();
    wanted.gain_db = 6.5f;
    wanted.gate = true;
    wanted.gate_threshold_db = -42.0f;
    wanted.suppression = 0.75f;
    PublishVoiceParams(region.span(), wanted);

    ASSERT_TRUE(reader.Poll(params));
    EXPECT_EQ(params, wanted);
    EXPECT_FALSE(reader.Poll(params)) << "unchanged settings are not reported again";

    VoiceParams read_back;
    ASSERT_TRUE(ReadPublishedVoiceParams(region.span(), read_back));
    EXPECT_EQ(read_back, wanted);
}

TEST_F(VoiceSettingsTest, RepublishingTheSameValuesIsNotAChange) {
    reader.Attach(region.span(), true);
    VoiceParams params;
    PublishVoiceParams(region.span(), VoiceParams{});
    ASSERT_TRUE(reader.Poll(params));
    PublishVoiceParams(region.span(), VoiceParams{});
    EXPECT_FALSE(reader.Poll(params));
}

TEST_F(VoiceSettingsTest, OutOfRangeAndNanValuesAreSanitised) {
    VoiceParams wild;
    wild.gain_db = 300.0f;
    wild.suppression = std::numeric_limits<float>::quiet_NaN();
    wild.gate_threshold_db = -1000.0f;
    PublishVoiceParams(region.span(), wild);

    // A hostile writer may also put raw garbage into the block.
    proto::VoiceBlock& block = proto::HeaderOf(region.data())->voice;
    detail::StoreRelaxed(block.gain_db_bits, detail::FloatToBits(std::numeric_limits<float>::infinity()));

    reader.Attach(region.span(), true);
    VoiceParams params;
    ASSERT_TRUE(reader.Poll(params));
    EXPECT_EQ(params.gain_db, 0.0f);  // non-finite -> default
    EXPECT_EQ(params.suppression, 1.0f);
    EXPECT_EQ(params.gate_threshold_db, kVoiceMinGateDb);
}

TEST_F(VoiceSettingsTest, AWriteInProgressKeepsThePreviousSettings) {
    reader.Attach(region.span(), true);
    VoiceParams first;
    first.gain_db = 3.0f;
    PublishVoiceParams(region.span(), first);
    VoiceParams params;
    ASSERT_TRUE(reader.Poll(params));

    // Simulate the app stopped in the middle of a write: odd sequence.
    proto::VoiceBlock& block = proto::HeaderOf(region.data())->voice;
    const std::uint32_t sequence = detail::LoadRelaxed(block.sequence);
    detail::StoreRelaxed(block.sequence, sequence + 1);
    detail::StoreRelaxed(block.gain_db_bits, detail::FloatToBits(-20.0f));
    EXPECT_FALSE(reader.Poll(params));
    EXPECT_EQ(params.gain_db, 3.0f);

    // The next publish recovers (the writer rounds the odd counter up).
    VoiceParams second;
    second.gain_db = -5.0f;
    PublishVoiceParams(region.span(), second);
    ASSERT_TRUE(reader.Poll(params));
    EXPECT_EQ(params.gain_db, -5.0f);
}

TEST_F(VoiceSettingsTest, IncompatibleHeaderMeansBypass) {
    PublishVoiceParams(region.span(), VoiceParams::Recommended());
    proto::HeaderOf(region.data())->version = 99;
    reader.Attach(region.span(), true);
    VoiceParams params;
    ASSERT_TRUE(reader.Poll(params));
    EXPECT_EQ(params, VoiceParams::Bypass());
}

TEST_F(VoiceSettingsTest, UninitialisedRegionIsNeverWritten) {
    test::TestRegion blank;  // all zero: no header yet
    PublishVoiceParams(blank.span(), VoiceParams::Recommended());
    EXPECT_EQ(proto::HeaderOf(blank.data())->voice.magic, 0u);
}

TEST_F(VoiceSettingsTest, MeterIsOnlyPublishedOnRequest) {
    reader.Attach(region.span(), true);
    EXPECT_FALSE(reader.MeterRequested(10'000));

    RequestVoiceMeter(region.span(), 10'000);
    EXPECT_TRUE(reader.MeterRequested(10'500));
    EXPECT_FALSE(reader.MeterRequested(12'000));

    VoiceMeter meter;
    meter.level_db = -23.5f;
    meter.output_db = -20.0f;
    meter.reduction_db = 4.0f;
    meter.speech = 0.9f;
    meter.gate_open = false;
    meter.active_flags = proto::kVoiceNoiseSuppression | proto::kVoiceGate;
    meter.sample_rate = 48000;
    meter.channels = 2;
    reader.PublishMeter(meter, 10'030);

    const VoiceMeterSnapshot snapshot = ReadVoiceMeter(region.span());
    EXPECT_EQ(snapshot.heartbeat_ms, 10'030u);
    EXPECT_FLOAT_EQ(snapshot.meter.level_db, -23.5f);
    EXPECT_FLOAT_EQ(snapshot.meter.output_db, -20.0f);
    EXPECT_FLOAT_EQ(snapshot.meter.reduction_db, 4.0f);
    EXPECT_FLOAT_EQ(snapshot.meter.speech, 0.9f);
    EXPECT_FALSE(snapshot.meter.gate_open);
    EXPECT_EQ(snapshot.meter.active_flags, proto::kVoiceNoiseSuppression | proto::kVoiceGate);
    EXPECT_EQ(snapshot.meter.sample_rate, 48000u);
    EXPECT_EQ(snapshot.meter.channels, 2u);
}

// The ring file outlives a reboot, GetTickCount64() does not: a heartbeat
// from before the reboot lies in the "future" and must not count as alive.
TEST_F(VoiceSettingsTest, MeterFreshnessSurvivesAReboot) {
    VoiceMeterSnapshot snapshot;
    EXPECT_FALSE(IsVoiceMeterFresh(snapshot, 1000, 500)) << "never published";
    snapshot.heartbeat_ms = 16'909'859;
    EXPECT_TRUE(IsVoiceMeterFresh(snapshot, 16'909'859, 500));
    EXPECT_TRUE(IsVoiceMeterFresh(snapshot, 16'910'359, 500));
    EXPECT_FALSE(IsVoiceMeterFresh(snapshot, 16'910'360, 500));
    EXPECT_FALSE(IsVoiceMeterFresh(snapshot, 60'000, 500)) << "left over from before a reboot";
}

TEST_F(VoiceSettingsTest, ReadOnlyReaderNeverWrites) {
    reader.Attach(region.span(), false);
    RequestVoiceMeter(region.span(), 1000);
    EXPECT_FALSE(reader.MeterRequested(1000));
    reader.PublishMeter(VoiceMeter{}, 1000);
    EXPECT_EQ(ReadVoiceMeter(region.span()).heartbeat_ms, 0u);
}

TEST_F(VoiceSettingsTest, GarbageMeterValuesAreClamped) {
    proto::VoiceMeterBlock& m = proto::HeaderOf(region.data())->voice_meter;
    m.level_db_bits = detail::FloatToBits(std::numeric_limits<float>::quiet_NaN());
    m.reduction_db_bits = detail::FloatToBits(-5.0f);
    m.active_flags = 0xFFFFFFFFu;
    const VoiceMeterSnapshot snapshot = ReadVoiceMeter(region.span());
    EXPECT_EQ(snapshot.meter.level_db, -100.0f);
    EXPECT_EQ(snapshot.meter.reduction_db, 0.0f);
    EXPECT_EQ(snapshot.meter.active_flags, proto::kVoiceKnownFlags);
}

}  // namespace
}  // namespace somike::dsp
