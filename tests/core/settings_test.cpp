#include <gtest/gtest.h>

#include <string>

#include "somike/core/settings.h"

namespace somike::core {
namespace {

TEST(Settings, RoundTripsThroughText) {
    Settings original;
    original.source_executable = L"Spotify Ü.exe";  // non-ASCII survives UTF-8
    original.microphone_id = L"{0.0.1.00000000}.{a1b2c3d4-1111-2222-3333-444455556666}";
    original.inject_gain = 1.25f;
    original.mute_microphone = true;

    EXPECT_EQ(ParseSettings(SerializeSettings(original)), original);
}

TEST(Settings, ParsesHandWrittenFiles) {
    const std::string text =
        "\xEF\xBB\xBF# comment\r\n"
        "  source = Discord.exe  \r\n"
        "; another comment\r\n"
        "inject_gain=0.5\r\n"
        "mute_microphone=yes\r\n"
        "unknown_key=whatever\r\n";
    const Settings settings = ParseSettings(text);
    EXPECT_EQ(settings.source_executable, L"Discord.exe");
    EXPECT_FLOAT_EQ(settings.inject_gain, 0.5f);
    EXPECT_TRUE(settings.mute_microphone);
    EXPECT_TRUE(settings.microphone_id.empty());
}

TEST(Settings, InvalidValuesKeepDefaults) {
    const Settings settings = ParseSettings("inject_gain=loud\nmute_microphone=maybe\n");
    EXPECT_FLOAT_EQ(settings.inject_gain, 1.0f);
    EXPECT_FALSE(settings.mute_microphone);
}

TEST(Settings, GainIsClamped) {
    EXPECT_FLOAT_EQ(ParseSettings("inject_gain=7.5").inject_gain, 2.0f);
    EXPECT_FLOAT_EQ(ParseSettings("inject_gain=-1").inject_gain, 0.0f);
}

TEST(Settings, EmptyTextYieldsDefaults) {
    EXPECT_EQ(ParseSettings(""), Settings{});
}

TEST(Settings, VoiceSettingsRoundTrip) {
    Settings original;
    original.voice.gain_db = 7.5f;
    original.voice.high_pass = true;
    original.voice.noise_suppression = true;
    original.voice.suppression = 0.75f;
    original.voice.gate = true;
    original.voice.gate_threshold_db = -42.5f;
    original.voice.compressor = true;
    original.voice.limiter = false;
    EXPECT_EQ(ParseSettings(SerializeSettings(original)), original);
}

TEST(Settings, OlderFilesKeepTheVoiceDefaults) {
    // A 1.0 settings file has no voice_* keys: nothing changes for the microphone
    // except the limiter, which only ever touches peaks above -1 dBFS.
    const Settings settings = ParseSettings("source=Spotify.exe\ninject_gain=1.00\nmute_microphone=false\n");
    EXPECT_EQ(settings.voice, dsp::VoiceParams{});
}

TEST(Settings, VoiceValuesAreClamped) {
    const Settings settings =
        ParseSettings("voice_gain_db=99\nvoice_suppression=-3\nvoice_gate_threshold_db=-500\nvoice_gate=perhaps\n");
    EXPECT_FLOAT_EQ(settings.voice.gain_db, dsp::kVoiceMaxGainDb);
    EXPECT_FLOAT_EQ(settings.voice.suppression, 0.0f);
    EXPECT_FLOAT_EQ(settings.voice.gate_threshold_db, dsp::kVoiceMinGateDb);
    EXPECT_FALSE(settings.voice.gate);
}

}  // namespace
}  // namespace somike::core
