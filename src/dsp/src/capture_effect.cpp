#include "somike/dsp/capture_effect.h"

#include <algorithm>

namespace somike::dsp {

bool CaptureEffect::Configure(const EndpointFormat& format, std::uint32_t max_frames) {
    voice_ok_ = false;
    channels_ = 0;
    if (!injector_.Configure(format, max_frames)) {
        return false;
    }
    channels_ = format.channels;
    voice_ok_ = voice_.Configure(format.sample_rate, format.channels, max_frames);
    return true;
}

void CaptureEffect::Attach(std::span<std::byte> region, bool writable) noexcept {
    injector_.Attach(region, writable);
    if (injector_.attached()) {
        settings_.Attach(region, writable);
    } else {
        settings_.Detach();
    }
    VoiceParams params = VoiceParams::Bypass();
    settings_.Poll(params);
    voice_.SetParams(params);
    voice_.Reset();
}

void CaptureEffect::Detach() noexcept {
    injector_.Detach();
    settings_.Detach();
    voice_.SetParams(VoiceParams::Bypass());
    voice_.Reset();
}

void CaptureEffect::Reset() noexcept {
    injector_.Reset();
    voice_.Reset();
}

bool CaptureEffect::Process(float* io, std::uint32_t frames, bool input_silent,
                            std::uint64_t now_ms) noexcept {
    if (io == nullptr || frames == 0) {
        return false;
    }
    bool modified = false;
    if (voice_ok_) {
        VoiceParams params;
        if (settings_.Poll(params)) {
            voice_.SetParams(params);
        }
        if (!voice_.idle()) {
            if (input_silent) {
                // The engine's silent buffers have undefined contents; the
                // chain still runs on real zeros so tails (noise suppressor
                // delay, gate release) play out.
                std::fill(io, io + std::size_t{frames} * channels_, 0.0f);
                input_silent = false;
            }
            modified = voice_.Process(io, frames);
        } else {
            voice_.Measure(input_silent ? nullptr : io, frames);
        }
    }

    if (injector_.Process(io, frames, input_silent, now_ms)) {
        modified = true;
    }

    if (voice_ok_ && now_ms - last_meter_ms_ >= kMeterIntervalMs && settings_.MeterRequested(now_ms)) {
        last_meter_ms_ = now_ms;
        settings_.PublishMeter(voice_.meter(), now_ms);
    }
    return modified;
}

}  // namespace somike::dsp
