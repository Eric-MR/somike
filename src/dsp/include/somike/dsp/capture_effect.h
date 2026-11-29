// Everything the capture APO does to one microphone buffer, independent of
// COM and the audio engine (so it is unit-tested end to end):
//
//   microphone --> VoiceChain (the user's voice settings)
//              --> Injector   (mixes routed app audio and sounds in)
//
// The voice settings come from the shared ring (VoiceSettingsReader) and are
// applied whenever the microphone runs; app audio only while the app routes.
// While the app shows a level meter, the levels go back through the ring.
#pragma once

#include <cstddef>
#include <cstdint>
#include <span>

#include "somike/dsp/injector.h"
#include "somike/dsp/voice_chain.h"
#include "somike/dsp/voice_settings.h"

namespace somike::dsp {

class CaptureEffect {
public:
    static constexpr std::uint64_t kMeterIntervalMs = 30;

    explicit CaptureEffect(InjectorConfig config = {}) : injector_(config) {}

    // Non-real-time; allocates. False when the format cannot be processed at
    // all (the APO then passes the microphone through). May throw std::bad_alloc.
    bool Configure(const EndpointFormat& format, std::uint32_t max_frames);
    [[nodiscard]] bool configured() const noexcept { return injector_.configured(); }

    // Non-real-time. With `writable` the diagnostics and meters are published.
    void Attach(std::span<std::byte> region, bool writable) noexcept;
    void Detach() noexcept;
    [[nodiscard]] bool attached() const noexcept { return injector_.attached(); }

    void Reset() noexcept;

    // Real-time. `io` holds `frames` microphone frames, or undefined contents
    // if `input_silent` (then it may be overwritten). Returns true when `io`
    // now holds valid, modified audio.
    bool Process(float* io, std::uint32_t frames, bool input_silent, std::uint64_t now_ms) noexcept;

    [[nodiscard]] const Injector& injector() const noexcept { return injector_; }
    [[nodiscard]] const VoiceChain& voice() const noexcept { return voice_; }

private:
    Injector injector_;
    VoiceChain voice_;
    VoiceSettingsReader settings_;
    bool voice_ok_ = false;
    std::uint32_t channels_ = 0;
    std::uint64_t last_meter_ms_ = 0;
};

}  // namespace somike::dsp
