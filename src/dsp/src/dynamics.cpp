#include "somike/dsp/dynamics.h"

#include <algorithm>
#include <cmath>

namespace somike::dsp {

namespace {

constexpr float kSilent = 1e-5f;   // -100 dB: treat smaller gains/levels as zero
// Smoothed gains approaching 1 stall a few ulps short of it in float (the
// per-sample step drops below half an ulp), so they snap from 0.002 dB away.
constexpr float kUnity = 0.9998f;

float LoudestSample(const float* frame, std::uint32_t channels) noexcept {
    float peak = 0.0f;
    for (std::uint32_t c = 0; c < channels; ++c) {
        peak = std::max(peak, std::abs(frame[c]));
    }
    return peak;
}

void ApplyGain(float* frame, std::uint32_t channels, float gain) noexcept {
    for (std::uint32_t c = 0; c < channels; ++c) {
        frame[c] *= gain;
    }
}

}  // namespace

float OnePoleCoefficient(float time_constant_s, float sample_rate) noexcept {
    if (!(time_constant_s > 0.0f) || !(sample_rate > 0.0f)) {
        return 0.0f;  // follows the target immediately
    }
    return std::exp(-1.0f / (time_constant_s * sample_rate));
}

float DbToGain(float db) noexcept { return std::pow(10.0f, db / 20.0f); }

float GainToDb(float gain) noexcept { return gain > kSilent ? 20.0f * std::log10(gain) : -100.0f; }

// ---------------------------------------------------------------------------
// NoiseGate
// ---------------------------------------------------------------------------
void NoiseGate::Configure(float sample_rate) noexcept {
    envelope_release_ = OnePoleCoefficient(0.020f, sample_rate);
    attack_ = OnePoleCoefficient(0.0005f, sample_rate);
    release_ = OnePoleCoefficient(0.040f, sample_rate);
    hold_samples_ = static_cast<std::uint32_t>(0.200f * sample_rate);
    if (open_threshold_ == 0.0f) {
        SetThreshold(-50.0f);
    }
    Reset();
}

void NoiseGate::SetThreshold(float threshold_db) noexcept {
    open_threshold_ = DbToGain(threshold_db);
    close_threshold_ = open_threshold_ * 0.5f;  // -6 dB hysteresis
}

void NoiseGate::Reset() noexcept {
    envelope_ = 0.0f;
    open_ = true;
    hold_ = hold_samples_;
    gain_ = 1.0f;
}

bool NoiseGate::Process(float* io, std::size_t frames, std::uint32_t channels) noexcept {
    if (idle()) {
        open_ = true;
        return false;
    }
    for (std::size_t f = 0; f < frames; ++f) {
        float* frame = io + f * channels;
        const float peak = LoudestSample(frame, channels);
        envelope_ = peak > envelope_ ? peak : envelope_ * envelope_release_;

        if (!enabled_) {
            open_ = true;
        } else if (envelope_ >= open_threshold_) {
            open_ = true;
            hold_ = hold_samples_;
        } else if (open_) {
            if (envelope_ >= close_threshold_) {
                hold_ = hold_samples_;
            } else if (hold_ > 0) {
                --hold_;
            } else {
                open_ = false;
            }
        }

        const float target = open_ ? 1.0f : 0.0f;
        const float coefficient = target > gain_ ? attack_ : release_;
        gain_ = target + coefficient * (gain_ - target);
        if (target == 0.0f && gain_ < kSilent) {
            gain_ = 0.0f;
        } else if (target == 1.0f && gain_ > kUnity) {
            gain_ = 1.0f;
        }
        ApplyGain(frame, channels, gain_);
    }
    if (envelope_ < kSilent) {
        envelope_ = 0.0f;
    }
    return true;
}

// ---------------------------------------------------------------------------
// Compressor
// ---------------------------------------------------------------------------
void Compressor::Configure(float sample_rate, const Settings& settings) noexcept {
    settings_ = settings;
    settings_.ratio = std::max(1.0f, settings_.ratio);
    settings_.knee_db = std::max(0.0f, settings_.knee_db);
    attack_ = OnePoleCoefficient(settings_.attack_ms / 1000.0f, sample_rate);
    release_ = OnePoleCoefficient(settings_.release_ms / 1000.0f, sample_rate);
    fade_ = OnePoleCoefficient(0.020f, sample_rate);
    Reset();
}

void Compressor::Reset() noexcept {
    mix_ = enabled_ ? 1.0f : 0.0f;
    reduction_db_ = 0.0f;
    block_reduction_db_ = 0.0f;
}

float Compressor::StaticCurve(float x) const noexcept {
    const float t = settings_.threshold_db;
    const float w = settings_.knee_db;
    const float slope = 1.0f / settings_.ratio - 1.0f;
    const float over = x - t;
    if (2.0f * over < -w) {
        return x;
    }
    if (w > 0.0f && 2.0f * std::abs(over) <= w) {
        const float k = over + w / 2.0f;
        return x + slope * k * k / (2.0f * w);
    }
    return t + over / settings_.ratio;
}

bool Compressor::Process(float* io, std::size_t frames, std::uint32_t channels) noexcept {
    block_reduction_db_ = 0.0f;
    if (idle()) {
        mix_ = 0.0f;
        return false;
    }
    const float target_mix = enabled_ ? 1.0f : 0.0f;
    for (std::size_t f = 0; f < frames; ++f) {
        float* frame = io + f * channels;
        const float level_db = GainToDb(LoudestSample(frame, channels));
        const float wanted = level_db - StaticCurve(level_db);  // >= 0
        const float coefficient = wanted > reduction_db_ ? attack_ : release_;
        reduction_db_ = wanted + coefficient * (reduction_db_ - wanted);

        mix_ = target_mix + fade_ * (mix_ - target_mix);
        if (target_mix == 0.0f && mix_ < 1e-4f) {
            mix_ = 0.0f;
        } else if (target_mix == 1.0f && mix_ > kUnity) {
            mix_ = 1.0f;
        }
        const float applied = mix_ * reduction_db_;
        block_reduction_db_ = std::max(block_reduction_db_, applied);
        ApplyGain(frame, channels, DbToGain(mix_ * settings_.makeup_db - applied));
    }
    if (reduction_db_ < 1e-4f) {
        reduction_db_ = 0.0f;
    }
    return true;
}

// ---------------------------------------------------------------------------
// PeakLimiter
// ---------------------------------------------------------------------------
void PeakLimiter::Configure(float sample_rate, float ceiling_db) noexcept {
    ceiling_ = DbToGain(ceiling_db);
    hold_samples_ = static_cast<std::uint32_t>(0.010f * sample_rate);
    release_ = OnePoleCoefficient(0.080f, sample_rate);
    Reset();
}

void PeakLimiter::Reset() noexcept {
    gain_ = 1.0f;
    hold_ = 0;
    block_reduction_db_ = 0.0f;
}

bool PeakLimiter::Process(float* io, std::size_t frames, std::uint32_t channels) noexcept {
    block_reduction_db_ = 0.0f;
    if (idle()) {
        gain_ = 1.0f;
        return false;
    }
    float lowest = 1.0f;
    for (std::size_t f = 0; f < frames; ++f) {
        float* frame = io + f * channels;
        const float peak = LoudestSample(frame, channels);
        const float needed = enabled_ && peak > ceiling_ ? ceiling_ / peak : 1.0f;
        if (needed < gain_) {
            gain_ = needed;  // instant attack: never exceed the ceiling
            hold_ = hold_samples_;
        } else if (hold_ > 0) {
            --hold_;
        } else {
            gain_ = 1.0f + release_ * (gain_ - 1.0f);
            if (gain_ > kUnity) {
                gain_ = 1.0f;
            }
        }
        const float applied = std::min(gain_, needed);
        lowest = std::min(lowest, applied);
        ApplyGain(frame, channels, applied);
    }
    block_reduction_db_ = -GainToDb(lowest);
    return true;
}

}  // namespace somike::dsp
