#pragma once

#include <windows.h>

#include <atomic>
#include <cstddef>
#include <string>
#include <thread>

#include "somike/common/unique_handle.h"

namespace somike::core {

// Receives microphone audio on the capture thread: canonical frames (48 kHz,
// stereo, float32, interleaved).
class IMicSink {
public:
    virtual void OnMicAudio(const float* frames, std::size_t frame_count) noexcept = 0;

protected:
    ~IMicSink() = default;
};

// Records one microphone in shared mode on a dedicated MMCSS ("Audio")
// thread, exactly as any other app would: after the endpoint's effects, so
// with Somike's voice chain applied. Used by the "My mic" tab for its level
// meter and "hear myself"; nothing is stored.
//
// Opening a microphone shows the Windows privacy indicator, and fails with
// E_ACCESSDENIED while desktop apps may not use the microphone.
//
// Start/Stop/endpoint_id belong to one thread; state() and error() are safe
// from any thread.
class MicCapture {
public:
    enum class State { Stopped, Starting, Running, Failed };

    MicCapture() = default;
    ~MicCapture() { Stop(); }
    MicCapture(const MicCapture&) = delete;
    MicCapture& operator=(const MicCapture&) = delete;

    // Returns at once; opening happens on the capture thread because it can
    // take a second or two (Bluetooth headsets switch profiles). `sink` must
    // outlive the capture (until Stop() returns).
    void Start(const std::wstring& endpoint_id, IMicSink& sink);
    void Stop() noexcept;

    // Failed: could not be opened, or the stream ended (e.g. unplugged).
    [[nodiscard]] State state() const noexcept { return state_.load(std::memory_order_acquire); }
    [[nodiscard]] HRESULT error() const noexcept { return error_.load(); }
    [[nodiscard]] const std::wstring& endpoint_id() const noexcept { return endpoint_id_; }

private:
    void Run(std::wstring endpoint_id, IMicSink* sink, HANDLE stop_event) noexcept;

    win32::UniqueHandle stop_event_;
    std::thread thread_;
    std::atomic<State> state_{State::Stopped};
    std::atomic<HRESULT> error_{S_OK};
    std::wstring endpoint_id_;
};

}  // namespace somike::core
