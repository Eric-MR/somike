#include "somike/core/mic_capture.h"

#include <audioclient.h>
#include <avrt.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>

#include <algorithm>
#include <cstring>
#include <new>
#include <system_error>
#include <utility>
#include <vector>

#include "somike/common/hresult.h"
#include "somike/common/log.h"
#include "somike/core/com_init.h"
#include "somike/protocol/shared_ring.h"

namespace somike::core {

using Microsoft::WRL::ComPtr;
namespace proto = somike::protocol;

namespace {

constexpr REFERENCE_TIME kBufferDuration = 200000;  // 20 ms (100 ns units)
constexpr DWORD kWaitMs = 200;

WAVEFORMATEX CanonicalFloatFormat() {
    WAVEFORMATEX format{};
    format.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
    format.nChannels = static_cast<WORD>(proto::kChannels);
    format.nSamplesPerSec = proto::kSampleRate;
    format.wBitsPerSample = 32;
    format.nBlockAlign = static_cast<WORD>(format.nChannels * format.wBitsPerSample / 8);
    format.nAvgBytesPerSec = format.nSamplesPerSec * format.nBlockAlign;
    return format;
}

HRESULT OpenEndpoint(const std::wstring& id, ComPtr<IAudioClient>& client) {
    ComPtr<IMMDeviceEnumerator> enumerator;
    HRESULT hr = ::CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                                    IID_PPV_ARGS(&enumerator));
    ComPtr<IMMDevice> device;
    if (SUCCEEDED(hr)) hr = enumerator->GetDevice(id.c_str(), &device);
    if (SUCCEEDED(hr)) hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, &client);
    return hr;
}

// Pulls every pending packet and forwards it.
HRESULT Drain(IAudioCaptureClient* capture, std::vector<float>& scratch, IMicSink& sink) {
    for (;;) {
        UINT32 packet = 0;
        HRESULT hr = capture->GetNextPacketSize(&packet);
        if (FAILED(hr) || packet == 0) {
            return hr;
        }
        BYTE* data = nullptr;
        UINT32 frames = 0;
        DWORD flags = 0;
        hr = capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
        if (FAILED(hr)) {
            return hr;
        }
        if (frames > 0) {
            const std::size_t samples = std::size_t{frames} * proto::kChannels;
            if (scratch.size() < samples) {
                scratch.resize(samples);
            }
            if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || data == nullptr) {
                std::fill_n(scratch.begin(), samples, 0.0f);
            } else {
                std::memcpy(scratch.data(), data, samples * sizeof(float));
            }
            sink.OnMicAudio(scratch.data(), frames);
        }
        hr = capture->ReleaseBuffer(frames);
        if (FAILED(hr)) {
            return hr;
        }
    }
}

// Opens the endpoint, then captures until `stop_event` is set (S_OK) or the
// stream fails. Calls `on_running` once the stream runs.
template <class OnRunning>
HRESULT Capture(const std::wstring& id, IMicSink& sink, HANDLE stop_event, OnRunning on_running) {
    const ComInit com(COINIT_MULTITHREADED);
    ComPtr<IAudioClient> client;
    ComPtr<IAudioCaptureClient> capture;
    win32::UniqueHandle ready(::CreateEventW(nullptr, FALSE, FALSE, nullptr));

    // The engine converts whatever the microphone runs at to the canonical
    // format for us.
    constexpr DWORD kFlags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                             AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
    const WAVEFORMATEX format = CanonicalFloatFormat();
    std::vector<float> scratch(std::size_t{proto::kSampleRate} / 10 * proto::kChannels);  // 100 ms
    HRESULT hr = com.usable() ? S_OK : com.result();
    if (SUCCEEDED(hr) && !ready) hr = win32::LastErrorAsHResult();
    if (SUCCEEDED(hr)) hr = OpenEndpoint(id, client);
    if (SUCCEEDED(hr)) hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED, kFlags, kBufferDuration, 0, &format, nullptr);
    if (SUCCEEDED(hr)) hr = client->GetService(IID_PPV_ARGS(&capture));
    if (SUCCEEDED(hr)) hr = client->SetEventHandle(ready.get());
    if (SUCCEEDED(hr)) hr = client->Start();
    if (FAILED(hr)) {
        return hr;
    }
    on_running();

    DWORD task_index = 0;
    HANDLE mmcss = ::AvSetMmThreadCharacteristicsW(L"Audio", &task_index);
    const HANDLE waits[] = {stop_event, ready.get()};
    while (SUCCEEDED(hr)) {
        const DWORD wait = ::WaitForMultipleObjects(2, waits, FALSE, kWaitMs);
        if (wait == WAIT_OBJECT_0) {
            break;  // stop requested
        }
        hr = wait == WAIT_FAILED ? win32::LastErrorAsHResult() : Drain(capture.Get(), scratch, sink);
    }
    client->Stop();
    if (mmcss != nullptr) {
        ::AvRevertMmThreadCharacteristics(mmcss);
    }
    return hr;
}

}  // namespace

void MicCapture::Run(std::wstring endpoint_id, IMicSink* sink, HANDLE stop_event) noexcept {
    HRESULT hr = E_OUTOFMEMORY;
    try {
        hr = Capture(endpoint_id, *sink, stop_event,
                     [this] { state_.store(State::Running, std::memory_order_release); });
    } catch (const std::bad_alloc&) {
    }
    if (FAILED(hr)) {
        // Typically AUDCLNT_E_DEVICE_INVALIDATED (unplugged, format changed)
        // or E_ACCESSDENIED (privacy settings).
        log::Info(L"Microphone test stream ended: {}", win32::FormatHResult(hr));
        error_.store(hr);
        state_.store(State::Failed, std::memory_order_release);
    } else {
        state_.store(State::Stopped, std::memory_order_release);
    }
}

void MicCapture::Start(const std::wstring& endpoint_id, IMicSink& sink) {
    Stop();
    endpoint_id_ = endpoint_id;
    error_ = S_OK;
    stop_event_.reset(::CreateEventW(nullptr, TRUE, FALSE, nullptr));
    if (!stop_event_) {
        error_ = win32::LastErrorAsHResult();
        state_ = State::Failed;
        return;
    }
    state_ = State::Starting;
    try {
        thread_ = std::thread(&MicCapture::Run, this, endpoint_id, &sink, stop_event_.get());
    } catch (const std::system_error&) {
        error_ = E_FAIL;
        state_ = State::Failed;
    }
}

void MicCapture::Stop() noexcept {
    if (thread_.joinable()) {
        ::SetEvent(stop_event_.get());
        thread_.join();
    }
    stop_event_.reset();
    state_ = State::Stopped;
}

}  // namespace somike::core
