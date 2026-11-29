// The app side of the "My mic" tab:
//
//   * publishes the user's voice settings to the audio effect (APO) through
//     the shared ring file; the effect applies them in every app, also while
//     Somike is closed;
//   * while the tab is visible, keeps the selected microphone open, so the
//     effect runs and reports live levels even if no other app records;
//   * "hear myself": plays that microphone, as others receive it, on the
//     default output device.
//
// Lives on the UI thread; the capture and render callbacks run on their own
// audio threads and share only atomics and a lock-free FIFO with it.
#pragma once

#include <windows.h>

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "app_state.h"
#include "somike/common/mapped_file.h"
#include "somike/core/mic_capture.h"
#include "somike/core/render_stream.h"
#include "somike/dsp/voice_settings.h"

namespace somike::app {

// Single-producer single-consumer FIFO of stereo frames (capture -> render).
class MonitorFifo {
public:
    static constexpr std::size_t kCapacity = 1u << 14;  // frames, ~341 ms at 48 kHz

    MonitorFifo() : data_(kCapacity * 2) {}

    // Producer. Frames that do not fit are dropped.
    void Push(const float* frames, std::size_t count) noexcept;
    // Consumer.
    [[nodiscard]] std::size_t available() const noexcept;
    std::size_t Pop(float* out, std::size_t count) noexcept;  // returns frames copied
    void Discard(std::size_t count) noexcept;

private:
    std::vector<float> data_;
    std::atomic<std::uint64_t> write_{0};
    std::atomic<std::uint64_t> read_{0};
};

class VoiceController final : private core::IMicSink, private core::IRenderSource {
public:
    VoiceController() = default;
    ~VoiceController();
    VoiceController(const VoiceController&) = delete;
    VoiceController& operator=(const VoiceController&) = delete;

    // Publishes new settings right away (no-op while Somike is not set up).
    void Apply(const dsp::VoiceParams& params);

    // ~4x per second. Publishes the settings when the ring appears (after
    // setup) or has lost them, and keeps the level meter going on the
    // selected microphone while it is shown.
    void Tick(std::uint64_t now_ms, const dsp::VoiceParams& params, const std::wstring& mic_id);

    // The tab is on screen: opens/closes the microphone.
    void SetMeterVisible(bool visible, const std::wstring& mic_id);
    [[nodiscard]] bool meter_visible() const noexcept { return visible_; }

    // "Hear myself". Only while the meter is visible.
    void SetMonitor(bool on);
    [[nodiscard]] bool monitoring() const noexcept { return monitor_.load(); }

    [[nodiscard]] MicTestState test_state() const noexcept;

    // Current levels (call ~20x per second while visible).
    [[nodiscard]] UiVoiceMeter ReadMeter(std::uint64_t now_ms);

private:
    bool EnsureRing();
    void StartTest(std::uint64_t now_ms, const std::wstring& mic_id);

    void OnMicAudio(const float* frames, std::size_t frame_count) noexcept override;
    bool Render(float* out, std::size_t frames) noexcept override;

    win32::MappedFile ring_;
    std::uint64_t next_ring_attempt_ms_ = 0;
    std::uint64_t next_check_ms_ = 0;

    bool visible_ = false;
    std::uint64_t running_since_ms_ = 0;  // 0 while the microphone is not open
    std::uint64_t next_test_attempt_ms_ = 0;
    std::uint64_t next_output_attempt_ms_ = 0;
    std::uint64_t last_meter_request_ms_ = 0;
    std::uint64_t last_read_ms_ = 0;
    float fallback_db_ = -100.0f;

    std::atomic<float> captured_peak_{0.0f};
    std::atomic<bool> monitor_{false};
    bool monitor_primed_ = false;  // render thread only
    MonitorFifo fifo_;

    // Declared last: their threads use the members above, so they must stop first.
    core::RenderStream output_{500};
    core::MicCapture capture_;
};

}  // namespace somike::app
