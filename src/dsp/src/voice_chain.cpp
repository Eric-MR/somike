#include "somike/dsp/voice_chain.h"

#include <algorithm>
#include <cmath>
#include <new>

#include "somike/dsp/mixer.h"
#include "somike/protocol/shared_ring.h"

namespace somike::dsp {

namespace proto = somike::protocol;

namespace {

// Microphone samples beyond +12 dBFS are garbage, not sound.
constexpr float kMaxInput = 4.0f;
constexpr float kMeterFallDbPerSecond = 20.0f;
constexpr float kMeterFloorDb = -100.0f;

float BlockPeak(const float* io, std::size_t samples) noexcept {
    float peak = 0.0f;
    for (std::size_t i = 0; i < samples; ++i) {
        peak = std::max(peak, std::abs(io[i]));
    }
    return std::isfinite(peak) ? peak : 0.0f;
}

float Ballistic(float current_db, float peak, float seconds) noexcept {
    const float peak_db = GainToDb(peak);
    const float fallen = std::max(kMeterFloorDb, current_db - kMeterFallDbPerSecond * seconds);
    return std::max(peak_db, fallen);
}

}  // namespace

bool VoiceChain::Configure(std::uint32_t sample_rate, std::uint32_t channels, std::uint32_t max_frames) {
    max_frames_ = 0;
    if (sample_rate < 8000 || sample_rate > 384000 || channels == 0 || channels > 32 || max_frames == 0) {
        return false;
    }
    sample_rate_ = sample_rate;
    channels_ = channels;

    high_pass_.assign(channels, HighPass4{});
    for (HighPass4& filter : high_pass_) {
        filter.Configure(kHighPassHz, sample_rate);
    }
    fade_coefficient_ = OnePoleCoefficient(0.020f, static_cast<float>(sample_rate));
    try {
        suppressor_ok_ = suppressor_.Configure(sample_rate, channels, max_frames);
    } catch (const std::bad_alloc&) {
        suppressor_ok_ = false;  // everything else still works
    }
    gate_.Configure(static_cast<float>(sample_rate));
    compressor_.Configure(static_cast<float>(sample_rate));
    limiter_.Configure(static_cast<float>(sample_rate));

    max_frames_ = max_frames;
    SetParams(params_);
    Reset();
    return true;
}

void VoiceChain::SetParams(const VoiceParams& params) noexcept {
    params_ = SanitizeVoiceParams(params);
    gain_target_ = DbToGain(params_.gain_db);
    suppressor_.SetEnabled(params_.noise_suppression);
    suppressor_.SetStrength(params_.suppression);
    gate_.SetEnabled(params_.gate);
    gate_.SetThreshold(params_.gate_threshold_db);
    compressor_.SetEnabled(params_.compressor);
    limiter_.SetEnabled(params_.limiter);
}

void VoiceChain::Reset() noexcept {
    for (HighPass4& filter : high_pass_) {
        filter.Reset();
    }
    high_pass_mix_ = params_.high_pass ? 1.0f : 0.0f;
    suppressor_.Reset();
    gain_ = gain_target_;
    gate_.Reset();
    compressor_.Reset();
    limiter_.Reset();
    level_db_ = output_db_ = kMeterFloorDb;
    reduction_db_ = 0.0f;
}

bool VoiceChain::idle() const noexcept {
    return configured() && IsBypass(params_) && high_pass_mix_ <= 0.0f && !suppressor_.active() &&
           gain_ == 1.0f && gate_.idle() && compressor_.idle() && limiter_.idle();
}

void VoiceChain::UpdateMeters(float level_peak, float output_peak, std::uint32_t frames) noexcept {
    const float seconds = static_cast<float>(frames) / static_cast<float>(sample_rate_);
    level_db_ = Ballistic(level_db_, level_peak, seconds);
    output_db_ = Ballistic(output_db_, output_peak, seconds);
}

void VoiceChain::Measure(const float* io, std::uint32_t frames) noexcept {
    if (!configured() || frames == 0) {
        return;
    }
    const float peak = io != nullptr ? BlockPeak(io, std::size_t{frames} * channels_) : 0.0f;
    UpdateMeters(peak, peak, frames);
    reduction_db_ = 0.0f;
}

bool VoiceChain::Process(float* io, std::uint32_t frames) noexcept {
    if (!configured() || io == nullptr || frames == 0 || frames > max_frames_) {
        return false;
    }
    if (idle()) {
        Measure(io, frames);
        return false;
    }
    const std::size_t samples = std::size_t{frames} * channels_;

    // The filters and detectors remember their input: a single NaN would
    // stay in there and silence the microphone for good.
    for (std::size_t i = 0; i < samples; ++i) {
        io[i] = std::isfinite(io[i]) ? std::clamp(io[i], -kMaxInput, kMaxInput) : 0.0f;
    }

    // 1. High-pass (cross-faded when switched on or off).
    const float hp_target = params_.high_pass ? 1.0f : 0.0f;
    if (high_pass_mix_ > 0.0f || params_.high_pass) {
        for (std::uint32_t f = 0; f < frames; ++f) {
            high_pass_mix_ = hp_target + fade_coefficient_ * (high_pass_mix_ - hp_target);
            if (hp_target == 0.0f && high_pass_mix_ < 1e-4f) high_pass_mix_ = 0.0f;
            if (hp_target == 1.0f && high_pass_mix_ > 0.9998f) high_pass_mix_ = 1.0f;
            float* frame = io + std::size_t{f} * channels_;
            for (std::uint32_t c = 0; c < channels_; ++c) {
                const float filtered = high_pass_[c].Process(frame[c]);
                frame[c] += high_pass_mix_ * (filtered - frame[c]);
            }
        }
        for (HighPass4& filter : high_pass_) {
            if (high_pass_mix_ <= 0.0f) {
                filter.Reset();
            } else {
                filter.Settle();
            }
        }
    }

    // 2. Noise suppression.
    if (suppressor_ok_) {
        suppressor_.Process(io, frames);
    }

    // 3. Volume (smoothed).
    if (gain_ != gain_target_ || gain_ != 1.0f) {
        for (std::uint32_t f = 0; f < frames; ++f) {
            gain_ = gain_target_ + fade_coefficient_ * (gain_ - gain_target_);
            // Snap when 0.002 dB away: closer, float one-pole steps stall.
            if (std::abs(gain_ - gain_target_) <= 2e-4f * gain_target_) gain_ = gain_target_;
            float* frame = io + std::size_t{f} * channels_;
            for (std::uint32_t c = 0; c < channels_; ++c) {
                frame[c] *= gain_;
            }
        }
    }
    const float level_peak = BlockPeak(io, samples);

    // 4.-6. Gate, compressor, limiter.
    gate_.Process(io, frames, channels_);
    compressor_.Process(io, frames, channels_);
    limiter_.Process(io, frames, channels_);
    reduction_db_ = std::max(compressor_.block_reduction_db(), limiter_.block_reduction_db());

    // Never hand NaN or out-of-range samples to the engine.
    for (std::size_t i = 0; i < samples; ++i) {
        io[i] = SanitizeSample(io[i]);
    }
    UpdateMeters(level_peak, BlockPeak(io, samples), frames);
    return true;
}

VoiceMeter VoiceChain::meter() const noexcept {
    VoiceMeter m;
    m.level_db = level_db_;
    m.output_db = output_db_;
    m.reduction_db = reduction_db_;
    m.speech = suppressor_.speech_probability();
    m.gate_open = gate_.open();
    std::uint32_t flags = 0;
    if (high_pass_mix_ > 0.0f) flags |= proto::kVoiceHighPass;
    if (suppressor_.active()) flags |= proto::kVoiceNoiseSuppression;
    if (params_.gate) flags |= proto::kVoiceGate;
    if (params_.compressor) flags |= proto::kVoiceCompressor;
    if (params_.limiter) flags |= proto::kVoiceLimiter;
    m.active_flags = flags;
    m.sample_rate = sample_rate_;
    m.channels = channels_;
    return m;
}

}  // namespace somike::dsp
