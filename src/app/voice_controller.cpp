#include "voice_controller.h"

#include <algorithm>
#include <cmath>

#include "somike/common/ring_path.h"
#include "somike/protocol/shared_ring.h"

namespace somike::app {

namespace proto = somike::protocol;

namespace {

constexpr std::uint64_t kRingRetryMs = 2000;
constexpr std::uint64_t kCheckIntervalMs = 2000;
constexpr std::uint64_t kTestRetryMs = 2000;
constexpr std::uint64_t kOutputRetryMs = 1000;
constexpr std::uint64_t kMeterRequestMs = 400;  // the effect publishes for 1.5 s per request
constexpr std::uint64_t kMeterFreshMs = 500;
constexpr std::uint64_t kEffectGraceMs = 2000;  // after opening the microphone
constexpr float kFallbackFallDbPerSecond = 20.0f;

// Monitoring latency: start playing with 20 ms queued; skip ahead when the
// capture clock has run more than 150 ms ahead of the output.
constexpr std::size_t kMonitorTargetFrames = proto::kSampleRate / 50;
constexpr std::size_t kMonitorMaxFrames = proto::kSampleRate * 150 / 1000;

}  // namespace

// ---------------------------------------------------------------------------
// MonitorFifo
// ---------------------------------------------------------------------------
void MonitorFifo::Push(const float* frames, std::size_t count) noexcept {
    const std::uint64_t write = write_.load(std::memory_order_relaxed);
    const std::uint64_t read = read_.load(std::memory_order_acquire);
    count = std::min<std::size_t>(count, kCapacity - static_cast<std::size_t>(write - read));
    for (std::size_t i = 0; i < count; ++i) {
        const std::size_t slot = static_cast<std::size_t>((write + i) % kCapacity) * 2;
        data_[slot] = frames[2 * i];
        data_[slot + 1] = frames[2 * i + 1];
    }
    write_.store(write + count, std::memory_order_release);
}

std::size_t MonitorFifo::available() const noexcept {
    return static_cast<std::size_t>(write_.load(std::memory_order_acquire) -
                                    read_.load(std::memory_order_relaxed));
}

std::size_t MonitorFifo::Pop(float* out, std::size_t count) noexcept {
    count = std::min(count, available());
    const std::uint64_t read = read_.load(std::memory_order_relaxed);
    for (std::size_t i = 0; i < count; ++i) {
        const std::size_t slot = static_cast<std::size_t>((read + i) % kCapacity) * 2;
        out[2 * i] = data_[slot];
        out[2 * i + 1] = data_[slot + 1];
    }
    read_.store(read + count, std::memory_order_release);
    return count;
}

void MonitorFifo::Discard(std::size_t count) noexcept {
    count = std::min(count, available());
    read_.store(read_.load(std::memory_order_relaxed) + count, std::memory_order_release);
}

// ---------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------
VoiceController::~VoiceController() {
    output_.Stop();
    capture_.Stop();
}

bool VoiceController::EnsureRing() {
    if (ring_.is_open()) {
        return true;
    }
    return SUCCEEDED(
        ring_.Open(paths::RingFile(), proto::kRegionBytes, win32::MappedFile::Access::ReadWrite));
}

void VoiceController::Apply(const dsp::VoiceParams& params) {
    if (EnsureRing()) {
        dsp::PublishVoiceParams(ring_.bytes(), params);
    }
}

void VoiceController::Tick(std::uint64_t now_ms, const dsp::VoiceParams& params,
                           const std::wstring& mic_id) {
    if (!ring_.is_open() && now_ms >= next_ring_attempt_ms_) {
        next_ring_attempt_ms_ = now_ms + kRingRetryMs;
        Apply(params);  // Somike was just set up
    }
    if (ring_.is_open() && now_ms >= next_check_ms_) {
        // The installer may have re-initialised the ring. Only missing
        // settings are restored, not different ones: with two Windows users
        // logged in, both apps would overwrite each other all the time.
        next_check_ms_ = now_ms + kCheckIntervalMs;
        dsp::VoiceParams published;
        if (!dsp::ReadPublishedVoiceParams(ring_.bytes(), published)) {
            dsp::PublishVoiceParams(ring_.bytes(), params);
        }
    }

    if (!visible_) {
        return;
    }
    const core::MicCapture::State state = capture_.state();
    const bool idle = state == core::MicCapture::State::Stopped || state == core::MicCapture::State::Failed;
    if (mic_id.empty()) {
        capture_.Stop();
    } else if (capture_.endpoint_id() != mic_id || (idle && now_ms >= next_test_attempt_ms_)) {
        StartTest(now_ms, mic_id);  // another microphone, or it was plugged in again
    }
    if (monitor_.load() && !output_.running() && now_ms >= next_output_attempt_ms_) {
        next_output_attempt_ms_ = now_ms + kOutputRetryMs;
        monitor_primed_ = false;
        output_.Start(*this);  // e.g. the default output changed
    }
}

// ---------------------------------------------------------------------------
// microphone test (level meter and "hear myself")
// ---------------------------------------------------------------------------
void VoiceController::SetMeterVisible(bool visible, const std::wstring& mic_id) {
    if (visible == visible_) {
        return;
    }
    visible_ = visible;
    if (visible) {
        fallback_db_ = -100.0f;
        last_read_ms_ = 0;
        last_meter_request_ms_ = 0;
        if (!mic_id.empty()) {
            StartTest(::GetTickCount64(), mic_id);
        }
    } else {
        SetMonitor(false);
        capture_.Stop();
        running_since_ms_ = 0;
    }
}

void VoiceController::StartTest(std::uint64_t now_ms, const std::wstring& mic_id) {
    next_test_attempt_ms_ = now_ms + kTestRetryMs;
    captured_peak_ = 0.0f;
    running_since_ms_ = 0;
    capture_.Start(mic_id, *this);
}

MicTestState VoiceController::test_state() const noexcept {
    if (!visible_) {
        return MicTestState::Off;
    }
    switch (capture_.state()) {
        case core::MicCapture::State::Running:
            return MicTestState::Running;
        case core::MicCapture::State::Failed:
            return capture_.error() == E_ACCESSDENIED ? MicTestState::NoAccess : MicTestState::Failed;
        case core::MicCapture::State::Starting:
        case core::MicCapture::State::Stopped:
            break;
    }
    return MicTestState::Off;
}

void VoiceController::SetMonitor(bool on) {
    on = on && visible_;
    if (on == monitor_.load()) {
        return;
    }
    if (on) {
        // No render thread runs here, so this thread may act as the consumer.
        fifo_.Discard(MonitorFifo::kCapacity);
        monitor_primed_ = false;
        monitor_ = true;
        next_output_attempt_ms_ = ::GetTickCount64() + kOutputRetryMs;
        output_.Start(*this);
    } else {
        monitor_ = false;
        output_.Stop();
    }
}

void VoiceController::OnMicAudio(const float* frames, std::size_t frame_count) noexcept {
    float peak = 0.0f;
    for (std::size_t i = 0; i < frame_count * proto::kChannels; ++i) {
        peak = std::max(peak, std::abs(frames[i]));
    }
    float previous = captured_peak_.load(std::memory_order_relaxed);
    while (peak > previous &&
           !captured_peak_.compare_exchange_weak(previous, peak, std::memory_order_relaxed)) {
    }
    if (monitor_.load(std::memory_order_relaxed)) {
        fifo_.Push(frames, frame_count);
    }
}

bool VoiceController::Render(float* out, std::size_t frames) noexcept {
    if (!monitor_.load(std::memory_order_relaxed)) {
        return false;
    }
    std::size_t queued = fifo_.available();
    if (queued > kMonitorMaxFrames) {
        fifo_.Discard(queued - kMonitorTargetFrames);
        queued = kMonitorTargetFrames;
    }
    if (!monitor_primed_ && queued < kMonitorTargetFrames) {
        return true;  // silence until there is enough for smooth playback
    }
    monitor_primed_ = true;
    if (fifo_.Pop(out, frames) < frames) {
        monitor_primed_ = false;  // ran dry: the rest stays silent, then re-prime
    }
    return true;
}

UiVoiceMeter VoiceController::ReadMeter(std::uint64_t now_ms) {
    UiVoiceMeter view;
    if (!visible_) {
        return view;
    }
    const double seconds = last_read_ms_ == 0 ? 0.0 : static_cast<double>(now_ms - last_read_ms_) / 1000.0;
    last_read_ms_ = now_ms;
    const float peak = captured_peak_.exchange(0.0f, std::memory_order_relaxed);
    const float peak_db = peak > 1e-5f ? 20.0f * std::log10(peak) : -100.0f;
    fallback_db_ = std::max({peak_db, -100.0f,
                             fallback_db_ - kFallbackFallDbPerSecond * static_cast<float>(seconds)});

    if (ring_.is_open()) {
        if (now_ms - last_meter_request_ms_ >= kMeterRequestMs) {
            last_meter_request_ms_ = now_ms;
            dsp::RequestVoiceMeter(ring_.bytes(), now_ms);
        }
        const dsp::VoiceMeterSnapshot snapshot = dsp::ReadVoiceMeter(ring_.bytes());
        if (dsp::IsVoiceMeterFresh(snapshot, now_ms, kMeterFreshMs)) {
            view.live = true;
            view.from_effect = true;
            view.level_db = snapshot.meter.level_db;
            view.output_db = snapshot.meter.output_db;
            view.reduction_db = snapshot.meter.reduction_db;
            view.speech = snapshot.meter.speech;
            view.gate_open = snapshot.meter.gate_open;
            view.suppressing = (snapshot.meter.active_flags & proto::kVoiceNoiseSuppression) != 0;
            return view;
        }
    }
    // The effect reports nothing (switched off in Windows, or an older one is
    // still loaded): show what arrives in the app instead.
    if (capture_.state() == core::MicCapture::State::Running) {
        if (running_since_ms_ == 0) {
            running_since_ms_ = now_ms;
        }
        view.live = true;
        view.level_db = fallback_db_;
        view.output_db = fallback_db_;
        view.effect_missing = now_ms - running_since_ms_ > kEffectGraceMs;
    } else {
        running_since_ms_ = 0;
    }
    return view;
}

}  // namespace somike::app
